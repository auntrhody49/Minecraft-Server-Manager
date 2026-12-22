import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  parseServerProperties,
  serializeServerProperties,
} from '../packages/daemon/src/configs/propertiesParser.js';
import { resolveSafeServerPath } from '../packages/daemon/src/files/fileManager.js';
import { detectServerDirectory } from '../packages/daemon/src/servers/serverDetector.js';
import {
  getModsPluginsSummary,
  listModsOrPlugins,
  toggleModOrPlugin,
} from '../packages/daemon/src/mods/modsManager.js';
import {
  BackupManager,
  discoverWorldDirectories,
  verifyZipArchive,
} from '../packages/daemon/src/backups/backupManager.js';
import { GoogleDriveService } from '../packages/daemon/src/cloud/googleDriveService.js';
import { DataStore } from '../packages/daemon/src/config/store.js';
import {
  buildIsolatedMetricsScript,
  ProcessManager,
  type ServerStopEvent,
} from '../packages/daemon/src/servers/processManager.js';
import {
  evaluateOnStopConditions,
  SchedulerManager,
} from '../packages/daemon/src/scheduler/schedulerManager.js';
import { WsHub } from '../packages/daemon/src/ws/hub.js';
import {
  createDefaultBackupSettings,
  createDefaultUiConfig,
  type ScheduleTask,
  type ServerProfile,
} from '../packages/shared/src/index.js';

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('server.properties safe round-trip', () => {
  it('preserves comments, escaping, and unknown MC 26.2 keys while updating targeted values', () => {
    const raw = [
      '#Minecraft server properties',
      'difficulty=normal',
      'level-type=minecraft\\:normal',
      'management-server-secret=SECRET123',
      'pause-when-empty-seconds=60',
      'rcon.password=Pass\\!Word',
      'server-port=25565',
    ].join('\r\n');

    const parsed = parseServerProperties(raw);
    expect(parsed.entries['level-type']).toBe('minecraft:normal');
    expect(parsed.entries['rcon.password']).toBe('Pass!Word');
    expect(parsed.entries['pause-when-empty-seconds']).toBe('60');

    const updated = serializeServerProperties(raw, {
      difficulty: 'hard',
      'level-type': 'minecraft:normal',
    });

    expect(updated).toContain('#Minecraft server properties');
    expect(updated).toContain('difficulty=hard');
    expect(updated).toContain('level-type=minecraft\\:normal');
    expect(updated).toContain('management-server-secret=SECRET123');
    expect(updated).toContain('rcon.password=Pass\\!Word');
    expect(updated).toContain('server-port=25565');
  });
});

describe('Server auto-detector (read-only)', () => {
  it('classifies Fabric server accurately even with leftover plugins/ and spigot.yml', () => {
    const dir = makeTmpDir('msm-fabric-');
    fs.mkdirSync(path.join(dir, '.fabric'));
    fs.mkdirSync(path.join(dir, 'mods'));
    fs.mkdirSync(path.join(dir, 'plugins'));
    fs.writeFileSync(path.join(dir, 'spigot.yml'), 'settings: {}');
    fs.writeFileSync(path.join(dir, 'fabric-server-launch.jar'), '');
    fs.writeFileSync(path.join(dir, 'fabric-server-launcher.properties'), 'serverJar=server.jar\n');
    fs.writeFileSync(
      path.join(dir, 'start.bat'),
      '@echo off\r\njava -Xmx6G -Xms6G -jar fabric-server-launch.jar nogui\r\npause',
    );
    fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=25565\nmax-players=20\n');

    const detected = detectServerDirectory(dir);
    expect(detected.loader).toBe('fabric');
    expect(detected.port).toBe(25565);
    expect(detected.launch.mode).toBe('java-direct');
    expect(detected.launch.maxRamMb).toBe(6144);
    expect(detected.launch.minRamMb).toBe(6144);
    expect(detected.launch.serverJar).toBe('fabric-server-launch.jar');
    expect(detected.launch.extraProgramArgs).toContain('nogui');
    expect(detected.warnings.some((w) => w.includes('pause'))).toBe(true);
  });

  it('parses Forge run.bat with quoted Zulu Java 17 path, @user_jvm_args.txt, and @win_args.txt', () => {
    const dir = makeTmpDir('msm-forge-');
    const forgeVerDir = path.join(dir, 'libraries', 'net', 'minecraftforge', 'forge', '1.20.1-47.4.29');
    fs.mkdirSync(forgeVerDir, { recursive: true });
    fs.writeFileSync(path.join(forgeVerDir, 'win_args.txt'), '-cp foo');
    fs.writeFileSync(path.join(dir, 'user_jvm_args.txt'), '# comment\n-Xmx8G\n');
    fs.writeFileSync(
      path.join(dir, 'run.bat'),
      '@echo off\r\n"C:\\Program Files\\Zulu\\zulu-17\\bin\\java.exe" @user_jvm_args.txt @libraries/net/minecraftforge/forge/1.20.1-47.4.29/win_args.txt %*\r\npause',
    );
    fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=25566\nmax-players=20\n');

    const detected = detectServerDirectory(dir);
    expect(detected.loader).toBe('forge');
    expect(detected.mcVersion).toBe('1.20.1');
    expect(detected.port).toBe(25566);
    expect(detected.launch.javaPath).toBe('C:\\Program Files\\Zulu\\zulu-17\\bin\\java.exe');
    expect(detected.launch.maxRamMb).toBe(8192);
    expect(detected.launch.useJvmArgsFile).toBe(true);
    expect(detected.launch.forgeArgsFile).toBe('libraries/net/minecraftforge/forge/1.20.1-47.4.29/win_args.txt');
    expect(detected.launch.extraProgramArgs).toContain('nogui');
  });
});

describe('File browser safety & Mod toggling', () => {
  it('blocks path traversal and NTFS junction escapes outside server root', () => {
    const dir = makeTmpDir('msm-files-');
    const outsideDir = makeTmpDir('msm-outside-');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET');

    expect(() => resolveSafeServerPath(dir, '..\\..\\Windows\\System32')).toThrow(/Access denied/i);
    expect(() => resolveSafeServerPath(dir, '../secret.txt')).toThrow(/Access denied/i);
    expect(resolveSafeServerPath(dir, 'config/test.toml')).toBe(path.join(dir, 'config', 'test.toml'));

    // Create an NTFS directory junction inside server root pointing to outsideDir
    // (or simulate realpath resolution when OS policy / sandbox forbids creating reparse points)
    const junctionPath = path.join(dir, 'linked-outside');
    let createdJunction = false;
    try {
      fs.symlinkSync(outsideDir, junctionPath, 'junction');
      createdJunction = true;
    } catch {
      fs.mkdirSync(junctionPath, { recursive: true });
    }

    if (createdJunction) {
      expect(() => resolveSafeServerPath(dir, 'linked-outside/secret.txt')).toThrow(/Access denied/i);
    } else {
      const origRealpath = fs.realpathSync.bind(fs);
      const spy = vi.spyOn(fs, 'realpathSync').mockImplementation(((p: fs.PathLike) => {
        if (path.resolve(String(p)).toLowerCase() === path.resolve(junctionPath).toLowerCase()) {
          return outsideDir;
        }
        return origRealpath(p);
      }) as typeof fs.realpathSync);
      try {
        expect(() => resolveSafeServerPath(dir, 'linked-outside/secret.txt')).toThrow(/Access denied/i);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('toggles .jar <-> .jar.disabled in place without moving directories', () => {
    const dir = makeTmpDir('msm-mods-');
    fs.mkdirSync(path.join(dir, 'mods'));
    fs.writeFileSync(path.join(dir, 'mods', 'lithium.jar'), 'fake');

    const disabled = toggleModOrPlugin(dir, 'fabric', 'lithium.jar');
    expect(disabled.enabled).toBe(false);
    expect(disabled.fileName).toBe('lithium.jar.disabled');
    expect(fs.existsSync(path.join(dir, 'mods', 'lithium.jar.disabled'))).toBe(true);

    const enabled = toggleModOrPlugin(dir, 'fabric', 'lithium.jar.disabled');
    expect(enabled.enabled).toBe(true);
    expect(enabled.fileName).toBe('lithium.jar');
    expect(fs.existsSync(path.join(dir, 'mods', 'lithium.jar'))).toBe(true);
  });

  it('separates native mods/plugins ecosystem and flags inactive leftover opposite folders', async () => {
    // 1. Fabric server with leftover plugins/ folder from earlier Paper install
    const fabricWithLegacy = makeTmpDir('msm-fabric-legacy-');
    fs.mkdirSync(path.join(fabricWithLegacy, 'mods'));
    fs.mkdirSync(path.join(fabricWithLegacy, 'plugins'));
    fs.writeFileSync(path.join(fabricWithLegacy, 'mods', 'lithium.jar'), 'mod');
    fs.writeFileSync(path.join(fabricWithLegacy, 'plugins', 'essentials.jar'), 'plugin');

    const fabricRes = await listModsOrPlugins(fabricWithLegacy, 'fabric');
    expect(fabricRes.folder).toBe('mods');
    expect(fabricRes.summary.primaryKind).toBe('mods');
    expect(fabricRes.summary.secondaryKind).toBe('plugins');
    expect(fabricRes.summary.hasInactiveOppositeFolder).toBe(true);
    expect(fabricRes.summary.modsCount).toBe(1);
    expect(fabricRes.summary.pluginsCount).toBe(1);

    // 2. Clean Fabric server with no plugins/ folder should NOT flag secondary tab
    const cleanFabric = makeTmpDir('msm-fabric-clean-');
    fs.mkdirSync(path.join(cleanFabric, 'mods'));
    fs.writeFileSync(path.join(cleanFabric, 'mods', 'sodium.jar'), 'mod');
    const cleanSummary = getModsPluginsSummary(cleanFabric, 'fabric');
    expect(cleanSummary.primaryKind).toBe('mods');
    expect(cleanSummary.hasInactiveOppositeFolder).toBe(false);

    // 3. Paper server with leftover mods/ folder flags mods/ as inactive opposite folder
    const paperWithLegacy = makeTmpDir('msm-paper-legacy-');
    fs.mkdirSync(path.join(paperWithLegacy, 'plugins'));
    fs.mkdirSync(path.join(paperWithLegacy, 'mods'));
    fs.writeFileSync(path.join(paperWithLegacy, 'plugins', 'worldedit.jar'), 'plugin');
    fs.writeFileSync(path.join(paperWithLegacy, 'mods', 'old-mod.jar'), 'mod');
    const paperSummary = getModsPluginsSummary(paperWithLegacy, 'paper');
    expect(paperSummary.primaryKind).toBe('plugins');
    expect(paperSummary.secondaryKind).toBe('mods');
    expect(paperSummary.hasInactiveOppositeFolder).toBe(true);
  });

  it('generates strictly PID-scoped metrics queries without system-wide process enumeration', () => {
    const directScript = buildIsolatedMetricsScript([
      { pid: 4242, includeChildren: false },
      { pid: 8080, includeChildren: false },
    ]);
    expect(directScript).toContain('Get-Process -Id 4242,8080');
    expect(directScript).not.toContain('Win32_Process');
    expect(directScript).not.toMatch(/Get-Process\s+-ErrorAction/);

    const scriptModeScript = buildIsolatedMetricsScript([
      { pid: 1337, includeChildren: true },
    ]);
    expect(scriptModeScript).toContain('ProcessId=$_ OR ParentProcessId=$_');
    expect(scriptModeScript).toContain('Get-Process -Id $r');
    expect(scriptModeScript).not.toMatch(/Get-Process\s+-ErrorAction/);

    expect(buildIsolatedMetricsScript([{ pid: -1, includeChildren: false }])).toBe('');
  });
});

describe('Maximum-caution Backup & Safe Restore engine', () => {
  it('blocks storing backups inside the server folder, creates verified archives, and runs safe restore with pre-restore snapshot', async () => {
    const dataDir = makeTmpDir('msm-data-');
    const serverDir = makeTmpDir('msm-srv-');
    const backupRoot = makeTmpDir('msm-bkp-');
    process.env.MSM_DATA_DIR = dataDir;

    // Create sample server structure
    fs.mkdirSync(path.join(serverDir, 'world', 'serverconfig'), { recursive: true });
    fs.mkdirSync(path.join(serverDir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(serverDir, 'mods'), { recursive: true });
    fs.mkdirSync(path.join(serverDir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'server.properties'), 'level-name=world\ndifficulty=normal\n');
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'ORIGINAL_WORLD_BYTES');
    fs.writeFileSync(path.join(serverDir, 'world', 'session.lock'), 'LOCKED');
    fs.writeFileSync(path.join(serverDir, 'world', 'serverconfig', 'forge-server.toml'), 'ok = true\n');
    fs.writeFileSync(path.join(serverDir, 'config', 'mod.toml'), 'setting = 1\n');
    fs.writeFileSync(path.join(serverDir, 'mods', 'keepme.jar'), 'MOD_BYTES');
    fs.writeFileSync(path.join(serverDir, 'backups', 'old-mod-backup.zip'), 'SKIP_ME');

    const store = new DataStore();
    store.updateSettings({ backupRootDir: backupRoot });
    const wsHub = new WsHub(store.daemonToken, new Date().toISOString(), 'standalone');
    const pm = new ProcessManager(store, wsHub);
    const cloud = new GoogleDriveService(store);
    const bm = new BackupManager(store, pm, cloud, wsHub);

    const server: ServerProfile = {
      id: 'srv-test-1',
      name: 'TestModpack',
      path: serverDir,
      loader: 'forge',
      autoStartOnBoot: false,
      autoRestartOnCrash: false,
      launch: {
        mode: 'java-direct',
        javaPath: 'java',
        jvmArgs: [],
        extraProgramArgs: ['nogui'],
        gracefulStopTimeoutSec: 30,
      },
      backupSettings: createDefaultBackupSettings(),
      ui: createDefaultUiConfig('forge', 'TestModpack'),
      createdAt: new Date().toISOString(),
    };
    store.upsertServer(server);

    // 1. Refuse backup destination inside server directory
    const badServer: ServerProfile = {
      ...server,
      backupSettings: { ...server.backupSettings, customDir: path.join(serverDir, 'backups') },
    };
    expect(() => bm.resolveBackupDir(badServer)).toThrow(/Safety block/i);

    // 2. Create verified Worlds + Configs backup
    const rec = await bm.createBackup(server.id, { profile: 'worlds-configs', note: 'Clean snapshot' });
    expect(rec.verified).toBe(true);
    expect(rec.sha256.length).toBe(64);
    expect(rec.md5.length).toBe(32);
    expect(fs.existsSync(rec.localPath)).toBe(true);

    // 3. Re-verify existing backup
    const verified = await bm.verifyExistingBackup(rec.id);
    expect(verified.valid).toBe(true);
    expect(verified.sha256Matches).toBe(true);

    // 4. Mutate world, then test restore confirmation guard & safe restore
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'CORRUPTED_WORLD');
    await expect(bm.restoreBackup(server.id, rec.id, 'WrongName')).rejects.toThrow(/confirmation mismatch/i);

    const restored = await bm.restoreBackup(server.id, rec.id, 'TestModpack');
    expect(restored.restoredFiles).toBeGreaterThan(0);
    // Original world restored!
    expect(fs.readFileSync(path.join(serverDir, 'world', 'level.dat'), 'utf8')).toBe('ORIGINAL_WORLD_BYTES');
    // Unrelated mods/ folder stayed completely untouched!
    expect(fs.readFileSync(path.join(serverDir, 'mods', 'keepme.jar'), 'utf8')).toBe('MOD_BYTES');
    // Mandatory pre-restore safety snapshot was created!
    const safetySnap = store.getBackup(restored.safetyBackupId);
    expect(safetySnap?.trigger).toBe('pre-restore');
    expect(safetySnap?.verified).toBe(true);
  });

  it('evaluates on-server-stop backup rules (restart, crash, min/max uptime, players, cooldown) and triggers backup on stop', async () => {
    const baseTask: ScheduleTask = {
      id: 'sch-stop-1',
      serverId: 'srv-1',
      name: 'Stop Backup',
      enabled: true,
      trigger: 'on-server-stop',
      cron: '',
      action: 'backup',
      payload: {
        backupProfile: 'worlds-configs',
        onStop: {
          skipOnRestart: true,
          skipOnCrash: true,
          minUptimeMinutes: 5,
          maxUptimeMinutes: 60,
          onlyIfPlayersJoined: true,
          cooldownMinutes: 15,
        },
      },
    };

    const baseEvent: ServerStopEvent = {
      serverId: 'srv-1',
      exitCode: 0,
      wasStopRequested: true,
      isRestart: false,
      isCrash: false,
      uptimeSec: 20 * 60, // 20 minutes
      hadPlayers: true,
    };

    // Passes all rules
    expect(evaluateOnStopConditions(baseTask, baseEvent).shouldRun).toBe(true);

    // Skips restart when skipOnRestart is true; runs when false
    expect(evaluateOnStopConditions(baseTask, { ...baseEvent, isRestart: true }).shouldRun).toBe(false);
    expect(
      evaluateOnStopConditions(
        { ...baseTask, payload: { ...baseTask.payload, onStop: { ...baseTask.payload.onStop, skipOnRestart: false } } },
        { ...baseEvent, isRestart: true },
      ).shouldRun,
    ).toBe(true);

    // Skips crash when skipOnCrash is true
    expect(evaluateOnStopConditions(baseTask, { ...baseEvent, isCrash: true, exitCode: 1 }).shouldRun).toBe(false);

    // Enforces minUptimeMinutes and maxUptimeMinutes
    expect(evaluateOnStopConditions(baseTask, { ...baseEvent, uptimeSec: 2 * 60 }).shouldRun).toBe(false);
    expect(evaluateOnStopConditions(baseTask, { ...baseEvent, uptimeSec: 65 * 60 }).shouldRun).toBe(false);

    // Enforces onlyIfPlayersJoined
    expect(evaluateOnStopConditions(baseTask, { ...baseEvent, hadPlayers: false }).shouldRun).toBe(false);

    // Enforces cooldownMinutes after recent successful run
    const now = Date.now();
    const recentTask: ScheduleTask = {
      ...baseTask,
      lastStatus: 'ok',
      lastRunAt: new Date(now - 5 * 60 * 1000).toISOString(),
    };
    expect(evaluateOnStopConditions(recentTask, baseEvent, now).shouldRun).toBe(false);
    expect(
      evaluateOnStopConditions(
        { ...baseTask, lastStatus: 'ok', lastRunAt: new Date(now - 20 * 60 * 1000).toISOString() },
        baseEvent,
        now,
      ).shouldRun,
    ).toBe(true);

    // End-to-end SchedulerManager.handleServerStopped triggers backup & records skipped status
    const dataDir = makeTmpDir('msm-sch-data-');
    const serverDir = makeTmpDir('msm-sch-srv-');
    const backupRoot = makeTmpDir('msm-sch-bkp-');
    process.env.MSM_DATA_DIR = dataDir;
    fs.mkdirSync(path.join(serverDir, 'world'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'server.properties'), 'level-name=world\n');
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'WORLD_DATA');

    const store = new DataStore();
    store.updateSettings({ backupRootDir: backupRoot });
    const wsHub = new WsHub(store.daemonToken, new Date().toISOString(), 'standalone');
    const pm = new ProcessManager(store, wsHub);
    const cloud = new GoogleDriveService(store);
    const bm = new BackupManager(store, pm, cloud, wsHub);
    const sm = new SchedulerManager(store, pm, bm, wsHub);

    store.upsertServer({
      id: 'srv-1',
      name: 'StopTestServer',
      path: serverDir,
      loader: 'fabric',
      autoStartOnBoot: false,
      autoRestartOnCrash: false,
      launch: {
        mode: 'java-direct',
        javaPath: 'java',
        jvmArgs: [],
        extraProgramArgs: ['nogui'],
        gracefulStopTimeoutSec: 30,
      },
      backupSettings: createDefaultBackupSettings(),
      ui: createDefaultUiConfig('fabric', 'StopTestServer'),
      createdAt: new Date().toISOString(),
    });
    store.upsertSchedule(baseTask);
    sm.startAll();

    // Restart event -> skipped
    await sm.handleServerStopped({ ...baseEvent, isRestart: true });
    expect(store.getSchedule('sch-stop-1')?.lastStatus).toBe('skipped');
    expect(store.getBackups('srv-1').length).toBe(0);

    // Real stop event matching all filters -> creates verified backup!
    await sm.handleServerStopped(baseEvent);
    expect(store.getSchedule('sch-stop-1')?.lastStatus).toBe('ok');
    expect(store.getBackups('srv-1').length).toBe(1);
    expect(store.getBackups('srv-1')[0]?.verified).toBe(true);
    sm.stopAll();
  });
});

describe('Backup reliability & cloud recovery hardening', () => {
  let harnessSeq = 0;

  function setupBackupHarness(serverName = 'Alpha SMP') {
    const serverId = `srv-hardened-${++harnessSeq}`;
    const dataDir = makeTmpDir('msm-bkp-data-');
    const serverDir = makeTmpDir('msm-bkp-srv-');
    const backupRoot = makeTmpDir('msm-bkp-root-');
    process.env.MSM_DATA_DIR = dataDir;

    fs.mkdirSync(path.join(serverDir, 'world', 'region'), { recursive: true });
    fs.mkdirSync(path.join(serverDir, 'world_nether'), { recursive: true });
    fs.mkdirSync(path.join(serverDir, 'lobby'), { recursive: true });
    fs.mkdirSync(path.join(serverDir, 'mods'), { recursive: true });
    fs.mkdirSync(path.join(serverDir, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'server.properties'), 'level-name=world\nserver-port=25565\n');
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'OVERWORLD_V1_DATA_PAYLOAD_0123456789');
    fs.writeFileSync(path.join(serverDir, 'world', 'region', 'r.0.0.mca'), 'REGION_CHUNK_DATA_V1_'.repeat(30));
    fs.writeFileSync(path.join(serverDir, 'world_nether', 'level.dat'), 'NETHER_V1_DATA');
    fs.writeFileSync(path.join(serverDir, 'lobby', 'level.dat'), 'MULTIVERSE_LOBBY_V1');
    fs.writeFileSync(path.join(serverDir, 'mods', 'example.jar'), 'MOD_JAR_BYTES');
    fs.writeFileSync(path.join(serverDir, 'logs', 'latest.log'), 'SERVER_LOG_LINE\n');

    const store = new DataStore();
    store.updateSettings({ backupRootDir: backupRoot });
    const wsHub = new WsHub(store.daemonToken, new Date().toISOString(), 'standalone');
    const pm = new ProcessManager(store, wsHub);
    const cloud = new GoogleDriveService(store);
    const bm = new BackupManager(store, pm, cloud, wsHub);

    const profile: ServerProfile = {
      id: serverId,
      name: serverName,
      path: serverDir,
      loader: 'fabric',
      autoStartOnBoot: false,
      autoRestartOnCrash: false,
      launch: {
        mode: 'java-direct',
        javaPath: 'java',
        jvmArgs: [],
        extraProgramArgs: ['nogui'],
        gracefulStopTimeoutSec: 30,
      },
      backupSettings: { ...createDefaultBackupSettings(), retentionCount: 5 },
      ui: createDefaultUiConfig('fabric', serverName),
      createdAt: new Date().toISOString(),
    };
    store.upsertServer(profile);

    return { serverId, dataDir, serverDir, backupRoot, store, wsHub, pm, cloud, bm, profile };
  }

  it('auto-discovers multi-world level.dat folders and locks folderSlug across renames', async () => {
    const { serverId, serverDir, store, bm } = setupBackupHarness('Alpha SMP');

    const worlds = discoverWorldDirectories(serverDir);
    expect(worlds).toContain('world');
    expect(worlds).toContain('world_nether');
    expect(worlds).toContain('lobby');
    expect(worlds).not.toContain('mods');

    const first = await bm.createBackup(serverId, { profile: 'worlds-configs' });
    expect(first.folderSlug).toBe('Alpha_SMP');
    expect(store.getServer(serverId)?.backupSettings.folderSlug).toBe('Alpha_SMP');
    const dirBeforeRename = bm.resolveBackupDir(store.getServer(serverId)!);

    // Rename server display name — backup subfolder must remain locked to Alpha_SMP
    const srv = store.getServer(serverId)!;
    store.upsertServer({ ...srv, name: 'Beta SMP Renamed' });
    const dirAfterRename = bm.resolveBackupDir(store.getServer(serverId)!);
    expect(dirAfterRename).toBe(dirBeforeRename);

    const second = await bm.createBackup(serverId, { profile: 'worlds-configs' });
    expect(path.dirname(second.localPath)).toBe(dirBeforeRename);
    expect(second.folderSlug).toBe('Alpha_SMP');
  });

  it('fails loudly when a critical world file is locked, but skips non-critical locked logs', async () => {
    const { serverId, bm } = setupBackupHarness();
    const realOpenSync = fs.openSync.bind(fs);

    // Lock a critical world region file -> MUST fail loudly and leave no backup record
    const regionSpy = vi.spyOn(fs, 'openSync').mockImplementation((p, flags, mode) => {
      if (String(p).endsWith('r.0.0.mca')) {
        const err = new Error('EBUSY: resource busy or locked') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      }
      return realOpenSync(p, flags, mode);
    });

    await expect(bm.createBackup(serverId, { profile: 'worlds-configs' })).rejects.toThrow(
      /critical world\/config file/i,
    );
    regionSpy.mockRestore();

    // Lock only a non-critical log file in full backup -> succeeds and records skippedFiles
    const logSpy = vi.spyOn(fs, 'openSync').mockImplementation((p, flags, mode) => {
      if (String(p).endsWith('latest.log')) {
        const err = new Error('EBUSY: resource busy') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      }
      return realOpenSync(p, flags, mode);
    });

    const full = await bm.createBackup(serverId, { profile: 'full' });
    logSpy.mockRestore();

    expect(full.verified).toBe(true);
    expect(full.skippedFiles).toContain('logs/latest.log');
  });

  it('detects compressed payload byte corruption via deep CRC-32 stream verification', async () => {
    const { serverId, bm } = setupBackupHarness();
    const record = await bm.createBackup(serverId, { profile: 'worlds-configs' });

    // Clean archive passes deep stream verification
    const okCheck = await verifyZipArchive(record.localPath, { verifyStreams: true });
    expect(okCheck.valid).toBe(true);

    // Corrupt bytes inside the ZIP payload area (preserving local header + central directory framing)
    const buf = fs.readFileSync(record.localPath);
    const corruptCopy = path.join(path.dirname(record.localPath), 'corrupted.zip');
    const mid = Math.min(buf.length - 64, 80);
    buf[mid] = buf[mid] ^ 0xff;
    buf[mid + 1] = buf[mid + 1] ^ 0xaa;
    fs.writeFileSync(corruptCopy, buf);

    const badCheck = await verifyZipArchive(corruptCopy, { verifyStreams: true });
    expect(badCheck.valid).toBe(false);
  });

  it('decouples cloud upload failure from verified local backup success', async () => {
    const { serverId, store, cloud, bm } = setupBackupHarness();
    const mirrorDir = makeTmpDir('msm-cloud-fail-');
    store.updateSettings({
      cloud: {
        ...store.getSettings().cloud,
        provider: 'gdrive-folder',
        gdriveFolder: { mirrorPath: mirrorDir },
      },
    });

    vi.spyOn(cloud, 'uploadBackup').mockRejectedValue(new Error('Simulated network drop'));

    const record = await bm.createBackup(serverId, {
      profile: 'worlds-configs',
      uploadToCloud: true,
    });

    expect(record.verified).toBe(true);
    expect(fs.existsSync(record.localPath)).toBe(true);
    expect(record.cloudSync.status).toBe('failed');
    expect(record.cloudSync.error).toContain('Simulated network drop');
  });

  it('preserves Cloud-Only backups on local pruning, auto-downloads on restore, and scans/imports backup folders', async () => {
    const { serverId, serverDir, store, bm } = setupBackupHarness('CloudWorld');
    const mirrorDir = makeTmpDir('msm-cloud-mirror-');
    store.updateSettings({
      cloud: {
        ...store.getSettings().cloud,
        provider: 'gdrive-folder',
        gdriveFolder: { mirrorPath: mirrorDir },
      },
    });
    const srv = store.getServer(serverId)!;
    store.upsertServer({
      ...srv,
      backupSettings: { ...srv.backupSettings, retentionCount: 1, autoUploadToCloud: true },
    });

    // Create backup #1 (V1 world) and sync to gdrive-folder mirror
    const b1 = await bm.createBackup(serverId, { profile: 'worlds-configs', uploadToCloud: true });
    expect(b1.cloudSync.status).toBe('synced');
    expect(fs.existsSync(b1.localPath)).toBe(true);

    // Mutate world to V2 and create backup #2 -> retentionCount=1 prunes b1's local file ONLY
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'OVERWORLD_V2_MUTATED');
    fs.writeFileSync(path.join(serverDir, 'lobby', 'level.dat'), 'MULTIVERSE_LOBBY_V2');
    const b2 = await bm.createBackup(serverId, { profile: 'worlds-configs', uploadToCloud: true });
    expect(fs.existsSync(b2.localPath)).toBe(true);

    // b1 is pruned locally, but its BackupRecord stays as Cloud-Only!
    expect(fs.existsSync(b1.localPath)).toBe(false);
    expect(store.getBackup(b1.id)?.cloudSync.status).toBe('synced');

    // Deleting a synced local backup (b2) removes only the local file and preserves the Cloud-Only record
    const delLocal = bm.deleteBackup(b2.id);
    expect(delLocal.keptCloudRecord).toBe(true);
    expect(fs.existsSync(b2.localPath)).toBe(false);
    expect(store.getBackup(b2.id)).toBeDefined();

    // Deleting the now Cloud-Only record removes it from index
    const delCloudOnly = bm.deleteBackup(b2.id);
    expect(delCloudOnly.keptCloudRecord).toBe(false);
    expect(store.getBackup(b2.id)).toBeUndefined();

    // Restoring Cloud-Only b1 automatically downloads it from gdrive-folder mirror & restores V1 worlds!
    const restored = await bm.restoreBackup(serverId, b1.id, 'CloudWorld');
    expect(restored.restoredFiles).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(serverDir, 'world', 'level.dat'), 'utf8')).toBe(
      'OVERWORLD_V1_DATA_PAYLOAD_0123456789',
    );
    expect(fs.readFileSync(path.join(serverDir, 'lobby', 'level.dat'), 'utf8')).toBe(
      'MULTIVERSE_LOBBY_V1',
    );
    expect(fs.existsSync(b1.localPath)).toBe(true);

    // Simulate a wiped/reinstalled backup index while .zip + .meta.json remain on disk -> scanAndImportBackups re-indexes them!
    for (const existing of store.getBackups(serverId)) {
      store.removeBackupRecord(existing.id);
    }
    expect(store.getBackups(serverId).length).toBe(0);

    const scanRes = await bm.scanAndImportBackups(serverId);
    expect(scanRes.imported).toBeGreaterThanOrEqual(2); // b1 + pre-restore safety snapshot
    expect(store.getBackups(serverId).length).toBe(scanRes.imported);
    expect(store.getBackups(serverId).every((b) => b.verified)).toBe(true);
  });

  it('automatically rolls back original world directory if restore copy fails mid-flight', async () => {
    const { serverId, serverDir, bm } = setupBackupHarness('RollbackSrv');

    const b1 = await bm.createBackup(serverId, { profile: 'worlds-configs' });

    // Modify live world to V2
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'LIVE_V2_MUST_SURVIVE_ROLLBACK');

    // Simulate a disk failure during cpSync into serverDir/world
    const realCpSync = fs.cpSync.bind(fs);
    vi.spyOn(fs, 'cpSync').mockImplementation((src, dest, opts) => {
      if (path.basename(String(dest)) === 'world') {
        throw new Error('ENOSPC: simulated disk full during restore');
      }
      return realCpSync(src, dest, opts);
    });

    await expect(bm.restoreBackup(serverId, b1.id, 'RollbackSrv')).rejects.toThrow(
      /ENOSPC: simulated disk full/,
    );

    // Original live V2 world must be rolled back completely intact with no leftover temp folders!
    expect(fs.readFileSync(path.join(serverDir, 'world', 'level.dat'), 'utf8')).toBe(
      'LIVE_V2_MUST_SURVIVE_ROLLBACK',
    );
    const leftoverTemps = fs
      .readdirSync(serverDir)
      .filter((name) => name.includes('.msm-pre-restore-'));
    expect(leftoverTemps).toEqual([]);
  });
});
