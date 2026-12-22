export type ServerLoader =
  | 'fabric'
  | 'forge'
  | 'neoforge'
  | 'paper'
  | 'purpur'
  | 'spigot'
  | 'vanilla'
  | 'unknown';

export type ServerStatus =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'crashed';

export type LaunchMode = 'java-direct' | 'script';

export type BackupProfile = 'worlds-configs' | 'full';

export type CloudProviderType = 'none' | 'gdrive-api' | 'gdrive-folder' | 'rclone';

export type DashboardWidgetId =
  | 'metrics'
  | 'console'
  | 'quick-commands'
  | 'pinned-config'
  | 'players'
  | 'schedules'
  | 'backups'
  | 'server-info';

export type ServerTabId =
  | 'dashboard'
  | 'console'
  | 'config'
  | 'players'
  | 'mods'
  | 'files'
  | 'backups'
  | 'schedules'
  | 'sharing'
  | 'customize';

export type Permission =
  | 'server.view'
  | 'server.power'
  | 'server.console'
  | 'server.config'
  | 'server.players'
  | 'server.mods'
  | 'server.files'
  | 'server.backups'
  | 'server.schedules'
  | 'server.customize'
  | 'admin.settings';

export type ShareRolePreset = 'viewer' | 'operator' | 'admin' | 'custom';

export type RemoteAccessMode = 'direct' | 'cloudflare-tunnel';

export interface PeerServerGrant {
  serverId: string;
  role: ShareRolePreset;
  permissions: Permission[];
}

export interface RemoteShareInvite {
  id: string;
  label: string;
  hostDisplayName: string;
  grants: PeerServerGrant[];
  createdAt: string;
  expiresAt: string;
  redeemedAt?: string;
  redeemedByPeerId?: string;
  revoked?: boolean;
}

export interface RemotePeerAccount {
  id: string;
  label: string;
  grants: PeerServerGrant[];
  createdAt: string;
  lastSeenAt?: string;
  lastIp?: string;
  revoked: boolean;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  ip: string;
  actorType: 'local' | 'peer' | 'anonymous';
  actorId?: string;
  actorLabel?: string;
  action: string;
  serverId?: string;
  detail?: string;
  outcome: 'ok' | 'denied' | 'error';
}

export interface BannedIpRecord {
  ip: string;
  reason: string;
  bannedAt: string;
  expiresAt: string;
  failures: number;
}

export interface RemoteSharingConfig {
  enabled: boolean;
  mode: RemoteAccessMode;
  port: number;
  publicHost: string;
  hostLabel: string;
  maxFailedAuthAttempts: number;
  lockoutMinutes: number;
  rateLimitPerMinute: number;
  ipAllowlist: string[];
  cloudflareTunnel: {
    binaryPath: string;
    namedTunnelTokenSet: boolean;
    customHostname: string;
  };
}

export interface RemoteSharingStatus {
  listening: boolean;
  port: number;
  mode: RemoteAccessMode;
  certFingerprintSha256: string;
  certExpiresAt: string;
  tunnelActive: boolean;
  tunnelUrl?: string;
  tunnelError?: string;
  cloudflaredDetected: boolean;
  activePeerSockets: number;
  bannedIps: BannedIpRecord[];
}

export interface RemoteHostConnection {
  id: string;
  hostLabel: string;
  mode: RemoteAccessMode;
  endpointUrl: string;
  certFingerprintSha256?: string;
  peerLabel: string;
  connectedAt: string;
  status: 'connected' | 'connecting' | 'disconnected' | 'revoked' | 'error';
  lastError?: string;
  serverCount: number;
}

export interface RemoteServerMeta {
  isRemote: true;
  connectionId: string;
  remoteServerId: string;
  hostLabel: string;
  permissions: Permission[];
  role: ShareRolePreset;
}

export interface ServerLaunchConfig {
  mode: LaunchMode;
  javaPath: string;
  minRamMb?: number;
  maxRamMb?: number;
  jvmArgs: string[];
  serverJar?: string;
  useJvmArgsFile?: boolean;
  forgeArgsFile?: string;
  scriptPath?: string;
  extraProgramArgs: string[];
  gracefulStopTimeoutSec: number;
}

export interface DashboardWidgetLayout {
  id: DashboardWidgetId;
  enabled: boolean;
  span: 1 | 2;
  order: number;
}

export interface QuickCommand {
  id: string;
  label: string;
  command: string;
  color?: string;
  confirm?: boolean;
}

export type BannerHeightPreset = 'compact' | 'medium' | 'tall';

export type ServerIconShape = 'rounded' | 'circle' | 'square';
export type ServerIconFit = 'cover' | 'contain';
export type ServerIconBackdrop = 'dark' | 'transparent' | 'accent';

export interface ServerUiConfig {
  accentColor: string;
  iconType: 'preset' | 'image';
  iconPreset: string;
  iconImage?: string;
  iconShape?: ServerIconShape;
  iconFit?: ServerIconFit;
  iconZoom?: number;
  iconPositionX?: number;
  iconPositionY?: number;
  iconBackdrop?: ServerIconBackdrop;
  bannerType: 'gradient' | 'image';
  bannerGradient: string;
  bannerImage?: string;
  bannerOpacity: number;
  bannerHeight?: BannerHeightPreset;
  bannerPositionY?: number;
  ambientBackground?: boolean;
  ambientBlurPx?: number;
  ambientIntensity?: number;
  surfaceOpacity?: number;
  group?: string;
  visibleTabs: ServerTabId[];
  widgets: DashboardWidgetLayout[];
  pinnedProperties: string[];
  quickCommands: QuickCommand[];
}

export interface ServerBackupSettings {
  customDir?: string;
  /** Stable subfolder slug locked on first use so renaming server display name never splits backup folders. */
  folderSlug?: string;
  defaultProfile: BackupProfile;
  retentionCount: number;
  excludePatterns: string[];
  autoUploadToCloud: boolean;
}

export interface ServerProfile {
  id: string;
  name: string;
  description?: string;
  path: string;
  loader: ServerLoader;
  mcVersion?: string;
  displayAddress?: string;
  autoStartOnBoot: boolean;
  autoRestartOnCrash: boolean;
  launch: ServerLaunchConfig;
  backupSettings: ServerBackupSettings;
  ui: ServerUiConfig;
  createdAt: string;
  remote?: RemoteServerMeta;
}

export interface OnlinePlayer {
  name: string;
  uuid?: string;
  joinedAt: string;
}

export interface PortConflict {
  port: number;
  kind: 'server-port' | 'rcon-port' | 'query-port';
  conflictWith: string;
  liveProcess?: boolean;
}

export interface MetricSample {
  timestamp: number;
  cpuPercent: number;
  memoryMb: number;
  playerCount: number;
}

export interface ServerRuntimeState {
  serverId: string;
  status: ServerStatus;
  pid?: number;
  startedAt?: string;
  uptimeSec: number;
  cpuPercent: number;
  memoryMb: number;
  maxMemoryMb?: number;
  onlinePlayers: OnlinePlayer[];
  maxPlayers: number;
  motd?: string;
  port: number;
  rconPort?: number;
  rconEnabled?: boolean;
  queryPort?: number;
  queryEnabled?: boolean;
  portConflicts: PortConflict[];
  exitCode?: number | null;
  metricsHistory: MetricSample[];
}

export interface ConsoleLine {
  id: number;
  timestamp: string;
  stream: 'stdout' | 'stderr' | 'system' | 'input';
  text: string;
}

export interface DetectedServerInfo {
  suggestedName: string;
  path: string;
  loader: ServerLoader;
  mcVersion?: string;
  port: number;
  motd?: string;
  maxPlayers: number;
  launch: ServerLaunchConfig;
  detectedScripts: string[];
  detectedJars: string[];
  hasModsDir: boolean;
  hasPluginsDir: boolean;
  hasServerConfigDir: boolean;
  warnings: string[];
}

export interface JavaInstallation {
  path: string;
  version: string;
  vendor?: string;
  majorVersion?: number;
}

export interface ModOrPluginItem {
  fileName: string;
  filePath: string;
  enabled: boolean;
  sizeBytes: number;
  modifiedAt: string;
  kind: 'mod' | 'plugin';
  loaderDetected?: ServerLoader;
  id?: string;
  name: string;
  version?: string;
  description?: string;
  authors?: string[];
}

export interface ModsPluginsSummary {
  primaryKind: 'mods' | 'plugins' | 'none';
  secondaryKind: 'mods' | 'plugins' | null;
  modsDirExists: boolean;
  pluginsDirExists: boolean;
  modsCount: number;
  pluginsCount: number;
  hasInactiveOppositeFolder: boolean;
}

export interface FileEntry {
  name: string;
  relativePath: string;
  fullPath: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAt: string;
  extension: string;
  isTextLike: boolean;
}

export interface ConfigFileEntry {
  relativePath: string;
  fullPath: string;
  group: 'root' | 'config' | 'serverconfig' | 'defaultconfigs' | 'plugins';
  format: 'properties' | 'yaml' | 'toml' | 'json' | 'text';
  sizeBytes: number;
  modifiedAt: string;
}

export interface PlayerListsData {
  whitelist: Array<{ uuid: string; name: string }>;
  ops: Array<{ uuid: string; name: string; level: number; bypassesPlayerLimit?: boolean }>;
  bannedPlayers: Array<{
    uuid: string;
    name: string;
    created?: string;
    source?: string;
    expires?: string;
    reason?: string;
  }>;
  bannedIps: Array<{
    ip: string;
    created?: string;
    source?: string;
    expires?: string;
    reason?: string;
  }>;
  usercache: Array<{ uuid: string; name: string; expiresOn?: string }>;
}

export interface BackupCloudSyncInfo {
  status: 'none' | 'uploading' | 'synced' | 'failed';
  provider?: CloudProviderType;
  remoteId?: string;
  remotePath?: string;
  uploadedAt?: string;
  md5Verified?: boolean;
  error?: string;
}

export interface BackupRecord {
  id: string;
  serverId: string;
  serverName: string;
  /** Stable folder slug used for local subfolder & cloud subfolder consistency across renames. */
  folderSlug?: string;
  profile: BackupProfile;
  fileName: string;
  localPath: string;
  sizeBytes: number;
  fileCount: number;
  sha256: string;
  md5: string;
  verified: boolean;
  createdAt: string;
  note?: string;
  trigger: 'manual' | 'scheduled' | 'pre-restore';
  cloudSync: BackupCloudSyncInfo;
  /** Non-critical transient files (e.g. locked log files) skipped during archiving. */
  skippedFiles?: string[];
  /** Non-fatal warnings recorded during backup capture (e.g. flush timeout fallback). */
  warnings?: string[];
}

export interface BackupProgressEvent {
  jobId: string;
  serverId: string;
  phase:
    | 'preparing'
    | 'flushing-world'
    | 'archiving'
    | 'verifying'
    | 'uploading'
    | 'downloading'
    | 'restoring'
    | 'done'
    | 'error';
  percent: number;
  bytesProcessed: number;
  totalBytes?: number;
  message: string;
  backupId?: string;
  error?: string;
}

export type ScheduleTriggerType = 'cron' | 'on-server-stop';

export interface OnStopBackupConditions {
  /** Skip backup when the stop is part of a restart (default: true). */
  skipOnRestart?: boolean;
  /** Skip backup if the server crashed unexpectedly (default: false). */
  skipOnCrash?: boolean;
  /** Only backup if the server ran for at least this many minutes. */
  minUptimeMinutes?: number;
  /** Only backup if the server ran for less than this many minutes. */
  maxUptimeMinutes?: number;
  /** Skip backup if no players connected during the session. */
  onlyIfPlayersJoined?: boolean;
  /** Minimum cooldown minutes between consecutive successful backups for this task. */
  cooldownMinutes?: number;
}

export interface ScheduleTask {
  id: string;
  serverId: string;
  name: string;
  enabled: boolean;
  trigger?: ScheduleTriggerType;
  cron: string;
  action: 'restart' | 'start' | 'stop' | 'command' | 'backup';
  payload: {
    command?: string;
    warningMinutes?: number[];
    backupProfile?: BackupProfile;
    uploadToCloud?: boolean;
    onlyIfRunning?: boolean;
    onStop?: OnStopBackupConditions;
  };
  lastRunAt?: string;
  lastStatus?: 'ok' | 'error' | 'skipped';
  lastError?: string;
  nextRunAt?: string;
}

export interface GoogleDriveQuota {
  limitBytes: number;
  usageBytes: number;
  usageInDriveBytes: number;
  accountEmail?: string;
  displayName?: string;
}

export interface CloudConfig {
  provider: CloudProviderType;
  autoUploadAfterBackup: boolean;
  remoteRetentionCount: number;
  gdriveApi: {
    clientId: string;
    hasClientSecret: boolean;
    connected: boolean;
    accountEmail?: string;
    folderName: string;
    rootFolderId?: string;
  };
  gdriveFolder: {
    mirrorPath: string;
  };
  rclone: {
    binaryPath: string;
    remotePath: string;
  };
}

export interface BootServiceStatus {
  installed: boolean;
  running: boolean;
  taskName: string;
  runsBeforeLogin: boolean;
  lastRunTime?: string;
  nextRunTime?: string;
  state?: string;
}

export type AppThemePresetId =
  | 'obsidian'
  | 'carbon'
  | 'midnight'
  | 'emerald-night'
  | 'crimson-dusk'
  | 'nord';

export type CornerRadiusPreset = 'sharp' | 'rounded' | 'soft';
export type UiDensityPreset = 'compact' | 'comfortable' | 'spacious';
export type AnimationIntensity = 'full' | 'subtle' | 'reduced';
export type ToastPosition = 'bottom-right' | 'top-right' | 'bottom-left';

export interface AppCustomizationConfig {
  themePreset: AppThemePresetId;
  globalAccent: string;
  cornerRadius: CornerRadiusPreset;
  density: UiDensityPreset;
  fontScale: number;
  consoleFontSize: number;
  glassBlurPx: number;
  sidebarMode: 'compact' | 'expanded';
  hubColumns: 'auto' | '2' | '3';
  startupView: 'hub' | 'last-server';
  lastServerId?: string;
  dragReorderEnabled: boolean;
  animations: {
    intensity: AnimationIntensity;
    speed: number;
    checkmarkDraw: boolean;
    dragLift: boolean;
    cardHoverLift: boolean;
  };
  toasts: {
    position: ToastPosition;
    durationMs: number;
    showProgressBar: boolean;
    animatedOpenClose: boolean;
  };
}

export interface AppSettings {
  daemonPort: number;
  bindHost: string;
  backupRootDir: string;
  notepadPlusPlusPath: string;
  defaultDisplayHost: string;
  minimizeToTray: boolean;
  launchOnWindowsLogin: boolean;
  /** When unset, automatically follows pre-releases while running 0.x.y and stable-only on 1.0.0+. */
  includePrereleases?: boolean;
  cloud: CloudConfig;
  appearance: AppCustomizationConfig;
  remoteSharing: RemoteSharingConfig;
  authMode: 'local-owner';
}

export interface AuthContext {
  userId: string;
  displayName: string;
  role: 'owner' | 'peer';
  isRemote: boolean;
  permissions: Permission[];
  serverGrants?: PeerServerGrant[];
  remoteIp?: string;
}

export type WsEvent =
  | { type: 'hello'; daemonVersion: string; pid: number; startedAt: string; mode: 'service' | 'standalone' }
  | { type: 'server:state'; state: ServerRuntimeState }
  | { type: 'server:console'; serverId: string; line: ConsoleLine }
  | { type: 'backup:progress'; progress: BackupProgressEvent }
  | { type: 'schedule:updated'; serverId: string }
  | { type: 'servers:changed' }
  | { type: 'toast'; level: 'info' | 'success' | 'warning' | 'error'; title: string; message?: string };
