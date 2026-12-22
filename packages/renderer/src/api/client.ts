import type {
  AppSettings,
  AuditLogEntry,
  BackupProfile,
  BackupRecord,
  BootServiceStatus,
  ConfigFileEntry,
  ConsoleLine,
  DetectedServerInfo,
  FileEntry,
  GoogleDriveQuota,
  JavaInstallation,
  ModOrPluginItem,
  ModsPluginsSummary,
  OnlinePlayer,
  PeerServerGrant,
  PlayerListsData,
  RemoteHostConnection,
  RemotePeerAccount,
  RemoteShareInvite,
  RemoteSharingStatus,
  ScheduleTask,
  ServerProfile,
  ServerRuntimeState,
  ServerUiConfig,
} from '@msm/shared';

interface ConnectionConfig {
  baseUrl: string;
  wsUrl: string;
  token: string;
}

let conn: ConnectionConfig = {
  baseUrl: 'http://127.0.0.1:47821',
  wsUrl: 'ws://127.0.0.1:47821/ws',
  token: '',
};

export async function initApiConnection(): Promise<ConnectionConfig> {
  if (window.msmDesktop) {
    conn = await window.msmDesktop.getDaemonConnection();
  } else {
    const stored = localStorage.getItem('msm_daemon_token') || '';
    conn = {
      baseUrl: 'http://127.0.0.1:47821',
      wsUrl: 'ws://127.0.0.1:47821/ws',
      token: stored,
    };
  }
  return conn;
}

export function getConnection(): ConnectionConfig {
  return conn;
}

export function getAssetUrl(fileName?: string): string | undefined {
  if (!fileName) return undefined;
  return `${conn.baseUrl}/api/assets/${encodeURIComponent(fileName)}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    ...(conn.token ? { 'x-msm-token': conn.token } : {}),
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body && !(init.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${conn.baseUrl}${path}`, { ...init, headers });
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    const errMsg = (data as { error?: string })?.error || `HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data as T;
}

export interface SystemInfoResponse {
  javaInstallations: JavaInstallation[];
  detectedNotepadPlusPlus: string | null;
  detectedGdriveFolders: string[];
  bootService: BootServiceStatus;
  dataDir: string;
  daemonMode: 'service' | 'standalone';
  pid: number;
  startedAt: string;
}

export const api = {
  getSystemInfo: () => request<SystemInfoResponse>('/api/system/info'),
  getSettings: () => request<AppSettings>('/api/settings'),
  updateSettings: (
    patch: Partial<AppSettings> & { gdriveClientSecret?: string; cloudflareTunnelToken?: string },
  ) => request<AppSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),

  // Host Remote Sharing & Security
  getRemoteStatus: () => request<RemoteSharingStatus>('/api/remote/status'),
  rotateRemoteCert: () =>
    request<{ fingerprintSha256: string; expiresAt: string }>('/api/remote/rotate-cert', {
      method: 'POST',
    }),
  listShareInvites: () => request<{ invites: RemoteShareInvite[] }>('/api/remote/invites'),
  createShareInvite: (payload: {
    label: string;
    grants: PeerServerGrant[];
    expiresInHours: number;
  }) =>
    request<{ invite: RemoteShareInvite; inviteCode: string }>('/api/remote/invites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  revokeShareInvite: (inviteId: string) =>
    request<{ ok: boolean }>(`/api/remote/invites/${inviteId}/revoke`, { method: 'POST' }),
  deleteShareInvite: (inviteId: string) =>
    request<{ ok: boolean }>(`/api/remote/invites/${inviteId}`, { method: 'DELETE' }),
  listSharePeers: () => request<{ peers: RemotePeerAccount[] }>('/api/remote/peers'),
  updateSharePeer: (peerId: string, payload: { grants: PeerServerGrant[]; label?: string }) =>
    request<RemotePeerAccount>(`/api/remote/peers/${peerId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  revokeSharePeer: (peerId: string) =>
    request<{ ok: boolean }>(`/api/remote/peers/${peerId}/revoke`, { method: 'POST' }),
  deleteSharePeer: (peerId: string) =>
    request<{ ok: boolean }>(`/api/remote/peers/${peerId}`, { method: 'DELETE' }),
  getAuditLog: (limit = 150) =>
    request<{ entries: AuditLogEntry[] }>(`/api/remote/audit?limit=${limit}`),
  clearAuditLog: () => request<{ ok: boolean }>('/api/remote/audit', { method: 'DELETE' }),
  unbanRemoteIp: (ip: string) =>
    request<{ ok: boolean }>('/api/remote/unban-ip', {
      method: 'POST',
      body: JSON.stringify({ ip }),
    }),

  // Client Connected Remote Hosts
  listRemoteConnections: () =>
    request<{ connections: RemoteHostConnection[] }>('/api/remote-connections'),
  redeemRemoteInvite: (inviteCode: string, deviceLabel?: string) =>
    request<RemoteHostConnection>('/api/remote-connections/redeem', {
      method: 'POST',
      body: JSON.stringify({ inviteCode, deviceLabel }),
    }),
  reconnectRemoteHost: (connId: string) =>
    request<{ ok: boolean; connections: RemoteHostConnection[] }>(
      `/api/remote-connections/${connId}/reconnect`,
      { method: 'POST' },
    ),
  removeRemoteConnection: (connId: string) =>
    request<{ ok: boolean }>(`/api/remote-connections/${connId}`, { method: 'DELETE' }),

  installBootService: () =>
    request<{ ok: boolean; status: BootServiceStatus }>('/api/system/boot-service/install', { method: 'POST' }),
  uninstallBootService: () =>
    request<{ ok: boolean; status: BootServiceStatus }>('/api/system/boot-service/uninstall', { method: 'POST' }),

  // Servers
  listServers: () =>
    request<{ profiles: ServerProfile[]; states: ServerRuntimeState[] }>('/api/servers'),
  detectServer: (folderPath: string) =>
    request<DetectedServerInfo>('/api/servers/detect', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    }),
  scanServers: (parentDir = 'C:\\') =>
    request<{ servers: DetectedServerInfo[] }>('/api/servers/scan', {
      method: 'POST',
      body: JSON.stringify({ parentDir }),
    }),
  createServer: (payload: Partial<ServerProfile>) =>
    request<{ profile: ServerProfile; state: ServerRuntimeState }>('/api/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateServer: (id: string, patch: Partial<ServerProfile>) =>
    request<{ profile: ServerProfile; state: ServerRuntimeState }>(`/api/servers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  reorderServers: (serverIds: string[]) =>
    request<{ profiles: ServerProfile[] }>('/api/servers/reorder', {
      method: 'PUT',
      body: JSON.stringify({ serverIds }),
    }),
  deleteServer: (id: string) =>
    request<{ ok: boolean }>(`/api/servers/${id}`, { method: 'DELETE' }),
  updateServerUi: (id: string, ui: Partial<ServerUiConfig>) =>
    request<ServerUiConfig>(`/api/servers/${id}/ui`, {
      method: 'PUT',
      body: JSON.stringify(ui),
    }),
  uploadUiAsset: (id: string, kind: 'icon' | 'banner', file: File) => {
    const fd = new FormData();
    fd.append('kind', kind);
    fd.append('file', file);
    return request<{ assetName: string; ui: ServerUiConfig }>(`/api/servers/${id}/ui/upload-asset`, {
      method: 'POST',
      body: fd,
    });
  },

  // Power & Console
  powerAction: (id: string, action: 'start' | 'stop' | 'restart' | 'kill') =>
    request<{ ok: boolean; state: ServerRuntimeState }>(`/api/servers/${id}/power`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  getConsole: (id: string, limit = 800) =>
    request<{ lines: ConsoleLine[] }>(`/api/servers/${id}/console?limit=${limit}`),
  clearConsole: (id: string) =>
    request<{ ok: boolean }>(`/api/servers/${id}/console`, { method: 'DELETE' }),
  sendCommand: (id: string, command: string) =>
    request<{ ok: boolean }>(`/api/servers/${id}/command`, {
      method: 'POST',
      body: JSON.stringify({ command }),
    }),

  // Configs
  getProperties: (id: string) =>
    request<{ entries: Record<string, string>; raw: string; fullPath: string }>(`/api/servers/${id}/properties`),
  saveProperties: (id: string, payload: { entries?: Record<string, string>; raw?: string }) =>
    request<{ entries: Record<string, string>; raw: string }>(`/api/servers/${id}/properties`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  listConfigFiles: (id: string) =>
    request<{ files: ConfigFileEntry[] }>(`/api/servers/${id}/configs`),
  readConfigFile: (id: string, relPath: string) =>
    request<{
      relativePath: string;
      fullPath: string;
      format: ConfigFileEntry['format'];
      raw: string;
      parsed: unknown | null;
      parseError?: string;
    }>(`/api/servers/${id}/config-file?path=${encodeURIComponent(relPath)}`),
  saveConfigFile: (id: string, payload: { path: string; raw?: string; parsed?: unknown }) =>
    request<{ raw: string; parsed: unknown | null }>(`/api/servers/${id}/config-file`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // Players
  getPlayers: (id: string) =>
    request<PlayerListsData & { online: OnlinePlayer[]; maxPlayers: number }>(`/api/servers/${id}/players`),
  playerAction: (
    id: string,
    payload: { action: string; target: string; reason?: string; value?: string },
  ) =>
    request<PlayerListsData & { ok: boolean; online: OnlinePlayer[] }>(`/api/servers/${id}/players/action`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Mods & Plugins
  listMods: (id: string, kind?: 'mods' | 'plugins') =>
    request<{
      folder: string;
      fullFolderPath: string;
      items: ModOrPluginItem[];
      summary?: ModsPluginsSummary;
    }>(`/api/servers/${id}/mods${kind ? `?kind=${kind}` : ''}`),
  toggleMod: (id: string, fileName: string, kind?: 'mods' | 'plugins') =>
    request<{ fileName: string; enabled: boolean }>(`/api/servers/${id}/mods/toggle`, {
      method: 'POST',
      body: JSON.stringify({ fileName, kind }),
    }),
  uploadMod: (id: string, file: File, kind?: 'mods' | 'plugins') => {
    const fd = new FormData();
    fd.append('file', file);
    if (kind) fd.append('kind', kind);
    return request<{ ok: boolean; fileName: string }>(`/api/servers/${id}/mods/upload`, {
      method: 'POST',
      body: fd,
    });
  },
  deleteMod: (id: string, fileName: string, kind?: 'mods' | 'plugins') =>
    request<{ ok: boolean }>(
      `/api/servers/${id}/mods/${encodeURIComponent(fileName)}${kind ? `?kind=${kind}` : ''}`,
      { method: 'DELETE' },
    ),

  // Files
  listFiles: (id: string, relPath = '') =>
    request<{ currentPath: string; rootPath: string; entries: FileEntry[] }>(
      `/api/servers/${id}/files?path=${encodeURIComponent(relPath)}`,
    ),
  readFileContent: (id: string, relPath: string) =>
    request<{ content: string; sizeBytes: number; fullPath: string }>(
      `/api/servers/${id}/files/content?path=${encodeURIComponent(relPath)}`,
    ),
  saveFileContent: (id: string, relPath: string, content: string) =>
    request<{ fullPath: string; sizeBytes: number }>(`/api/servers/${id}/files/content`, {
      method: 'PUT',
      body: JSON.stringify({ path: relPath, content }),
    }),
  createFolder: (id: string, relPath: string) =>
    request<{ ok: boolean }>(`/api/servers/${id}/files/mkdir`, {
      method: 'POST',
      body: JSON.stringify({ path: relPath }),
    }),
  renameFile: (id: string, oldPath: string, newPath: string) =>
    request<{ ok: boolean }>(`/api/servers/${id}/files/rename`, {
      method: 'POST',
      body: JSON.stringify({ oldPath, newPath }),
    }),
  deleteFile: (id: string, relPath: string) =>
    request<{ ok: boolean }>(`/api/servers/${id}/files?path=${encodeURIComponent(relPath)}`, {
      method: 'DELETE',
    }),

  // Backups & Google Drive
  listBackups: (id: string) =>
    request<{ backupDir: string; backups: Array<BackupRecord & { existsOnDisk?: boolean }> }>(
      `/api/servers/${id}/backups`,
    ),
  createBackup: (
    id: string,
    payload: { profile?: BackupProfile; note?: string; uploadToCloud?: boolean },
  ) =>
    request<BackupRecord>(`/api/servers/${id}/backups`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  scanBackups: (id: string) =>
    request<{ imported: number; total: number }>(`/api/servers/${id}/backups/scan`, {
      method: 'POST',
    }),
  verifyBackup: (id: string, backupId: string) =>
    request<{ valid: boolean; sha256Matches: boolean; entryCount: number; error?: string }>(
      `/api/servers/${id}/backups/${backupId}/verify`,
      { method: 'POST' },
    ),
  uploadBackupToCloud: (id: string, backupId: string) =>
    request<BackupRecord>(`/api/servers/${id}/backups/${backupId}/upload`, { method: 'POST' }),
  downloadBackupFromCloud: (id: string, backupId: string) =>
    request<BackupRecord>(`/api/servers/${id}/backups/${backupId}/download`, { method: 'POST' }),
  restoreBackup: (id: string, backupId: string, confirmationText: string) =>
    request<{ ok: boolean; safetyBackupId: string; restoredFiles: number }>(
      `/api/servers/${id}/backups/${backupId}/restore`,
      { method: 'POST', body: JSON.stringify({ confirmationText }) },
    ),
  deleteBackup: (id: string, backupId: string) =>
    request<{ ok: boolean; keptCloudRecord?: boolean }>(`/api/servers/${id}/backups/${backupId}`, {
      method: 'DELETE',
    }),

  beginGdriveAuth: () =>
    request<{ authUrl: string; redirectUri: string }>('/api/cloud/gdrive/auth-url', { method: 'POST' }),
  disconnectGdrive: () =>
    request<{ ok: boolean; settings: AppSettings }>('/api/cloud/gdrive/disconnect', { method: 'POST' }),
  getGdriveQuota: () => request<GoogleDriveQuota>('/api/cloud/gdrive/quota'),

  // Schedules
  listSchedules: (id: string) => request<{ tasks: ScheduleTask[] }>(`/api/servers/${id}/schedules`),
  createSchedule: (id: string, task: Partial<ScheduleTask>) =>
    request<ScheduleTask>(`/api/servers/${id}/schedules`, {
      method: 'POST',
      body: JSON.stringify(task),
    }),
  updateSchedule: (id: string, taskId: string, patch: Partial<ScheduleTask>) =>
    request<ScheduleTask>(`/api/servers/${id}/schedules/${taskId}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deleteSchedule: (id: string, taskId: string) =>
    request<{ ok: boolean }>(`/api/servers/${id}/schedules/${taskId}`, { method: 'DELETE' }),
  runScheduleNow: (id: string, taskId: string) =>
    request<{ ok: boolean }>(`/api/servers/${id}/schedules/${taskId}/run`, { method: 'POST' }),
  validateCron: (cron: string) =>
    request<{ valid: boolean; nextRunAt?: string; error?: string }>('/api/schedules/validate-cron', {
      method: 'POST',
      body: JSON.stringify({ cron }),
    }),
};
