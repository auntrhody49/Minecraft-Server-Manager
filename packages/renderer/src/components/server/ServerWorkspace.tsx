import { useEffect, useState } from 'react';
import type { ServerProfile, ServerRuntimeState, ServerTabId } from '@msm/shared';
import {
  AlertTriangle,
  Archive,
  CalendarClock,
  Copy,
  FolderOpen,
  Globe,
  LayoutDashboard,
  Package,
  Palette,
  Play,
  RotateCw,
  Share2,
  Skull,
  Sliders,
  Square,
  Terminal,
  Users,
} from 'lucide-react';
import { api, getAssetUrl } from '../../api/client';
import { hexToRgba, loaderLabel, statusColorClasses } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { BackupsTab } from '../backups/BackupsTab';
import { ConfigTab } from '../config/ConfigTab';
import { ConsoleView } from '../console/ConsoleView';
import { CustomizeTab } from '../customize/CustomizeTab';
import { CustomizableDashboard } from '../dashboard/CustomizableDashboard';
import { FileBrowserTab } from '../files/FileBrowserTab';
import { ServerAvatar } from '../layout/ServerAvatar';
import { ModsTab } from '../mods/ModsTab';
import { PlayersTab } from '../players/PlayersTab';
import { SchedulesTab } from '../schedules/SchedulesTab';
import { SharingTab } from '../sharing/SharingTab';
import { AnimatedCheckmark, useCompletedPulse } from '../ui/AnimatedCheckmark';

interface ServerWorkspaceProps {
  server: ServerProfile;
  state: ServerRuntimeState;
  activeTab: ServerTabId;
  onTabChange: (tab: ServerTabId) => void;
}

const BANNER_HEIGHT_CLASS = {
  compact: 'min-h-[156px]',
  medium: 'min-h-[214px]',
  tall: 'min-h-[280px]',
};

export function ServerWorkspace({
  server,
  state,
  activeTab,
  onTabChange,
}: ServerWorkspaceProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const copyPulse = useCompletedPulse(1600);

  const accent = server.ui.accentColor;
  const status = state.status;
  const colors = statusColorClasses(status);
  const isRunning = status === 'running' || status === 'starting';
  const bannerImg =
    server.ui.bannerType === 'image' ? getAssetUrl(server.ui.bannerImage) : undefined;
  const displayAddr = server.displayAddress || `localhost:${state.port}`;

  const bannerHeight = server.ui.bannerHeight ?? 'medium';
  const bannerPosY = server.ui.bannerPositionY ?? 50;
  const ambientEnabled = server.ui.ambientBackground ?? true;
  const ambientBlurPx = server.ui.ambientBlurPx ?? 24;
  const ambientIntensity = server.ui.ambientIntensity ?? 0.38;
  const surfaceOpacity = server.ui.surfaceOpacity ?? 0.78;

  // Apply dynamic per-server accent CSS variables
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--server-accent', accent);
    root.style.setProperty('--server-accent-soft', hexToRgba(accent, 0.14));
    root.style.setProperty('--server-accent-border', hexToRgba(accent, 0.38));
  }, [accent]);

  const handlePower = async (action: 'start' | 'stop' | 'restart' | 'kill') => {
    if (action === 'kill') {
      const ok = window.confirm(
        `Force-kill "${server.name}" immediately?\n\nUnsaved chunks could be lost. Prefer graceful Stop unless the server is frozen.`,
      );
      if (!ok) return;
    }
    setBusyAction(action);
    try {
      await api.powerAction(server.id, action);
    } catch (err) {
      pushToast({
        level: 'error',
        title: `Failed to ${action} server`,
        message: (err as Error).message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const modsLabel =
    server.loader === 'paper' || server.loader === 'purpur' || server.loader === 'spigot'
      ? 'Plugins'
      : 'Mods';

  const isRemote = Boolean(server.remote?.isRemote);
  const remotePerms = server.remote?.permissions ?? [];
  const hasPerm = (perm: string) => !isRemote || remotePerms.includes(perm as never);

  const tabDefinitions: Array<{
    id: ServerTabId;
    label: string;
    icon: typeof LayoutDashboard;
    requiredPerm?: string;
    localOnly?: boolean;
  }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, requiredPerm: 'server.view' },
    { id: 'console', label: 'Console', icon: Terminal, requiredPerm: 'server.console' },
    { id: 'config', label: 'Config', icon: Sliders, requiredPerm: 'server.config' },
    { id: 'players', label: 'Players', icon: Users, requiredPerm: 'server.players' },
    { id: 'mods', label: modsLabel, icon: Package, requiredPerm: 'server.mods' },
    { id: 'files', label: 'Files', icon: FolderOpen, requiredPerm: 'server.files' },
    { id: 'backups', label: 'Backups', icon: Archive, requiredPerm: 'server.backups' },
    { id: 'schedules', label: 'Schedules', icon: CalendarClock, requiredPerm: 'server.schedules' },
    { id: 'sharing', label: 'Sharing', icon: Share2, localOnly: true },
    { id: 'customize', label: 'Customize UI', icon: Palette, requiredPerm: 'server.customize' },
  ];

  const visibleTabs = tabDefinitions.filter((t) => {
    if (t.localOnly && isRemote) return false;
    if (t.requiredPerm && !hasPerm(t.requiredPerm)) return false;
    if (t.id === 'sharing' || t.id === 'customize') return true;
    return server.ui.visibleTabs.includes(t.id);
  });

  return (
    <div
      className="h-full relative overflow-hidden flex flex-col"
      style={
        ambientEnabled
          ? ({ '--msm-card-opacity': String(surfaceOpacity) } as React.CSSProperties)
          : undefined
      }
    >
      {/* Layer 1: Full-workspace ambient blurred background bleeding smoothly from the server banner */}
      {ambientEnabled && (
        <div
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
          aria-hidden="true"
        >
          {bannerImg ? (
            <div
              className="absolute -inset-12 bg-cover bg-no-repeat transition-all duration-500"
              style={{
                backgroundImage: `url(${bannerImg})`,
                backgroundPosition: `50% ${bannerPosY}%`,
                filter: `blur(${ambientBlurPx}px) saturate(1.25)`,
                opacity: ambientIntensity,
                transform: 'scale(1.08)',
              }}
            />
          ) : (
            <div
              className="absolute inset-0 transition-all duration-500"
              style={{
                background: server.ui.bannerGradient,
                opacity: Math.min(0.65, ambientIntensity + 0.12),
                filter: `blur(${Math.max(12, ambientBlurPx)}px)`,
              }}
            />
          )}
          {/* Smooth vertical fade into base theme so cards stay crisp and effortless to read */}
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, rgba(9,13,22,0.18) 0%, rgba(9,13,22,0.58) 38%, rgba(9,13,22,0.86) 80%, rgba(9,13,22,0.95) 100%)',
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              background: `radial-gradient(ellipse at 20% 0%, ${hexToRgba(accent, 0.16)}, transparent 58%)`,
            }}
          />
        </div>
      )}

      {/* Scrollable full workspace so the hero banner scrolls & blends seamlessly */}
      <div className="relative z-10 flex-1 overflow-y-auto">
        {/* Layer 2: Full-bleed crisp Hero Banner Header */}
        <div
          className={`relative w-full ${BANNER_HEIGHT_CLASS[bannerHeight]} flex flex-col justify-end overflow-hidden`}
        >
          {/* Crisp banner artwork */}
          {bannerImg ? (
            <div
              className="absolute inset-0 bg-cover bg-no-repeat transition-all duration-500"
              style={{
                backgroundImage: `url(${bannerImg})`,
                backgroundPosition: `50% ${bannerPosY}%`,
              }}
            />
          ) : (
            <div
              className="absolute inset-0"
              style={{ background: server.ui.bannerGradient }}
            />
          )}

          {/* Silky feathered bottom dissolve that seamlessly merges banner into ambient workspace */}
          <div
            className="absolute inset-0"
            style={{
              background: bannerImg
                ? 'linear-gradient(180deg, rgba(9,13,22,0.12) 0%, rgba(9,13,22,0.34) 48%, rgba(9,13,22,0.82) 86%, rgba(9,13,22,0.96) 100%)'
                : 'linear-gradient(180deg, rgba(9,13,22,0.08) 0%, rgba(9,13,22,0.5) 75%, rgba(9,13,22,0.92) 100%)',
            }}
          />

          <div className="relative z-10 max-w-7xl w-full mx-auto px-6 pt-8 pb-4">
            <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0">
                <ServerAvatar
                  ui={server.ui}
                  name={server.name}
                  size="xl"
                  className="shadow-2xl ring-2 ring-white/10"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h1 className="text-2xl font-bold text-white truncate drop-shadow-sm">
                      {server.name}
                    </h1>
                    <span
                      className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border backdrop-blur-md flex items-center gap-1.5 ${colors.badge}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${colors.dot}`} />
                      {colors.label}
                    </span>
                    <span
                      className="text-[11px] font-semibold px-2 py-0.5 rounded-md border backdrop-blur-md"
                      style={{
                        backgroundColor: hexToRgba(accent, 0.2),
                        borderColor: hexToRgba(accent, 0.45),
                        color: accent,
                      }}
                    >
                      {loaderLabel(server.loader)}
                      {server.mcVersion ? ` ${server.mcVersion}` : ''}
                    </span>
                    {server.ui.group && (
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-white/10 text-slate-200 backdrop-blur-md">
                        {server.ui.group}
                      </span>
                    )}
                    {server.remote && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-400/40 text-sky-200 backdrop-blur-md flex items-center gap-1">
                        <Globe className="w-3 h-3" />
                        Shared by {server.remote.hostLabel} ({server.remote.role})
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3 mt-1.5 flex-wrap">
                    {server.description && (
                      <span className="text-xs text-slate-200/90 drop-shadow-sm">
                        {server.description}
                      </span>
                    )}
                    <button
                      onClick={() => {
                        void navigator.clipboard.writeText(displayAddr);
                        copyPulse.trigger();
                        pushToast({
                          level: 'success',
                          title: 'Address Copied',
                          message: displayAddr,
                          durationMs: 2200,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-black/45 hover:bg-black/65 backdrop-blur-md border border-white/15 text-[11px] font-mono text-slate-100 transition-colors"
                      title="Click to copy server address"
                    >
                      <span>{displayAddr}</span>
                      {copyPulse.completed ? (
                        <AnimatedCheckmark size={13} color="#34d399" />
                      ) : (
                        <Copy className="w-3 h-3 text-slate-300" />
                      )}
                    </button>
                    <span className="text-[11px] text-slate-300/80 font-mono">Port {state.port}</span>
                  </div>
                </div>
              </div>

              {/* Power Control Bar */}
              {hasPerm('server.power') && (
              <div className="flex items-center gap-2 shrink-0">
                {!isRunning && status !== 'stopping' ? (
                  <button
                    disabled={busyAction !== null}
                    onClick={() => void handlePower('start')}
                    className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5 shadow-[0_0_24px_rgba(16,185,129,0.35)] disabled:opacity-50 transition-all"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Start
                  </button>
                ) : (
                  <>
                    <button
                      disabled={busyAction !== null || status === 'stopping'}
                      onClick={() => void handlePower('restart')}
                      className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-amber-500/25 hover:bg-amber-500/35 backdrop-blur-md border border-amber-500/45 text-amber-100 flex items-center gap-1.5 disabled:opacity-40 transition-all"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      Restart
                    </button>
                    <button
                      disabled={busyAction !== null || status === 'stopping'}
                      onClick={() => void handlePower('stop')}
                      className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-500/25 hover:bg-rose-500/35 backdrop-blur-md border border-rose-500/45 text-rose-100 flex items-center gap-1.5 disabled:opacity-40 transition-all"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      Stop
                    </button>
                    <button
                      disabled={busyAction !== null}
                      onClick={() => void handlePower('kill')}
                      className="px-2.5 py-2 rounded-xl text-xs font-semibold bg-black/50 hover:bg-rose-600/50 backdrop-blur-md border border-rose-500/40 text-rose-200 flex items-center gap-1 transition-all"
                      title="Force Kill Windows Process Tree"
                    >
                      <Skull className="w-3.5 h-3.5" />
                      Kill
                    </button>
                  </>
                )}
              </div>
              )}
            </div>

            {state.portConflicts.length > 0 && (
              <div className="mt-3 px-3.5 py-2 rounded-xl bg-amber-500/18 backdrop-blur-md border border-amber-500/40 text-xs text-amber-100 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  Port conflict detected:{' '}
                  {state.portConflicts
                    .map((c) => `${c.kind} (${c.port}) collides with ${c.conflictWith}`)
                    .join(' • ')}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Frosted Glass Tab Bar */}
        <div className="sticky top-0 z-20 border-b border-white/[0.08] bg-[#090d16]/70 backdrop-blur-xl">
          <div className="max-w-7xl mx-auto px-6">
            <nav className="flex items-center gap-1 overflow-x-auto -mb-px">
              {visibleTabs.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => onTabChange(tab.id)}
                    className={`px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap ${
                      active
                        ? 'text-white'
                        : 'border-transparent text-slate-400 hover:text-slate-100'
                    }`}
                    style={active ? { borderBottomColor: accent } : undefined}
                  >
                    <tab.icon className="w-3.5 h-3.5" style={active ? { color: accent } : undefined} />
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          </div>
        </div>

        {/* Active Tab Content */}
        <div className="p-6">
          <div className="max-w-7xl mx-auto">
            {activeTab === 'dashboard' && (
              <CustomizableDashboard
                server={server}
                state={state}
                onNavigateTab={onTabChange}
              />
            )}
            {activeTab === 'console' && hasPerm('server.console') && (
              <ConsoleView serverId={server.id} accentColor={accent} isRunning={isRunning} />
            )}
            {activeTab === 'config' && hasPerm('server.config') && <ConfigTab server={server} />}
            {activeTab === 'players' && hasPerm('server.players') && (
              <PlayersTab server={server} state={state} />
            )}
            {activeTab === 'mods' && hasPerm('server.mods') && (
              <ModsTab server={server} state={state} />
            )}
            {activeTab === 'files' && hasPerm('server.files') && (
              <FileBrowserTab server={server} />
            )}
            {activeTab === 'backups' && hasPerm('server.backups') && (
              <BackupsTab server={server} state={state} />
            )}
            {activeTab === 'schedules' && hasPerm('server.schedules') && (
              <SchedulesTab server={server} />
            )}
            {activeTab === 'sharing' && !isRemote && <SharingTab server={server} />}
            {activeTab === 'customize' && hasPerm('server.customize') && (
              <CustomizeTab server={server} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
