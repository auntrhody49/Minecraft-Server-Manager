import type {
  AppCustomizationConfig,
  AppSettings,
  AppThemePresetId,
  DashboardWidgetLayout,
  Permission,
  QuickCommand,
  RemoteSharingConfig,
  ServerBackupSettings,
  ServerLoader,
  ServerTabId,
  ServerUiConfig,
  ShareRolePreset,
} from './types.js';

export const DEFAULT_DAEMON_PORT = 47821;
export const DEFAULT_REMOTE_PORT = 47822;

export const SHARE_ROLE_PERMISSIONS: Record<Exclude<ShareRolePreset, 'custom'>, Permission[]> = {
  viewer: ['server.view'],
  operator: ['server.view', 'server.power', 'server.console', 'server.players'],
  admin: [
    'server.view',
    'server.power',
    'server.console',
    'server.config',
    'server.players',
    'server.mods',
    'server.files',
    'server.backups',
    'server.schedules',
    'server.customize',
  ],
};

export const ALL_SHAREABLE_PERMISSIONS: Array<{
  id: Permission;
  label: string;
  description: string;
}> = [
  { id: 'server.view', label: 'View Status & Metrics', description: 'See online state, CPU/RAM graphs, and server info.' },
  { id: 'server.power', label: 'Start / Stop / Restart', description: 'Control server power state and force-kill.' },
  { id: 'server.console', label: 'Live Console & Commands', description: 'View live logs and execute server console commands.' },
  { id: 'server.players', label: 'Player Management', description: 'Manage online players, whitelist, operators, and bans.' },
  { id: 'server.config', label: 'Edit Configs & Launch', description: 'Modify server.properties, YAML/TOML/JSON configs, and RAM/JVM.' },
  { id: 'server.mods', label: 'Mods & Plugins', description: 'Inspect, toggle, upload, or delete JAR files.' },
  { id: 'server.files', label: 'File Browser', description: 'Browse, edit, rename, and delete files inside the server folder.' },
  { id: 'server.backups', label: 'Backups & Restore', description: 'Create, verify, and restore server backups.' },
  { id: 'server.schedules', label: 'Schedules', description: 'Create, edit, run, and delete recurring tasks.' },
  { id: 'server.customize', label: 'Customize Server UI', description: 'Edit server accent color, banner, widgets, and quick commands.' },
];

export function createDefaultRemoteSharing(): RemoteSharingConfig {
  return {
    enabled: false,
    mode: 'direct',
    port: DEFAULT_REMOTE_PORT,
    publicHost: '',
    hostLabel: 'My PC',
    maxFailedAuthAttempts: 5,
    lockoutMinutes: 30,
    rateLimitPerMinute: 120,
    ipAllowlist: [],
    cloudflareTunnel: {
      binaryPath: 'cloudflared',
      namedTunnelTokenSet: false,
      customHostname: '',
    },
  };
}

export interface ThemePresetDefinition {
  id: AppThemePresetId;
  name: string;
  description: string;
  bg: string;
  surface: string;
  surfaceRgb: string;
  titlebar: string;
  sidebar: string;
  previewSwatches: [string, string, string];
}

export const THEME_PRESETS: ThemePresetDefinition[] = [
  {
    id: 'obsidian',
    name: 'Obsidian Night',
    description: 'Deep blue-obsidian host panel',
    bg: '#090d16',
    surface: '#0f1623',
    surfaceRgb: '15, 22, 35',
    titlebar: '#070a12',
    sidebar: '#0b101b',
    previewSwatches: ['#090d16', '#0f1623', '#10b981'],
  },
  {
    id: 'carbon',
    name: 'Carbon Pure',
    description: 'Neutral matte graphite & OLED blacks',
    bg: '#09090b',
    surface: '#131316',
    surfaceRgb: '19, 19, 22',
    titlebar: '#070709',
    sidebar: '#0d0d10',
    previewSwatches: ['#09090b', '#18181b', '#e4e4e7'],
  },
  {
    id: 'midnight',
    name: 'Midnight Cobalt',
    description: 'Rich indigo-slate control room',
    bg: '#0a0f1f',
    surface: '#111933',
    surfaceRgb: '17, 25, 51',
    titlebar: '#070b17',
    sidebar: '#0c1328',
    previewSwatches: ['#0a0f1f', '#172554', '#38bdf8'],
  },
  {
    id: 'emerald-night',
    name: 'Deep Forest',
    description: 'Subtle mossy emerald dark tones',
    bg: '#06100d',
    surface: '#0c1c17',
    surfaceRgb: '12, 28, 23',
    titlebar: '#050c0a',
    sidebar: '#091512',
    previewSwatches: ['#06100d', '#064e3b', '#34d399'],
  },
  {
    id: 'crimson-dusk',
    name: 'Crimson Dusk',
    description: 'Dark horror-inspired ember charcoal',
    bg: '#10090c',
    surface: '#1a1015',
    surfaceRgb: '26, 16, 21',
    titlebar: '#0b0608',
    sidebar: '#140b0f',
    previewSwatches: ['#10090c', '#450a0a', '#f43f5e'],
  },
  {
    id: 'nord',
    name: 'Nordic Slate',
    description: 'Cool arctic blue-grey contrast',
    bg: '#11161f',
    surface: '#1a2230',
    surfaceRgb: '26, 34, 48',
    titlebar: '#0d1219',
    sidebar: '#141b26',
    previewSwatches: ['#11161f', '#2e3440', '#88c0d0'],
  },
];

export function createDefaultAppearance(): AppCustomizationConfig {
  return {
    themePreset: 'obsidian',
    globalAccent: '#10b981',
    cornerRadius: 'rounded',
    density: 'comfortable',
    fontScale: 1,
    consoleFontSize: 12,
    glassBlurPx: 14,
    sidebarMode: 'compact',
    hubColumns: 'auto',
    startupView: 'hub',
    dragReorderEnabled: true,
    animations: {
      intensity: 'full',
      speed: 1,
      checkmarkDraw: true,
      dragLift: true,
      cardHoverLift: true,
    },
    toasts: {
      position: 'bottom-right',
      durationMs: 4500,
      showProgressBar: true,
      animatedOpenClose: true,
    },
  };
}

export const ACCENT_PRESETS: Array<{ name: string; hex: string }> = [
  { name: 'Emerald', hex: '#10b981' },
  { name: 'Crimson', hex: '#ef4444' },
  { name: 'Cobalt', hex: '#3b82f6' },
  { name: 'Amethyst', hex: '#a855f7' },
  { name: 'Amber', hex: '#f59e0b' },
  { name: 'Cyan', hex: '#06b6d4' },
  { name: 'Rose', hex: '#f43f5e' },
  { name: 'Lime', hex: '#84cc16' },
  { name: 'Indigo', hex: '#6366f1' },
  { name: 'Orange', hex: '#f97316' },
];

export const BANNER_GRADIENTS: Array<{ id: string; name: string; css: string }> = [
  {
    id: 'overworld',
    name: 'Overworld Twilight',
    css: 'linear-gradient(135deg, #064e3b 0%, #0f172a 55%, #1e293b 100%)',
  },
  {
    id: 'bloodmoon',
    name: 'Horror Bloodmoon',
    css: 'linear-gradient(135deg, #450a0a 0%, #1c1018 55%, #09090b 100%)',
  },
  {
    id: 'end-void',
    name: 'End Void',
    css: 'linear-gradient(135deg, #2e1065 0%, #0f172a 60%, #020617 100%)',
  },
  {
    id: 'nether',
    name: 'Nether Basalt',
    css: 'linear-gradient(135deg, #7c2d12 0%, #271510 50%, #18181b 100%)',
  },
  {
    id: 'deep-ocean',
    name: 'Deep Ocean',
    css: 'linear-gradient(135deg, #0c4a6e 0%, #0f172a 55%, #020617 100%)',
  },
  {
    id: 'obsidian',
    name: 'Obsidian Slate',
    css: 'linear-gradient(135deg, #1e293b 0%, #0f172a 55%, #09090b 100%)',
  },
];

export const ICON_PRESETS = [
  'cube',
  'flame',
  'skull',
  'leaf',
  'sword',
  'compass',
  'sparkles',
  'shield',
  'anvil',
  'terminal',
  'ghost',
  'crown',
] as const;

export const DEFAULT_DASHBOARD_WIDGETS: DashboardWidgetLayout[] = [
  { id: 'metrics', enabled: true, span: 2, order: 0 },
  { id: 'console', enabled: true, span: 2, order: 1 },
  { id: 'quick-commands', enabled: true, span: 1, order: 2 },
  { id: 'players', enabled: true, span: 1, order: 3 },
  { id: 'pinned-config', enabled: true, span: 1, order: 4 },
  { id: 'backups', enabled: true, span: 1, order: 5 },
  { id: 'schedules', enabled: true, span: 1, order: 6 },
  { id: 'server-info', enabled: true, span: 1, order: 7 },
];

export const DEFAULT_QUICK_COMMANDS: QuickCommand[] = [
  { id: 'cmd-save', label: 'Save World', command: 'save-all', color: '#10b981' },
  { id: 'cmd-day', label: 'Set Day', command: 'time set day', color: '#f59e0b' },
  { id: 'cmd-clear', label: 'Clear Weather', command: 'weather clear', color: '#3b82f6' },
  { id: 'cmd-list', label: 'List Players', command: 'list', color: '#8b5cf6' },
];

export function defaultTabsForLoader(loader: ServerLoader): ServerTabId[] {
  const base: ServerTabId[] = [
    'dashboard',
    'console',
    'config',
    'players',
    'mods',
    'files',
    'backups',
    'schedules',
    'sharing',
    'customize',
  ];
  if (loader === 'vanilla') {
    return base.filter((t) => t !== 'mods');
  }
  return base;
}

export function createDefaultUiConfig(loader: ServerLoader, serverName = ''): ServerUiConfig {
  const isHorror = /horror|scary|dweller|dark|blood/i.test(serverName);
  return {
    accentColor: isHorror ? '#ef4444' : loader === 'fabric' ? '#10b981' : '#6366f1',
    iconType: 'preset',
    iconPreset: isHorror ? 'skull' : loader === 'fabric' ? 'leaf' : loader === 'forge' || loader === 'neoforge' ? 'anvil' : 'cube',
    iconShape: 'rounded',
    iconFit: 'cover',
    iconZoom: 1,
    iconPositionX: 50,
    iconPositionY: 50,
    iconBackdrop: 'dark',
    bannerType: 'gradient',
    bannerGradient: isHorror ? BANNER_GRADIENTS[1]!.css : BANNER_GRADIENTS[0]!.css,
    bannerOpacity: 0.9,
    bannerHeight: 'medium',
    bannerPositionY: 50,
    ambientBackground: true,
    ambientBlurPx: 24,
    ambientIntensity: 0.38,
    surfaceOpacity: 0.78,
    visibleTabs: defaultTabsForLoader(loader),
    widgets: DEFAULT_DASHBOARD_WIDGETS.map((w) => ({ ...w })),
    pinnedProperties: ['difficulty', 'gamemode', 'max-players', 'white-list', 'pvp', 'view-distance'],
    quickCommands: DEFAULT_QUICK_COMMANDS.map((c) => ({ ...c })),
  };
}

export const DEFAULT_BACKUP_EXCLUDES = [
  'backups/**',
  'cache/**',
  '.mixin.out/**',
  'crash-reports/**',
  'logs/*.log.gz',
  '**/session.lock',
];

export function createDefaultBackupSettings(): ServerBackupSettings {
  return {
    defaultProfile: 'worlds-configs',
    retentionCount: 10,
    excludePatterns: [...DEFAULT_BACKUP_EXCLUDES],
    autoUploadToCloud: false,
  };
}

export function createDefaultAppSettings(): AppSettings {
  return {
    daemonPort: DEFAULT_DAEMON_PORT,
    bindHost: '127.0.0.1',
    backupRootDir: 'C:\\MinecraftBackups',
    notepadPlusPlusPath: 'C:\\Program Files\\Notepad++\\notepad++.exe',
    defaultDisplayHost: '',
    minimizeToTray: true,
    launchOnWindowsLogin: false,
    authMode: 'local-owner',
    appearance: createDefaultAppearance(),
    remoteSharing: createDefaultRemoteSharing(),
    cloud: {
      provider: 'none',
      autoUploadAfterBackup: false,
      remoteRetentionCount: 15,
      gdriveApi: {
        clientId: '',
        hasClientSecret: false,
        connected: false,
        folderName: 'MinecraftServerManager',
      },
      gdriveFolder: {
        mirrorPath: '',
      },
      rclone: {
        binaryPath: 'rclone',
        remotePath: 'gdrive:MinecraftServerManager',
      },
    },
  };
}
