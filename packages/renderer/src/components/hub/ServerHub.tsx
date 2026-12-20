import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Copy,
  Cpu,
  FolderSearch,
  Globe,
  GripVertical,
  HardDrive,
  Play,
  Plus,
  Power,
  Radar,
  Server,
  Square,
  Users,
} from 'lucide-react';
import { api, getAssetUrl } from '../../api/client';
import { formatUptime, hexToRgba, loaderLabel, statusColorClasses } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { ServerAvatar } from '../layout/ServerAvatar';
import { AnimatedCheckmark } from '../ui/AnimatedCheckmark';

export function ServerHub() {
  const servers = useAppStore((s) => s.servers);
  const states = useAppStore((s) => s.states);
  const systemInfo = useAppStore((s) => s.systemInfo);
  const appearance = useAppStore((s) => s.settings?.appearance);
  const selectServer = useAppStore((s) => s.selectServer);
  const setShowImportModal = useAppStore((s) => s.setShowImportModal);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const reorderServersOptimistic = useAppStore((s) => s.reorderServersOptimistic);
  const pushToast = useAppStore((s) => s.pushToast);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<string>('all');

  // Drag-lift state
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const dragEnabled = appearance?.dragReorderEnabled ?? true;
  const dragLiftAnim =
    (appearance?.animations?.dragLift ?? true) && appearance?.animations?.intensity !== 'reduced';
  const cardHoverLift =
    (appearance?.animations?.cardHoverLift ?? true) &&
    appearance?.animations?.intensity !== 'reduced';
  const hubColumns = appearance?.hubColumns ?? 'auto';
  const globalAccent = appearance?.globalAccent ?? '#10b981';

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const s of servers) {
      if (s.ui.group?.trim()) set.add(s.ui.group.trim());
    }
    return Array.from(set);
  }, [servers]);

  const displayedServers = useMemo(() => {
    if (activeGroup === 'all') return servers;
    return servers.filter((s) => (s.ui.group?.trim() || '') === activeGroup);
  }, [servers, activeGroup]);

  const onlineServers = servers.filter((s) => states[s.id]?.status === 'running').length;
  const totalPlayers = servers.reduce((sum, s) => sum + (states[s.id]?.onlinePlayers.length ?? 0), 0);
  const totalRamMb = servers.reduce((sum, s) => sum + (states[s.id]?.memoryMb ?? 0), 0);

  const handlePower = async (
    e: React.MouseEvent,
    serverId: string,
    action: 'start' | 'stop',
  ) => {
    e.stopPropagation();
    setBusyId(serverId);
    try {
      await api.powerAction(serverId, action);
    } catch (err) {
      pushToast({
        level: 'error',
        title: `Failed to ${action} server`,
        message: (err as Error).message,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleCopy = (e: React.MouseEvent, serverId: string, address: string) => {
    e.stopPropagation();
    void navigator.clipboard.writeText(address);
    setCopiedId(serverId);
    pushToast({ level: 'success', title: 'Address Copied', message: address, durationMs: 2200 });
    setTimeout(() => setCopiedId((prev) => (prev === serverId ? null : prev)), 1700);
  };

  const handleDropOnCard = (targetId: string) => {
    if (!draggingId || draggingId === targetId) {
      setDraggingId(null);
      setOverId(null);
      return;
    }
    const ids = servers.map((s) => s.id);
    const fromIdx = ids.indexOf(draggingId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx !== -1 && toIdx !== -1) {
      const next = [...ids];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved!);
      void reorderServersOptimistic(next);
    }
    setDraggingId(null);
    setOverId(null);
  };

  const gridClass =
    hubColumns === '2'
      ? 'grid-cols-1 md:grid-cols-2'
      : hubColumns === '3'
        ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3'
        : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';

  return (
    <div className="h-full overflow-y-auto p-6 lg:p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Hero Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">Server Hub</h1>
            <p className="text-sm text-slate-400 mt-1">
              Manage your local Minecraft servers, drag cards to organize, and tailor each control panel.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setActiveView({ kind: 'settings' })}
              className="px-3.5 py-2 rounded-xl text-xs font-medium bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-slate-200 flex items-center gap-2 transition-colors"
            >
              <Power className="w-3.5 h-3.5" style={{ color: globalAccent }} />
              <span>
                WoL Pre-Login:{' '}
                <strong className={systemInfo?.bootService.installed ? 'text-emerald-300' : 'text-amber-300'}>
                  {systemInfo?.bootService.installed ? 'Armed' : 'Off'}
                </strong>
              </span>
            </button>
            <button
              onClick={() => setShowImportModal(true)}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-2 transition-all hover:brightness-110"
              style={{
                backgroundColor: globalAccent,
                boxShadow: `0 0 24px ${hexToRgba(globalAccent, 0.3)}`,
              }}
            >
              <Plus className="w-4 h-4" />
              Add / Scan Servers
            </button>
          </div>
        </div>

        {/* Global Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="msm-card border border-white/[0.07] p-4 flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/12 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
              <Server className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs text-slate-400">Servers Online</div>
              <div className="text-xl font-bold text-white">
                {onlineServers} <span className="text-sm font-normal text-slate-500">/ {servers.length}</span>
              </div>
            </div>
          </div>

          <div className="msm-card border border-white/[0.07] p-4 flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-sky-500/12 border border-sky-500/25 flex items-center justify-center text-sky-400">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs text-slate-400">Active Players</div>
              <div className="text-xl font-bold text-white">{totalPlayers}</div>
            </div>
          </div>

          <div className="msm-card border border-white/[0.07] p-4 flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-violet-500/12 border border-violet-500/25 flex items-center justify-center text-violet-400">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs text-slate-400">Combined RAM</div>
              <div className="text-xl font-bold text-white">
                {totalRamMb >= 1024 ? `${(totalRamMb / 1024).toFixed(1)} GB` : `${totalRamMb} MB`}
              </div>
            </div>
          </div>

          <div className="msm-card border border-white/[0.07] p-4 flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/12 border border-amber-500/25 flex items-center justify-center text-amber-400">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs text-slate-400">Java Runtimes Found</div>
              <div className="text-xl font-bold text-white">
                {systemInfo?.javaInstallations.length ?? 0}
              </div>
            </div>
          </div>
        </div>

        {/* Optional Group Filter + Drag Hint */}
        {servers.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              {groups.length > 0 && (
                <>
                  <button
                    onClick={() => setActiveGroup('all')}
                    className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                      activeGroup === 'all'
                        ? 'bg-white/15 border-white/30 text-white'
                        : 'bg-white/[0.03] border-white/[0.08] text-slate-400 hover:text-white'
                    }`}
                  >
                    All ({servers.length})
                  </button>
                  {groups.map((g) => (
                    <button
                      key={g}
                      onClick={() => setActiveGroup(g)}
                      className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                        activeGroup === g
                          ? 'bg-white/15 border-white/30 text-white'
                          : 'bg-white/[0.03] border-white/[0.08] text-slate-400 hover:text-white'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </>
              )}
            </div>

            {dragEnabled && servers.length > 1 && activeGroup === 'all' && (
              <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <GripVertical className="w-3.5 h-3.5" />
                Drag any server card or sidebar icon to reorder
              </div>
            )}
          </div>
        )}

        {/* Empty State vs Server Cards Grid */}
        {servers.length === 0 ? (
          <div className="msm-card border border-dashed border-white/15 p-12 text-center">
            <div className="w-16 h-16 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 mx-auto mb-4">
              <Radar className="w-8 h-8" />
            </div>
            <h2 className="text-xl font-semibold text-white">Import Your Local Minecraft Servers</h2>
            <p className="text-sm text-slate-400 max-w-lg mx-auto mt-2">
              Scan <code className="px-1.5 py-0.5 rounded bg-white/10 text-slate-200">C:\</code> or pick any existing server folder.
              We inspect your launch scripts, Java versions, mods, and configs read-only without changing your folder structure.
            </p>
            <div className="flex items-center justify-center gap-3 mt-6">
              <button
                onClick={() => setShowImportModal(true)}
                className="px-5 py-2.5 rounded-xl text-sm font-semibold text-slate-950 flex items-center gap-2 transition-colors"
                style={{ backgroundColor: globalAccent }}
              >
                <FolderSearch className="w-4 h-4" />
                Scan C:\ &amp; Import Servers
              </button>
            </div>
          </div>
        ) : (
          <div className={`grid ${gridClass} gap-5`}>
            {displayedServers.map((server) => {
              const st = states[server.id];
              const status = st?.status ?? 'stopped';
              const colors = statusColorClasses(status);
              const isRunning = status === 'running' || status === 'starting';
              const bannerImg =
                server.ui.bannerType === 'image' ? getAssetUrl(server.ui.bannerImage) : undefined;
              const bannerPosY = server.ui.bannerPositionY ?? 50;
              const maxRam = server.launch.maxRamMb || 4096;
              const ramPct = st ? Math.min(100, Math.round((st.memoryMb / maxRam) * 100)) : 0;
              const displayAddr = server.displayAddress || `localhost:${st?.port ?? 25565}`;

              const canDrag = dragEnabled && activeGroup === 'all' && servers.length > 1;
              const isDragging = draggingId === server.id;
              const isDropTarget = overId === server.id && draggingId !== null && draggingId !== server.id;

              return (
                <div
                  key={server.id}
                  draggable={canDrag}
                  onDragStart={(e) => {
                    if (!canDrag) return;
                    setDraggingId(server.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', server.id);
                  }}
                  onDragOver={(e) => {
                    if (!canDrag || !draggingId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (overId !== server.id) setOverId(server.id);
                  }}
                  onDragLeave={() => {
                    if (overId === server.id) setOverId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleDropOnCard(server.id);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setOverId(null);
                  }}
                  onClick={() => selectServer(server.id)}
                  className={`group cursor-pointer msm-card border overflow-hidden transition-all duration-200 flex flex-col relative ${
                    isDragging && dragLiftAnim
                      ? 'msm-drag-lifted border-white/30'
                      : isDropTarget
                        ? 'msm-drag-target border-white/35'
                        : `border-white/[0.08] hover:border-white/20 ${
                            cardHoverLift ? 'hover:-translate-y-1 hover:shadow-2xl' : ''
                          }`
                  }`}
                  style={{
                    boxShadow: isDragging
                      ? `0 24px 48px -12px rgba(0,0,0,0.8), 0 0 0 2px ${server.ui.accentColor}`
                      : isDropTarget
                        ? `0 0 0 2px ${server.ui.accentColor}`
                        : `0 12px 32px -18px ${hexToRgba(server.ui.accentColor, 0.38)}`,
                  }}
                >
                  {/* Custom Server Banner */}
                  <div
                    className="h-28 relative p-4 flex items-end justify-between"
                    style={
                      bannerImg
                        ? {
                            backgroundImage: `linear-gradient(to top, rgba(15,22,35,0.96) 5%, rgba(15,22,35,0.28) 100%), url(${bannerImg})`,
                            backgroundSize: 'cover',
                            backgroundPosition: `50% ${bannerPosY}%`,
                          }
                        : { background: server.ui.bannerGradient }
                    }
                  >
                    {canDrag && (
                      <div
                        className="absolute top-2.5 left-2.5 p-1 rounded-lg bg-black/40 backdrop-blur-md border border-white/10 text-slate-300 opacity-0 group-hover:opacity-100 transition-opacity cursor-grab active:cursor-grabbing"
                        title="Drag to reorder server"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <GripVertical className="w-3.5 h-3.5" />
                      </div>
                    )}

                    <div className="flex items-center gap-3 min-w-0">
                      <ServerAvatar ui={server.ui} name={server.name} size="lg" />
                      <div className="min-w-0">
                        <h3 className="text-base font-bold text-white truncate drop-shadow-sm">
                          {server.name}
                        </h3>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          <span
                            className="text-[11px] font-medium px-2 py-0.5 rounded-md border backdrop-blur-sm"
                            style={{
                              backgroundColor: hexToRgba(server.ui.accentColor, 0.18),
                              borderColor: hexToRgba(server.ui.accentColor, 0.4),
                              color: server.ui.accentColor,
                            }}
                          >
                            {loaderLabel(server.loader)}
                            {server.mcVersion ? ` ${server.mcVersion}` : ''}
                          </span>
                          {server.autoStartOnBoot && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-white/10 text-slate-200 backdrop-blur-sm">
                              WoL Boot
                            </span>
                          )}
                          {server.ui.group && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-black/35 text-slate-200">
                              {server.ui.group}
                            </span>
                          )}
                          {server.remote && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/40 text-sky-200 flex items-center gap-1">
                              <Globe className="w-2.5 h-2.5" />
                              {server.remote.hostLabel}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <span
                      className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border backdrop-blur-sm flex items-center gap-1.5 shrink-0 ${colors.badge}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${colors.dot}`} />
                      {colors.label}
                    </span>
                  </div>

                  {/* Body */}
                  <div className="p-4 flex-1 flex flex-col gap-3.5">
                    {st && st.portConflicts.length > 0 && (
                      <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-amber-500/12 border border-amber-500/30 text-amber-200 text-xs">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                        <span className="truncate">
                          Port {st.portConflicts[0]!.port} conflict with {st.portConflicts[0]!.conflictWith}
                        </span>
                      </div>
                    )}

                    {/* Address & Port */}
                    <div className="flex items-center justify-between gap-2 bg-[#090d16]/70 border border-white/[0.06] rounded-xl px-3 py-2">
                      <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          Address • Port {st?.port ?? '—'}
                        </div>
                        <div className="text-xs font-mono text-slate-200 truncate">{displayAddr}</div>
                      </div>
                      <button
                        onClick={(e) => handleCopy(e, server.id, displayAddr)}
                        className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white transition-colors shrink-0"
                        title="Copy connection address"
                      >
                        {copiedId === server.id ? (
                          <AnimatedCheckmark size={14} color="#34d399" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    {/* Live Telemetry Row */}
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="bg-white/[0.025] rounded-xl py-2 px-2 border border-white/[0.04]">
                        <div className="text-[10px] text-slate-500">Players</div>
                        <div className="text-xs font-semibold text-slate-100 mt-0.5">
                          {st?.onlinePlayers.length ?? 0} / {st?.maxPlayers ?? 20}
                        </div>
                      </div>
                      <div className="bg-white/[0.025] rounded-xl py-2 px-2 border border-white/[0.04]">
                        <div className="text-[10px] text-slate-500">CPU</div>
                        <div className="text-xs font-semibold text-slate-100 mt-0.5">
                          {isRunning ? `${st?.cpuPercent.toFixed(1) ?? '0.0'}%` : '—'}
                        </div>
                      </div>
                      <div className="bg-white/[0.025] rounded-xl py-2 px-2 border border-white/[0.04]">
                        <div className="text-[10px] text-slate-500">Uptime</div>
                        <div className="text-xs font-semibold text-slate-100 mt-0.5 truncate">
                          {isRunning ? formatUptime(st?.uptimeSec ?? 0) : 'Offline'}
                        </div>
                      </div>
                    </div>

                    {/* RAM Bar */}
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-400">Memory</span>
                        <span className="text-slate-300 font-mono">
                          {isRunning ? `${st?.memoryMb ?? 0} MB` : '0 MB'} / {(maxRam / 1024).toFixed(1)} GB
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{
                            width: `${isRunning ? Math.max(3, ramPct) : 0}%`,
                            backgroundColor: server.ui.accentColor,
                          }}
                        />
                      </div>
                    </div>

                    {/* Quick Footer Actions */}
                    <div className="flex items-center justify-between pt-2 mt-auto border-t border-white/[0.06]">
                      <div className="flex items-center gap-1.5">
                        {(!server.remote || server.remote.permissions.includes('server.power')) ? (
                          !isRunning ? (
                            <button
                              disabled={busyId === server.id}
                              onClick={(e) => void handlePower(e, server.id, 'start')}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 flex items-center gap-1.5 transition-colors disabled:opacity-50"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              Start
                            </button>
                          ) : (
                            <button
                              disabled={busyId === server.id}
                              onClick={(e) => void handlePower(e, server.id, 'stop')}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center gap-1.5 transition-colors disabled:opacity-50"
                            >
                              <Square className="w-3 h-3 fill-current" />
                              Stop
                            </button>
                          )
                        ) : (
                          <span className="text-[11px] text-slate-500">Read-only access</span>
                        )}
                      </div>

                      <span className="text-xs font-medium text-slate-400 group-hover:text-white flex items-center gap-1 transition-colors">
                        Open Panel
                        <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
