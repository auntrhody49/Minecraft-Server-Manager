import { contextBridge, ipcRenderer } from 'electron';

export interface UpdateStatusPayload {
  state:
    | 'idle'
    | 'checking'
    | 'up-to-date'
    | 'available'
    | 'downloading'
    | 'verifying'
    | 'installing'
    | 'error';
  repo: string;
  currentVersion: string;
  includePrereleases?: boolean;
  latestVersion?: string;
  isPrerelease?: boolean;
  releaseUrl?: string;
  releaseNotes?: string;
  publishedAt?: string;
  downloadPercent?: number;
  bytesDownloaded?: number;
  totalBytes?: number;
  lastCheckedAt?: string;
  error?: string;
}

export interface DesktopBridge {
  isElectron: true;
  getDaemonConnection: () => Promise<{ baseUrl: string; wsUrl: string; token: string }>;
  pickFolder: (defaultPath?: string) => Promise<string | null>;
  pickFile: (options?: {
    title?: string;
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<string | null>;
  openInNotepadPlusPlus: (filePath: string, customExePath?: string) => Promise<{ ok: boolean; error?: string }>;
  openInExplorer: (targetPath: string, highlightFile?: boolean) => Promise<{ ok: boolean; error?: string }>;
  openExternal: (url: string) => Promise<void>;
  setMinimizeToTray: (enabled: boolean) => Promise<void>;
  setLaunchOnLogin: (enabled: boolean) => Promise<void>;
  windowControl: (action: 'minimize' | 'maximize' | 'close') => Promise<void>;
  getUpdateStatus: () => Promise<UpdateStatusPayload>;
  checkForUpdates: () => Promise<UpdateStatusPayload>;
  downloadAndInstallUpdate: () => Promise<{ ok: boolean; error?: string }>;
  setIncludePrereleases: (enabled: boolean) => Promise<UpdateStatusPayload | undefined>;
  onUpdateStatus: (callback: (status: UpdateStatusPayload) => void) => () => void;
}

const api: DesktopBridge = {
  isElectron: true,
  getDaemonConnection: () => ipcRenderer.invoke('msm:get-daemon-connection'),
  pickFolder: (defaultPath) => ipcRenderer.invoke('msm:pick-folder', defaultPath),
  pickFile: (options) => ipcRenderer.invoke('msm:pick-file', options),
  openInNotepadPlusPlus: (filePath, customExePath) =>
    ipcRenderer.invoke('msm:open-notepadpp', filePath, customExePath),
  openInExplorer: (targetPath, highlightFile) =>
    ipcRenderer.invoke('msm:open-explorer', targetPath, highlightFile),
  openExternal: (url) => ipcRenderer.invoke('msm:open-external', url),
  setMinimizeToTray: (enabled) => ipcRenderer.invoke('msm:set-minimize-to-tray', enabled),
  setLaunchOnLogin: (enabled) => ipcRenderer.invoke('msm:set-launch-on-login', enabled),
  windowControl: (action) => ipcRenderer.invoke('msm:window-control', action),
  getUpdateStatus: () => ipcRenderer.invoke('msm:update-get-status'),
  checkForUpdates: () => ipcRenderer.invoke('msm:update-check'),
  downloadAndInstallUpdate: () => ipcRenderer.invoke('msm:update-install'),
  setIncludePrereleases: (enabled) => ipcRenderer.invoke('msm:update-set-prereleases', enabled),
  onUpdateStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: UpdateStatusPayload) => {
      callback(status);
    };
    ipcRenderer.on('msm:update-status', listener);
    return () => ipcRenderer.removeListener('msm:update-status', listener);
  },
};

contextBridge.exposeInMainWorld('msmDesktop', api);
