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

declare global {
  interface Window {
    msmDesktop?: DesktopBridge;
  }
}

export {};
