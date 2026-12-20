import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  createDefaultAppSettings,
  type AppSettings,
  type BackupRecord,
  type ScheduleTask,
  type ServerProfile,
} from '@msm/shared';
import { getDaemonTokenPath, getDataDir } from './paths.js';

export interface SecretStoreData {
  gdriveClientSecret?: string;
  gdriveRefreshToken?: string;
  gdriveAccessToken?: string;
  gdriveTokenExpiry?: number;
  cloudflareTunnelToken?: string;
  remoteConnectionTokens?: Record<string, string>;
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (err) {
    // Try reading .bak fallback if primary was ever interrupted
    const bakPath = `${filePath}.bak`;
    try {
      if (fs.existsSync(bakPath)) {
        const rawBak = fs.readFileSync(bakPath, 'utf8');
        return JSON.parse(rawBak) as T;
      }
    } catch {
      // Ignore secondary failure
    }
    console.error(`[store] Failed to read ${filePath}:`, err);
    return fallback;
  }
}

/**
 * Atomic JSON write: writes to .tmp, backs up existing file to .bak, then renames .tmp -> target.
 */
function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const bakPath = `${filePath}.bak`;
  const content = JSON.stringify(data, null, 2);

  fs.writeFileSync(tmpPath, content, 'utf8');
  if (fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, bakPath);
    } catch {
      // Non-fatal backup failure
    }
  }
  fs.renameSync(tmpPath, filePath);
}

/**
 * Encrypts sensitive secrets at rest using AES-256-GCM keyed from the local
 * machine daemon key (kept inside ProgramData so both pre-login boot service
 * and desktop UI can access it consistently).
 */
function getSecretKey(): Buffer {
  const keyPath = path.join(getDataDir(), '.secret.key');
  if (!fs.existsSync(keyPath)) {
    const key = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(keyPath, key, { encoding: 'utf8', mode: 0o600 });
  }
  const hex = fs.readFileSync(keyPath, 'utf8').trim();
  return Buffer.from(hex, 'hex');
}

function encryptSecretPayload(obj: SecretStoreData): string {
  const key = getSecretKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  });
}

function decryptSecretPayload(raw: string): SecretStoreData {
  const parsed = JSON.parse(raw) as { v: number; iv: string; tag: string; data: string };
  const key = getSecretKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as SecretStoreData;
}

export class DataStore {
  private readonly settingsPath: string;
  private readonly serversPath: string;
  private readonly schedulesPath: string;
  private readonly backupsPath: string;
  private readonly secretsPath: string;

  private settings: AppSettings;
  private servers: ServerProfile[];
  private schedules: ScheduleTask[];
  private backups: BackupRecord[];
  private secrets: SecretStoreData;
  public readonly daemonToken: string;

  constructor() {
    const dataDir = getDataDir();
    this.settingsPath = path.join(dataDir, 'settings.json');
    this.serversPath = path.join(dataDir, 'servers.json');
    this.schedulesPath = path.join(dataDir, 'schedules.json');
    this.backupsPath = path.join(dataDir, 'backups-index.json');
    this.secretsPath = path.join(dataDir, 'secrets.enc.json');

    this.daemonToken = this.ensureDaemonToken();
    this.settings = this.loadSettings();
    this.servers = readJsonFile<ServerProfile[]>(this.serversPath, []);
    this.schedules = readJsonFile<ScheduleTask[]>(this.schedulesPath, []);
    this.backups = readJsonFile<BackupRecord[]>(this.backupsPath, []);
    this.secrets = this.loadSecrets();
  }

  private ensureDaemonToken(): string {
    const tokenPath = getDaemonTokenPath();
    if (fs.existsSync(tokenPath)) {
      const existing = fs.readFileSync(tokenPath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const token = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, token, { encoding: 'utf8', mode: 0o600 });
    return token;
  }

  private loadSettings(): AppSettings {
    const defaults = createDefaultAppSettings();
    const saved = readJsonFile<Partial<AppSettings>>(this.settingsPath, {});
    return {
      ...defaults,
      ...saved,
      appearance: {
        ...defaults.appearance,
        ...(saved.appearance ?? {}),
        animations: {
          ...defaults.appearance.animations,
          ...(saved.appearance?.animations ?? {}),
        },
        toasts: {
          ...defaults.appearance.toasts,
          ...(saved.appearance?.toasts ?? {}),
        },
      },
      remoteSharing: {
        ...defaults.remoteSharing,
        ...(saved.remoteSharing ?? {}),
        cloudflareTunnel: {
          ...defaults.remoteSharing.cloudflareTunnel,
          ...(saved.remoteSharing?.cloudflareTunnel ?? {}),
        },
      },
      cloud: {
        ...defaults.cloud,
        ...(saved.cloud ?? {}),
        gdriveApi: {
          ...defaults.cloud.gdriveApi,
          ...(saved.cloud?.gdriveApi ?? {}),
        },
        gdriveFolder: {
          ...defaults.cloud.gdriveFolder,
          ...(saved.cloud?.gdriveFolder ?? {}),
        },
        rclone: {
          ...defaults.cloud.rclone,
          ...(saved.cloud?.rclone ?? {}),
        },
      },
    };
  }

  private loadSecrets(): SecretStoreData {
    try {
      if (!fs.existsSync(this.secretsPath)) return {};
      const raw = fs.readFileSync(this.secretsPath, 'utf8');
      return decryptSecretPayload(raw);
    } catch (err) {
      console.error('[store] Failed to decrypt secrets store:', err);
      return {};
    }
  }

  private saveSecrets(): void {
    const encrypted = encryptSecretPayload(this.secrets);
    const tmpPath = `${this.secretsPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, encrypted, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.secretsPath);
  }

  getSettings(): AppSettings {
    return {
      ...this.settings,
      remoteSharing: {
        ...this.settings.remoteSharing,
        cloudflareTunnel: {
          ...this.settings.remoteSharing.cloudflareTunnel,
          namedTunnelTokenSet: Boolean(this.secrets.cloudflareTunnelToken),
        },
      },
      cloud: {
        ...this.settings.cloud,
        gdriveApi: {
          ...this.settings.cloud.gdriveApi,
          hasClientSecret: Boolean(this.secrets.gdriveClientSecret),
          connected: Boolean(this.secrets.gdriveRefreshToken),
        },
      },
    };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...patch,
      appearance: patch.appearance
        ? {
            ...this.settings.appearance,
            ...patch.appearance,
            animations: {
              ...this.settings.appearance.animations,
              ...(patch.appearance.animations ?? {}),
            },
            toasts: {
              ...this.settings.appearance.toasts,
              ...(patch.appearance.toasts ?? {}),
            },
          }
        : this.settings.appearance,
      remoteSharing: patch.remoteSharing
        ? {
            ...this.settings.remoteSharing,
            ...patch.remoteSharing,
            cloudflareTunnel: {
              ...this.settings.remoteSharing.cloudflareTunnel,
              ...(patch.remoteSharing.cloudflareTunnel ?? {}),
            },
          }
        : this.settings.remoteSharing,
      cloud: patch.cloud
        ? {
            ...this.settings.cloud,
            ...patch.cloud,
            gdriveApi: {
              ...this.settings.cloud.gdriveApi,
              ...(patch.cloud.gdriveApi ?? {}),
            },
            gdriveFolder: {
              ...this.settings.cloud.gdriveFolder,
              ...(patch.cloud.gdriveFolder ?? {}),
            },
            rclone: {
              ...this.settings.cloud.rclone,
              ...(patch.cloud.rclone ?? {}),
            },
          }
        : this.settings.cloud,
    };
    writeJsonAtomic(this.settingsPath, this.settings);
    return this.getSettings();
  }

  getSecrets(): SecretStoreData {
    return { ...this.secrets };
  }

  updateSecrets(patch: Partial<SecretStoreData>): void {
    this.secrets = { ...this.secrets, ...patch };
    this.saveSecrets();
  }

  getServers(): ServerProfile[] {
    return this.servers;
  }

  getServer(id: string): ServerProfile | undefined {
    return this.servers.find((s) => s.id === id);
  }

  upsertServer(profile: ServerProfile): ServerProfile {
    const idx = this.servers.findIndex((s) => s.id === profile.id);
    if (idx >= 0) {
      this.servers[idx] = profile;
    } else {
      this.servers.push(profile);
    }
    writeJsonAtomic(this.serversPath, this.servers);
    return profile;
  }

  reorderServers(orderedIds: string[]): ServerProfile[] {
    const byId = new Map(this.servers.map((s) => [s.id, s]));
    const next: ServerProfile[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const srv = byId.get(id);
      if (srv && !seen.has(id)) {
        next.push(srv);
        seen.add(id);
      }
    }
    // Preserve any servers not explicitly mentioned so data is never lost
    for (const srv of this.servers) {
      if (!seen.has(srv.id)) next.push(srv);
    }
    this.servers = next;
    writeJsonAtomic(this.serversPath, this.servers);
    return this.servers;
  }

  removeServer(id: string): boolean {
    const before = this.servers.length;
    this.servers = this.servers.filter((s) => s.id !== id);
    if (this.servers.length === before) return false;
    writeJsonAtomic(this.serversPath, this.servers);
    // Clean up schedules attached to the removed server profile (never touches server files!)
    this.schedules = this.schedules.filter((t) => t.serverId !== id);
    writeJsonAtomic(this.schedulesPath, this.schedules);
    return true;
  }

  getSchedules(serverId?: string): ScheduleTask[] {
    if (serverId) return this.schedules.filter((s) => s.serverId === serverId);
    return this.schedules;
  }

  getSchedule(id: string): ScheduleTask | undefined {
    return this.schedules.find((s) => s.id === id);
  }

  upsertSchedule(task: ScheduleTask): ScheduleTask {
    const idx = this.schedules.findIndex((s) => s.id === task.id);
    if (idx >= 0) {
      this.schedules[idx] = task;
    } else {
      this.schedules.push(task);
    }
    writeJsonAtomic(this.schedulesPath, this.schedules);
    return task;
  }

  removeSchedule(id: string): boolean {
    const before = this.schedules.length;
    this.schedules = this.schedules.filter((s) => s.id !== id);
    if (this.schedules.length === before) return false;
    writeJsonAtomic(this.schedulesPath, this.schedules);
    return true;
  }

  getBackups(serverId?: string): BackupRecord[] {
    const list = serverId
      ? this.backups.filter((b) => b.serverId === serverId)
      : this.backups;
    return [...list].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  }

  getBackup(id: string): BackupRecord | undefined {
    return this.backups.find((b) => b.id === id);
  }

  upsertBackup(record: BackupRecord): BackupRecord {
    const idx = this.backups.findIndex((b) => b.id === record.id);
    if (idx >= 0) {
      this.backups[idx] = record;
    } else {
      this.backups.push(record);
    }
    writeJsonAtomic(this.backupsPath, this.backups);
    return record;
  }

  removeBackupRecord(id: string): boolean {
    const before = this.backups.length;
    this.backups = this.backups.filter((b) => b.id !== id);
    if (this.backups.length === before) return false;
    writeJsonAtomic(this.backupsPath, this.backups);
    return true;
  }
}
