import { useEffect } from 'react';
import { THEME_PRESETS } from '@msm/shared';
import { Loader2 } from 'lucide-react';
import { ImportServerModal } from './components/hub/ImportServerModal';
import { ServerHub } from './components/hub/ServerHub';
import { ErrorBoundary } from './components/layout/ErrorBoundary';
import { Sidebar } from './components/layout/Sidebar';
import { TitleBar } from './components/layout/TitleBar';
import { ToastStack } from './components/layout/ToastStack';
import { UpdateBanner } from './components/layout/UpdateBanner';
import { ServerWorkspace } from './components/server/ServerWorkspace';
import { AppSettingsView } from './components/settings/AppSettingsView';
import { hexToRgba } from './lib/format';
import { useAppStore } from './stores/useAppStore';

export function App() {
  const bootstrap = useAppStore((s) => s.bootstrap);
  const loading = useAppStore((s) => s.loading);
  const servers = useAppStore((s) => s.servers);
  const states = useAppStore((s) => s.states);
  const appearance = useAppStore((s) => s.settings?.appearance);
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Apply global theme, glassmorphism, radius, font scale, and animation speed live
  useEffect(() => {
    if (!appearance) return;
    const root = document.documentElement;
    const preset =
      THEME_PRESETS.find((t) => t.id === appearance.themePreset) ?? THEME_PRESETS[0]!;

    root.style.setProperty('--msm-bg', preset.bg);
    root.style.setProperty('--msm-surface', preset.surface);
    root.style.setProperty('--msm-surface-rgb', preset.surfaceRgb);
    root.style.setProperty('--msm-titlebar', preset.titlebar);
    root.style.setProperty('--msm-sidebar', preset.sidebar);
    root.style.setProperty('--msm-glass-blur', `${appearance.glassBlurPx}px`);
    root.style.setProperty(
      '--msm-radius',
      appearance.cornerRadius === 'sharp'
        ? '8px'
        : appearance.cornerRadius === 'soft'
          ? '22px'
          : '16px',
    );
    root.style.setProperty('--msm-font-scale', String(appearance.fontScale || 1));
    root.style.setProperty('--msm-console-font', `${appearance.consoleFontSize || 12}px`);
    root.style.setProperty(
      '--msm-anim-speed',
      appearance.animations.intensity === 'reduced'
        ? '0.01'
        : String(appearance.animations.speed || 1),
    );

    if (appearance.animations.intensity === 'reduced') {
      root.classList.add('msm-reduced-motion');
    } else {
      root.classList.remove('msm-reduced-motion');
    }

    // Apply global accent when outside a server workspace
    if (activeView.kind !== 'server') {
      root.style.setProperty('--server-accent', appearance.globalAccent);
      root.style.setProperty('--server-accent-soft', hexToRgba(appearance.globalAccent, 0.14));
      root.style.setProperty('--server-accent-border', hexToRgba(appearance.globalAccent, 0.38));
    }
  }, [appearance, activeView.kind]);

  const activeServer =
    activeView.kind === 'server'
      ? servers.find((s) => s.id === activeView.serverId)
      : undefined;

  const activeState =
    activeServer && states[activeServer.id]
      ? states[activeServer.id]!
      : activeServer
        ? {
            serverId: activeServer.id,
            status: 'stopped' as const,
            uptimeSec: 0,
            cpuPercent: 0,
            memoryMb: 0,
            onlinePlayers: [],
            maxPlayers: 20,
            port: 25565,
            portConflicts: [],
            metricsHistory: [],
          }
        : undefined;

  const globalAccent = appearance?.globalAccent ?? '#10b981';

  return (
    <div
      style={{ backgroundColor: 'var(--msm-bg)' }}
      className="h-screen w-screen flex flex-col text-slate-100 overflow-hidden"
    >
      <TitleBar />
      <UpdateBanner />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Sidebar />

        <main
          className="flex-1 min-w-0 min-h-0 overflow-hidden"
          style={{
            backgroundImage:
              activeView.kind === 'server'
                ? undefined
                : `radial-gradient(ellipse at top, ${hexToRgba(globalAccent, 0.08)}, transparent 60%)`,
          }}
        >
          <ErrorBoundary
            resetKey={
              activeView.kind === 'server'
                ? `${activeView.serverId}:${activeView.tab}`
                : activeView.kind
            }
            onGoHome={() => setActiveView({ kind: 'hub' }, true)}
          >
            {loading ? (
              <div className="h-full flex flex-col items-center justify-center gap-3 text-slate-400">
                <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
                <span className="text-xs">Connecting to Minecraft Server Manager Daemon...</span>
              </div>
            ) : activeView.kind === 'hub' ? (
              <ServerHub />
            ) : activeView.kind === 'settings' ? (
              <AppSettingsView />
            ) : activeServer && activeState ? (
              <ServerWorkspace
                key={activeServer.id}
                server={activeServer}
                state={activeState}
                activeTab={activeView.tab}
                onTabChange={(tab) =>
                  setActiveView({ kind: 'server', serverId: activeServer.id, tab })
                }
              />
            ) : (
              <ServerHub />
            )}
          </ErrorBoundary>
        </main>
      </div>

      <ImportServerModal />
      <ToastStack />
    </div>
  );
}
