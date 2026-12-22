import { create } from 'zustand';
import type {
  AppCustomizationConfig,
  AppSettings,
  BackupProgressEvent,
  ConsoleLine,
  ServerProfile,
  ServerRuntimeState,
  ServerTabId,
  WsEvent,
} from '@msm/shared';
import { api, getConnection, initApiConnection, type SystemInfoResponse } from '../api/client';

export interface ToastItem {
  id: string;
  level: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message?: string;
  closing?: boolean;
  durationMs: number;
  createdAt: number;
}

export type ActiveView =
  | { kind: 'hub' }
  | { kind: 'settings' }
  | { kind: 'server'; serverId: string; tab: ServerTabId };

interface AppStore {
  connected: boolean;
  daemonMode: 'service' | 'standalone';
  loading: boolean;
  servers: ServerProfile[];
  states: Record<string, ServerRuntimeState>;
  consoles: Record<string, ConsoleLine[]>;
  backupProgress: Record<string, BackupProgressEvent>;
  scheduleTick: Record<string, number>;
  settings: AppSettings | null;
  systemInfo: SystemInfoResponse | null;
  activeView: ActiveView;
  showImportModal: boolean;
  toasts: ToastItem[];
  hasUnsavedChanges: boolean;
  unsavedShakeSeq: number;

  bootstrap: () => Promise<void>;
  refreshServers: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshSystemInfo: () => Promise<void>;
  loadConsole: (serverId: string) => Promise<void>;
  clearConsoleLocal: (serverId: string) => void;
  setActiveView: (view: ActiveView, force?: boolean) => void;
  selectServer: (serverId: string, tab?: ServerTabId, force?: boolean) => void;
  setHasUnsavedChanges: (dirty: boolean) => void;
  triggerUnsavedShake: () => void;
  guardNavigation: (proceed: () => void) => boolean;
  setShowImportModal: (open: boolean) => void;
  reorderServersOptimistic: (orderedIds: string[]) => Promise<void>;
  applyAppearanceLocal: (appearance: AppCustomizationConfig) => void;
  pushToast: (toast: { level: ToastItem['level']; title: string; message?: string; durationMs?: number }) => void;
  dismissToast: (id: string) => void;
  removeToastImmediate: (id: string) => void;
}

let wsRef: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let didInitialRoute = false;

function isSameActiveView(a: ActiveView, b: ActiveView): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'server' && b.kind === 'server') {
    return a.serverId === b.serverId && a.tab === b.tab;
  }
  return true;
}

export const useAppStore = create<AppStore>((set, get) => ({
  connected: false,
  daemonMode: 'standalone',
  loading: true,
  servers: [],
  states: {},
  consoles: {},
  backupProgress: {},
  scheduleTick: {},
  settings: null,
  systemInfo: null,
  activeView: { kind: 'hub' },
  showImportModal: false,
  toasts: [],
  hasUnsavedChanges: false,
  unsavedShakeSeq: 0,

  pushToast: (toast) => {
    const toastCfg = get().settings?.appearance?.toasts;
    const durationMs = toast.durationMs ?? toastCfg?.durationMs ?? 4500;
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const item: ToastItem = {
      id,
      level: toast.level,
      title: toast.title,
      message: toast.message,
      durationMs,
      createdAt: Date.now(),
      closing: false,
    };
    set((s) => ({ toasts: [...s.toasts.slice(-4), item] }));
  },

  dismissToast: (id) => {
    const existing = get().toasts.find((t) => t.id === id);
    if (!existing || existing.closing) return;

    const animCfg = get().settings?.appearance;
    const animated =
      (animCfg?.toasts?.animatedOpenClose ?? true) && animCfg?.animations?.intensity !== 'reduced';

    if (!animated) {
      get().removeToastImmediate(id);
      return;
    }

    const speed = animCfg?.animations?.speed ?? 1;
    set((s) => ({
      toasts: s.toasts.map((t) => (t.id === id ? { ...t, closing: true } : t)),
    }));
    setTimeout(() => {
      get().removeToastImmediate(id);
    }, Math.round(230 * speed));
  },

  removeToastImmediate: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  setHasUnsavedChanges: (hasUnsavedChanges) => {
    if (get().hasUnsavedChanges !== hasUnsavedChanges) {
      set({ hasUnsavedChanges });
    }
  },

  triggerUnsavedShake: () => {
    set((s) => ({ unsavedShakeSeq: s.unsavedShakeSeq + 1 }));
  },

  guardNavigation: (proceed) => {
    if (get().hasUnsavedChanges) {
      get().triggerUnsavedShake();
      return false;
    }
    proceed();
    return true;
  },

  setActiveView: (activeView, force = false) => {
    if (isSameActiveView(get().activeView, activeView)) return;
    if (!force && get().hasUnsavedChanges) {
      get().triggerUnsavedShake();
      return;
    }
    set(force ? { activeView, hasUnsavedChanges: false } : { activeView });
  },

  selectServer: (serverId, tab, force = false) => {
    const server = get().servers.find((s) => s.id === serverId);
    const defaultTab = tab ?? server?.ui.visibleTabs[0] ?? 'dashboard';
    const nextView: ActiveView = { kind: 'server', serverId, tab: defaultTab };
    if (isSameActiveView(get().activeView, nextView)) return;
    if (!force && get().hasUnsavedChanges) {
      get().triggerUnsavedShake();
      return;
    }
    set(force ? { activeView: nextView, hasUnsavedChanges: false } : { activeView: nextView });
    void get().loadConsole(serverId);
    try {
      localStorage.setItem('msm_last_server_id', serverId);
    } catch {
      // ignore
    }
  },

  setShowImportModal: (showImportModal) => set({ showImportModal }),

  reorderServersOptimistic: async (orderedIds) => {
    const prev = get().servers;
    const byId = new Map(prev.map((s) => [s.id, s]));
    const next: ServerProfile[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const srv = byId.get(id);
      if (srv && !seen.has(id)) {
        next.push(srv);
        seen.add(id);
      }
    }
    for (const srv of prev) {
      if (!seen.has(srv.id)) next.push(srv);
    }

    set({ servers: next });
    try {
      const res = await api.reorderServers(next.map((s) => s.id));
      set({ servers: res.profiles });
    } catch (err) {
      set({ servers: prev });
      get().pushToast({
        level: 'error',
        title: 'Failed to save server order',
        message: (err as Error).message,
      });
    }
  },

  applyAppearanceLocal: (appearance) => {
    const current = get().settings;
    if (!current) return;
    set({ settings: { ...current, appearance } });
  },

  refreshServers: async () => {
    const { profiles, states } = await api.listServers();
    const stateMap: Record<string, ServerRuntimeState> = {};
    for (const st of states) stateMap[st.serverId] = st;
    set({ servers: profiles, states: stateMap });
  },

  refreshSettings: async () => {
    const settings = await api.getSettings();
    set({ settings });
  },

  refreshSystemInfo: async () => {
    const systemInfo = await api.getSystemInfo();
    set({ systemInfo, daemonMode: systemInfo.daemonMode });
  },

  loadConsole: async (serverId) => {
    try {
      const { lines } = await api.getConsole(serverId, 800);
      set((s) => ({ consoles: { ...s.consoles, [serverId]: lines } }));
    } catch {
      // ignore
    }
  },

  clearConsoleLocal: (serverId) => {
    set((s) => ({ consoles: { ...s.consoles, [serverId]: [] } }));
  },

  bootstrap: async () => {
    set({ loading: true });
    await initApiConnection();

    const maybeRouteOnStartup = () => {
      if (didInitialRoute) return;
      didInitialRoute = true;
      const settings = get().settings;
      if (settings?.appearance?.startupView === 'last-server') {
        const lastId =
          settings.appearance.lastServerId ||
          (typeof localStorage !== 'undefined' ? localStorage.getItem('msm_last_server_id') : null);
        if (lastId && get().servers.some((s) => s.id === lastId)) {
          get().selectServer(lastId);
        }
      }
    };

    const connectWs = () => {
      if (wsRef) {
        try {
          wsRef.close();
        } catch {
          // ignore
        }
      }
      const c = getConnection();
      const url = c.token ? `${c.wsUrl}?token=${encodeURIComponent(c.token)}` : c.wsUrl;
      const ws = new WebSocket(url);
      wsRef = ws;

      ws.onopen = () => {
        set({ connected: true });
        void Promise.all([
          get().refreshServers(),
          get().refreshSettings(),
          get().refreshSystemInfo(),
        ]).finally(() => {
          maybeRouteOnStartup();
          set({ loading: false });
        });
      };

      ws.onmessage = (ev) => {
        try {
          const event = JSON.parse(String(ev.data)) as WsEvent;
          switch (event.type) {
            case 'hello':
              set({ daemonMode: event.mode });
              break;
            case 'server:state':
              set((s) => ({
                states: { ...s.states, [event.state.serverId]: event.state },
              }));
              break;
            case 'server:console':
              set((s) => {
                const existing = s.consoles[event.serverId] ?? [];
                const next = [...existing, event.line];
                if (next.length > 1500) next.splice(0, next.length - 1500);
                return { consoles: { ...s.consoles, [event.serverId]: next } };
              });
              break;
            case 'backup:progress':
              set((s) => ({
                backupProgress: {
                  ...s.backupProgress,
                  [event.progress.serverId]: event.progress,
                },
              }));
              if (event.progress.phase === 'done') {
                const msg = event.progress.message || '';
                const title = msg.startsWith('Downloaded')
                  ? 'Cloud Download Complete'
                  : msg.startsWith('Restore')
                    ? 'Restore Complete'
                    : msg.startsWith('Google Drive upload')
                      ? 'Cloud Upload Complete'
                      : 'Backup Complete';
                get().pushToast({
                  level: 'success',
                  title,
                  message: msg,
                });
              } else if (event.progress.phase === 'error') {
                get().pushToast({
                  level: 'error',
                  title: 'Backup Error',
                  message: event.progress.error || event.progress.message,
                });
              }
              break;
            case 'servers:changed':
              void get().refreshServers();
              break;
            case 'schedule:updated':
              set((s) => ({
                scheduleTick: {
                  ...s.scheduleTick,
                  [event.serverId]: (s.scheduleTick[event.serverId] ?? 0) + 1,
                },
              }));
              break;
            case 'toast':
              get().pushToast({
                level: event.level,
                title: event.title,
                message: event.message,
              });
              break;
          }
        } catch {
          // ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        set({ connected: false });
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(connectWs, 2000);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    try {
      await Promise.all([
        get().refreshServers(),
        get().refreshSettings(),
        get().refreshSystemInfo(),
      ]);
      maybeRouteOnStartup();
      set({ connected: true, loading: false });
    } catch {
      set({ loading: false });
    }
    connectWs();
  },
}));
