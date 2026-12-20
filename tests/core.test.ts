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
import { toggleModOrPlugin } from '../packages/daemon/src/mods/modsManager.js';
import { BackupManager } from '../packages/daemon/src/backups/backupManager.js';
import { GoogleDriveService } from '../packages/daemon/src/cloud/googleDriveService.js';
import { DataStore } from '../packages/daemon/src/config/store.js';
import { ProcessManager } from '../packages/daemon/src/servers/processManager.js';
import { WsHub } from '../packages/daemon/src/ws/hub.js';
import {
  createDefaultBackupSettings,
  createDefaultUiConfig,
  type ServerProfile,
} from '../packages/shared/src/index.js';

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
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
});
