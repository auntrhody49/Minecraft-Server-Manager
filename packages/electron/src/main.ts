import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
} from 'electron';
import { AppUpdater } from './updater';
import { isSafeExternalUrl } from './updaterUtils';

const DEFAULT_PORT = Number(process.env.MSM_DAEMON_PORT) || 47821;
const DEV_UI_URL = process.env.MSM_DEV_URL || 'http://127.0.0.1:5173';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let spawnedDaemon: ChildProcess | null = null;
let activeDaemonPort: number = DEFAULT_PORT;
let updater: AppUpdater | null = null;
let isQuitting = false;
let daemonShutdownDone = false;
let minimizeToTray = true;
let configuredIncludePrereleases: boolean | undefined;
let notifiedTrayOnce = false;

function findDataDir(): string {
  const candidates: string[] = [];
  if (process.env.MSM_DATA_DIR) candidates.push(process.env.MSM_DATA_DIR);
  if (process.platform === 'win32') {
    candidates.push(path.join(process.env.ProgramData || 'C:\\ProgramData', 'MinecraftServerManager'));
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'MinecraftServerManager'));
    }
  }
  candidates.push(path.join(os.homedir(), '.minecraft-server-manager'));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'daemon.token'))) return dir;
  }
  return candidates[0]!;
}

function readDaemonToken(): string {
  const tokenFile = path.join(findDataDir(), 'daemon.token');
  if (fs.existsSync(tokenFile)) {
    return fs.readFileSync(tokenFile, 'utf8').trim();
  }
  return '';
}

function readConfiguredPort(): number {
  const settingsFile = path.join(findDataDir(), 'settings.json');
  try {
    if (fs.existsSync(settingsFile)) {
      const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as {
        daemonPort?: number;
        minimizeToTray?: boolean;
        includePrereleases?: boolean;
      };
      if (typeof parsed.minimizeToTray === 'boolean') {
        minimizeToTray = parsed.minimizeToTray;
      }
      if (typeof parsed.includePrereleases === 'boolean') {
        configuredIncludePrereleases = parsed.includePrereleases;
      }
      if (typeof parsed.daemonPort === 'number' && parsed.daemonPort > 0) {
        return parsed.daemonPort;
      }
    }
  } catch {
    // ignore
  }
  return DEFAULT_PORT;
}

function requestGracefulDaemonShutdown(port: number): Promise<void> {
  if (!spawnedDaemon || spawnedDaemon.killed || daemonShutdownDone) {
    return Promise.resolve();
  }
  daemonShutdownDone = true;
  const proc = spawnedDaemon;
  const token = readDaemonToken();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      resolve();
    };

    proc.once('exit', finish);

    // Wait up to 35 seconds for running Minecraft servers to flush chunks (`stop`) cleanly
    const hardTimer = setTimeout(() => {
      if (!proc.killed) {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      finish();
    }, 35000);

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/daemon/shutdown',
        method: 'POST',
        headers: token ? { 'x-msm-token': token } : {},
        timeout: 2000,
      },
      (res) => {
        res.resume();
      },
    );
    req.on('error', () => {
      if (!proc.killed) {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      finish();
    });
    req.end();
  });
}

function checkDaemonHealth(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/health`, { timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureDaemonRunning(port: number): Promise<void> {
  if (await checkDaemonHealth(port)) {
    return; // Already running (e.g. Pre-Login WoL Boot Daemon or dev mode!)
  }

  const daemonCandidates = [
    path.join(process.resourcesPath, 'daemon.cjs'),
    path.resolve(__dirname, '..', 'resources', 'daemon.cjs'),
    path.resolve(__dirname, '..', '..', 'daemon', 'dist', 'index.js'),
    path.resolve(process.cwd(), 'packages', 'daemon', 'dist', 'index.js'),
  ];
  const daemonEntry = daemonCandidates.find((p) => fs.existsSync(p));
  if (!daemonEntry) {
    console.warn('[electron] Daemon bundle not found; assuming external daemon will start.');
    return;
  }

  const scriptsCandidates = [
    path.join(process.resourcesPath, 'scripts'),
    path.resolve(__dirname, '..', 'resources', 'scripts'),
    path.resolve(__dirname, '..', '..', '..', 'scripts'),
  ];
  const scriptsDir = scriptsCandidates.find((p) => fs.existsSync(p));

  spawnedDaemon = spawn(process.execPath, [daemonEntry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      MSM_DAEMON_PORT: String(port),
      ...(scriptsDir ? { MSM_SCRIPTS_DIR: scriptsDir } : {}),
    },
    stdio: 'ignore',
    windowsHide: true,
  });

  // Poll up to 8 seconds for daemon startup
  for (let i = 0; i < 32; i++) {
    if (await checkDaemonHealth(port)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

function createAppIcon(): Electron.NativeImage {
  const iconCandidates = [
    path.join(process.resourcesPath, 'icon.png'),
    path.resolve(__dirname, '..', 'assets', 'icon.png'),
    path.resolve(process.cwd(), 'packages', 'electron', 'assets', 'icon.png'),
  ];
  for (const candidate of iconCandidates) {
    if (fs.existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) return img;
    }
  }

  // Fallback SVG icon if PNG asset is unavailable
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
      <rect width="64" height="64" rx="14" fill="#0f172a"/>
      <path d="M32 12L50 22V42L32 52L14 42V22L32 12Z" fill="none" stroke="#10b981" stroke-width="4" stroke-linejoin="round"/>
      <path d="M32 12V32M32 32L50 22M32 32L14 22" fill="none" stroke="#34d399" stroke-width="3" stroke-linejoin="round"/>
    </svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

function setupTray(): void {
  const icon = createAppIcon().resize({ width: 32, height: 32, quality: 'best' });
  tray = new Tray(icon);
  tray.setToolTip('Minecraft Server Manager');

  const buildMenu = () =>
    Menu.buildFromTemplate([
      {
        label: 'Open Minecraft Server Manager',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Close Window to Tray',
        type: 'checkbox',
        checked: minimizeToTray,
        click: (item) => {
          minimizeToTray = item.checked;
        },
      },
      { type: 'separator' },
      {
        label: spawnedDaemon
          ? 'Quit Manager & Stop Local Daemon'
          : 'Quit Desktop Window (Keep Boot Daemon Running)',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);

  tray.setContextMenu(buildMenu());
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createWindow(startMinimized: boolean): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    show: !startMinimized,
    backgroundColor: '#090d16',
    title: 'Minecraft Server Manager',
    frame: false,
    titleBarStyle: 'hidden',
    icon: createAppIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Lock window navigation so external URLs open in the OS default browser rather than hijacking the app
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowedDev = url.startsWith(DEV_UI_URL);
    const allowedFile = url.startsWith('file://');
    if (!allowedDev && !allowedFile) {
      event.preventDefault();
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && minimizeToTray) {
      event.preventDefault();
      mainWindow?.hide();
      if (!notifiedTrayOnce && tray && process.platform === 'win32') {
        notifiedTrayOnce = true;
        tray.displayBalloon({
          title: 'Minecraft Server Manager',
          content: 'Still running in the system tray. Your Minecraft servers remain active.',
        });
      }
    }
  });

  const prodCandidates = [
    path.join(process.resourcesPath, 'renderer', 'index.html'),
    path.resolve(__dirname, '..', 'resources', 'renderer', 'index.html'),
    path.resolve(__dirname, '..', '..', 'renderer', 'dist', 'index.html'),
  ];
  const prodIndex = prodCandidates.find((p) => fs.existsSync(p));
  const useDevServer =
    process.argv.includes('--dev') ||
    process.env.MSM_USE_DEV_SERVER === '1' ||
    !prodIndex;

  if (useDevServer) {
    void mainWindow.loadURL(DEV_UI_URL);
  } else {
    void mainWindow.loadFile(prodIndex);
  }
}

function resolveNotepadPlusPlus(customExe?: string): string | null {
  const candidates = [
    customExe,
    'C:\\Program Files\\Notepad++\\notepad++.exe',
    'C:\\Program Files (x86)\\Notepad++\\notepad++.exe',
  ].filter((c): c is string => Boolean(c && c.trim()));

  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

function registerIpc(port: number): void {
  ipcMain.handle('msm:get-daemon-connection', async () => {
    // Wait briefly if token is just being written
    for (let i = 0; i < 10; i++) {
      const token = readDaemonToken();
      if (token) {
        return {
          baseUrl: `http://127.0.0.1:${port}`,
          wsUrl: `ws://127.0.0.1:${port}/ws`,
          token,
        };
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      token: readDaemonToken(),
    };
  });

  ipcMain.handle('msm:pick-folder', async (_e, defaultPath?: string) => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0]!;
  });

  ipcMain.handle(
    'msm:pick-file',
    async (
      _e,
      options?: {
        title?: string;
        defaultPath?: string;
        filters?: Array<{ name: string; extensions: string[] }>;
      },
    ) => {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: options?.title,
        defaultPath:
          options?.defaultPath && fs.existsSync(options.defaultPath)
            ? options.defaultPath
            : undefined,
        filters: options?.filters,
        properties: ['openFile'],
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0]!;
    },
  );

  ipcMain.handle('msm:open-notepadpp', async (_e, filePath: string, customExePath?: string) => {
    try {
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return { ok: false, error: `File not found: ${filePath}` };
      }
      const nppExe = resolveNotepadPlusPlus(customExePath);
      const editorExe = nppExe || 'notepad.exe';
      // Always launch a dedicated text editor directly — NEVER use shell.openPath on scripts/executables!
      const child = spawn(editorExe, [filePath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('msm:open-explorer', async (_e, targetPath: string, highlightFile?: boolean) => {
    try {
      if (!fs.existsSync(targetPath)) {
        return { ok: false, error: `Path not found: ${targetPath}` };
      }
      const stat = fs.statSync(targetPath);
      // Never call shell.openPath on a file (which would execute .bat/.exe); always reveal files in Explorer
      if (highlightFile || stat.isFile()) {
        shell.showItemInFolder(targetPath);
        return { ok: true };
      }
      const errMsg = await shell.openPath(targetPath);
      return errMsg ? { ok: false, error: errMsg } : { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('msm:open-external', async (_e, url: string) => {
    if (!isSafeExternalUrl(url)) {
      throw new Error('Blocked unsafe external URL protocol.');
    }
    await shell.openExternal(url);
  });

  ipcMain.handle('msm:set-minimize-to-tray', (_e, enabled: boolean) => {
    minimizeToTray = Boolean(enabled);
  });

  ipcMain.handle('msm:set-launch-on-login', (_e, enabled: boolean) => {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      args: ['--minimized'],
    });
  });

  ipcMain.handle('msm:window-control', (_e, action: 'minimize' | 'maximize' | 'close') => {
    if (!mainWindow) return;
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    } else if (action === 'close') {
      mainWindow.close();
    }
  });

  ipcMain.handle('msm:update-get-status', () => updater?.getStatus());
  ipcMain.handle('msm:update-check', () => updater?.checkForUpdates(false));
  ipcMain.handle('msm:update-install', () => updater?.downloadAndInstall());
  ipcMain.handle('msm:update-set-prereleases', (_e, enabled: boolean) =>
    updater?.setIncludePrereleases(Boolean(enabled)),
  );
}

// Set Windows AppUserModelId for proper Taskbar icon & notification grouping
if (process.platform === 'win32') {
  app.setAppUserModelId('com.msm.minecraft-server-manager');
}

// Single-instance lock so launching a second shortcut focuses the existing window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (!mainWindow.isVisible()) mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const port = readConfiguredPort();
    activeDaemonPort = port;
    await ensureDaemonRunning(port);
    updater = new AppUpdater(
      () => mainWindow,
      () => {
        isQuitting = true;
        updater?.stop();
        const daemonPid = spawnedDaemon && !spawnedDaemon.killed ? spawnedDaemon.pid : undefined;
        void requestGracefulDaemonShutdown(activeDaemonPort);
        return { daemonPid };
      },
      configuredIncludePrereleases,
    );
    registerIpc(port);
    setupTray();
    const startMinimized = process.argv.includes('--minimized');
    createWindow(startMinimized);
    updater.startBackgroundChecks();
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    updater?.stop();
    if (spawnedDaemon && !spawnedDaemon.killed && !daemonShutdownDone) {
      event.preventDefault();
      mainWindow?.hide();
      void requestGracefulDaemonShutdown(activeDaemonPort).finally(() => {
        app.quit();
      });
    }
  });
}
