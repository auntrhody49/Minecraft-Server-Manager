import { useEffect, useMemo, useState } from 'react';
import {
  SERVER_PROPERTIES_MAP,
  type BackupRecord,
  type DashboardWidgetId,
  type DashboardWidgetLayout,
  type QuickCommand,
  type ScheduleTask,
  type ServerProfile,
  type ServerRuntimeState,
} from '@msm/shared';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Check,
  Cloud,
  Columns2,
  Cpu,
  Eye,
  EyeOff,
  FolderOpen,
  GripVertical,
  HardDrive,
  Info,
  LayoutDashboard,
  Maximize2,
  Play,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  UserMinus,
  Users,
  Zap,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  formatBytes,
  formatUptime,
  hexToRgba,
  loaderLabel,
  openPathInExplorer,
} from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { ConsoleView } from '../console/ConsoleView';
import { AnimatedCheckmark, useCompletedPulse } from '../ui/AnimatedCheckmark';
import { UnsavedChangesBar } from '../ui/UnsavedChangesBar';
import { SparklineChart } from './SparklineChart';

interface CustomizableDashboardProps {
  server: ServerProfile;
  state: ServerRuntimeState;
  onNavigateTab: (tab: ServerProfile['ui']['visibleTabs'][number]) => void;
}

const WIDGET_LABELS: Record<DashboardWidgetId, string> = {
  metrics: 'Live Performance & Telemetry',
  console: 'Mini Live Console',
  'quick-commands': 'Quick Command Buttons',
  'pinned-config': 'Pinned server.properties',
  players: 'Online Players',
  backups: 'Backup & Google Drive Health',
  schedules: 'Upcoming Scheduled Tasks',
  'server-info': 'Server Runtime Info',
};

export function CustomizableDashboard({
  server,
  state,
  onNavigateTab,
}: CustomizableDashboardProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const refreshServers = useAppStore((s) => s.refreshServers);
  const backupProgress = useAppStore((s) => s.backupProgress[server.id]);

  const [editLayout, setEditLayout] = useState(false);
  const [widgets, setWidgets] = useState<DashboardWidgetLayout[]>(server.ui.widgets);
  const [propsEntries, setPropsEntries] = useState<Record<string, string>>({});
  const [savedPropsEntries, setSavedPropsEntries] = useState<Record<string, string>>({});
  const [dirtyProps, setDirtyProps] = useState(false);
  const [savingProps, setSavingProps] = useState(false);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [schedules, setSchedules] = useState<ScheduleTask[]>([]);
  const [savingLayout, setSavingLayout] = useState(false);
  const [runningBackup, setRunningBackup] = useState(false);
  const [draggingWidgetId, setDraggingWidgetId] = useState<DashboardWidgetId | null>(null);
  const [overWidgetId, setOverWidgetId] = useState<DashboardWidgetId | null>(null);
  const layoutPulse = useCompletedPulse(1600);
  const pinnedPulse = useCompletedPulse(1600);

  const isRunning = state.status === 'running' || state.status === 'starting';
  const accent = server.ui.accentColor;
  const isRemote = Boolean(server.remote?.isRemote);
  const hasPerm = (perm: string) => !isRemote || (server.remote?.permissions.includes(perm as never) ?? false);

  useEffect(() => {
    setWidgets([...server.ui.widgets].sort((a, b) => a.order - b.order));
  }, [server.id, server.ui.widgets]);

  useEffect(() => {
    let active = true;
    if (hasPerm('server.config')) {
      void api.getProperties(server.id).then((res) => {
        if (active) {
          setPropsEntries(res.entries);
          setSavedPropsEntries(res.entries);
          setDirtyProps(false);
        }
      }).catch(() => {});
    }

    if (hasPerm('server.backups')) {
      void api.listBackups(server.id).then((res) => {
        if (active) setBackups(res.backups);
      }).catch(() => {});
    }

    if (hasPerm('server.schedules')) {
      void api.listSchedules(server.id).then((res) => {
        if (active) setSchedules(res.tasks);
      }).catch(() => {});
    }

    return () => {
      active = false;
    };
  }, [server.id, backupProgress?.phase, isRemote]);

  const sortedWidgets = useMemo(
    () => [...widgets].sort((a, b) => a.order - b.order),
    [widgets],
  );

  const moveWidget = (id: DashboardWidgetId, dir: -1 | 1) => {
    const list = [...sortedWidgets];
    const idx = list.findIndex((w) => w.id === id);
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    [list[idx], list[targetIdx]] = [list[targetIdx]!, list[idx]!];
    setWidgets(list.map((w, i) => ({ ...w, order: i })));
  };

  const toggleWidgetEnabled = (id: DashboardWidgetId) => {
    setWidgets((prev) => prev.map((w) => (w.id === id ? { ...w, enabled: !w.enabled } : w)));
  };

  const toggleWidgetSpan = (id: DashboardWidgetId) => {
    setWidgets((prev) =>
      prev.map((w) => (w.id === id ? { ...w, span: w.span === 2 ? 1 : 2 } : w)),
    );
  };

  const dropWidget = (targetId: DashboardWidgetId) => {
    if (!draggingWidgetId || draggingWidgetId === targetId) {
      setDraggingWidgetId(null);
      setOverWidgetId(null);
      return;
    }
    const list = [...sortedWidgets];
    const fromIdx = list.findIndex((w) => w.id === draggingWidgetId);
    const toIdx = list.findIndex((w) => w.id === targetId);
    if (fromIdx >= 0 && toIdx >= 0) {
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved!);
      setWidgets(list.map((w, i) => ({ ...w, order: i })));
    }
    setDraggingWidgetId(null);
    setOverWidgetId(null);
  };

  const saveLayout = async () => {
    setSavingLayout(true);
    try {
      await api.updateServerUi(server.id, { widgets });
      await refreshServers();
      layoutPulse.trigger();
      setEditLayout(false);
      pushToast({ level: 'success', title: 'Dashboard Layout Saved' });
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to save layout', message: (err as Error).message });
    } finally {
      setSavingLayout(false);
    }
  };

  const runQuickCommand = async (cmd: QuickCommand) => {
    if (cmd.confirm && !window.confirm(`Run "${cmd.command}" on ${server.name}?`)) return;
    try {
      await api.sendCommand(server.id, cmd.command);
      pushToast({ level: 'success', title: `Sent: ${cmd.label}`, message: cmd.command });
    } catch (err) {
      pushToast({ level: 'error', title: 'Command Failed', message: (err as Error).message });
    }
  };

  const savePinnedProps = async () => {
    setSavingProps(true);
    try {
      const subset: Record<string, string> = {};
      for (const k of server.ui.pinnedProperties) {
        if (propsEntries[k] !== undefined) subset[k] = propsEntries[k]!;
      }
      const saved = await api.saveProperties(server.id, { entries: subset });
      setPropsEntries(saved.entries);
      setSavedPropsEntries(saved.entries);
      setDirtyProps(false);
      pinnedPulse.trigger();
      pushToast({
        level: 'success',
        title: 'Pinned Properties Saved',
        message: 'Restart the server for most server.properties changes to apply.',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Save Failed', message: (err as Error).message });
    } finally {
      setSavingProps(false);
    }
  };

  const savedSortedWidgets = useMemo(
    () => [...server.ui.widgets].sort((a, b) => a.order - b.order),
    [server.ui.widgets],
  );
  const isLayoutDirty = useMemo(
    () => editLayout && JSON.stringify(sortedWidgets) !== JSON.stringify(savedSortedWidgets),
    [editLayout, sortedWidgets, savedSortedWidgets],
  );
  const isDashboardDirty = dirtyProps || isLayoutDirty;

  const handleSaveDashboard = async () => {
    if (dirtyProps) await savePinnedProps();
    if (isLayoutDirty) await saveLayout();
  };

  const handleRevertDashboard = () => {
    if (dirtyProps) {
      setPropsEntries({ ...savedPropsEntries });
      setDirtyProps(false);
    }
    if (editLayout) {
      setWidgets([...savedSortedWidgets]);
      setEditLayout(false);
    }
  };

  const triggerQuickBackup = async () => {
    setRunningBackup(true);
    try {
      await api.createBackup(server.id, { profile: server.backupSettings.defaultProfile });
    } catch (err) {
      pushToast({ level: 'error', title: 'Backup Failed', message: (err as Error).message });
    } finally {
      setRunningBackup(false);
    }
  };

  const renderWidgetBody = (id: DashboardWidgetId) => {
    switch (id) {
      case 'metrics': {
        const cpuSeries = state.metricsHistory.map((m) => m.cpuPercent);
        const memSeries = state.metricsHistory.map((m) => m.memoryMb);
        const maxRam = server.launch.maxRamMb || 4096;
        const ramPct = Math.min(100, Math.round((state.memoryMb / maxRam) * 100));

        return (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-[#090d16]/75 border border-white/[0.06] rounded-xl p-3.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5" style={{ color: accent }} />
                  CPU Usage
                </span>
                <span className="font-mono font-semibold text-slate-100">
                  {isRunning ? `${state.cpuPercent.toFixed(1)}%` : '0.0%'}
                </span>
              </div>
              <div className="mt-2">
                <SparklineChart values={cpuSeries} max={100} color={accent} />
              </div>
            </div>

            <div className="bg-[#090d16]/75 border border-white/[0.06] rounded-xl p-3.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5" style={{ color: accent }} />
                  Memory ({ramPct}%)
                </span>
                <span className="font-mono font-semibold text-slate-100">
                  {state.memoryMb} / {maxRam} MB
                </span>
              </div>
              <div className="mt-2">
                <SparklineChart values={memSeries} max={maxRam} color="#38bdf8" />
              </div>
            </div>

            <div className="bg-[#090d16]/75 border border-white/[0.06] rounded-xl p-3.5 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">Players Online</span>
                <span className="text-lg font-bold text-white">
                  {state.onlinePlayers.length}
                  <span className="text-xs font-normal text-slate-500"> / {state.maxPlayers}</span>
                </span>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                <span className="text-xs text-slate-400">Uptime</span>
                <span className="text-sm font-mono font-semibold text-slate-200">
                  {isRunning ? formatUptime(state.uptimeSec) : 'Offline'}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                <span className="text-xs text-slate-400">PID</span>
                <span className="text-xs font-mono text-slate-300">{state.pid ?? '—'}</span>
              </div>
            </div>
          </div>
        );
      }

      case 'console':
        return <ConsoleView serverId={server.id} accentColor={accent} compact isRunning={isRunning} />;

      case 'quick-commands':
        return (
          <div className="space-y-3">
            {server.ui.quickCommands.length === 0 ? (
              <p className="text-xs text-slate-500">No quick commands configured yet.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {server.ui.quickCommands.map((cmd) => (
                  <button
                    key={cmd.id}
                    disabled={!isRunning || !hasPerm('server.console')}
                    onClick={() => void runQuickCommand(cmd)}
                    title={cmd.command}
                    className="px-3 py-2 rounded-xl text-xs font-semibold border transition-all flex items-center gap-1.5 disabled:opacity-40 hover:brightness-110"
                    style={{
                      backgroundColor: hexToRgba(cmd.color || accent, 0.14),
                      borderColor: hexToRgba(cmd.color || accent, 0.35),
                      color: cmd.color || accent,
                    }}
                  >
                    <Zap className="w-3.5 h-3.5" />
                    {cmd.label}
                  </button>
                ))}
              </div>
            )}
            {hasPerm('server.customize') && (
              <button
                onClick={() => onNavigateTab('customize')}
                className="text-[11px] text-slate-400 hover:text-slate-200 underline underline-offset-4"
              >
                Customize buttons for {server.name} →
              </button>
            )}
          </div>
        );

      case 'pinned-config':
        return (
          <div className="space-y-3">
            {server.ui.pinnedProperties.length === 0 ? (
              <p className="text-xs text-slate-500">
                Pin your favorite <code className="text-slate-300">server.properties</code> settings from the Config or Customize UI tab.
              </p>
            ) : (
              <div className="space-y-2">
                {server.ui.pinnedProperties.map((key) => {
                  const meta = SERVER_PROPERTIES_MAP.get(key);
                  const val = propsEntries[key] ?? '';
                  return (
                    <div
                      key={key}
                      className="flex items-center justify-between gap-3 bg-[#090d16]/70 border border-white/[0.06] rounded-xl px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-200 truncate">
                          {meta?.label || key}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">{key}</div>
                      </div>
                      {meta?.type === 'boolean' ? (
                        <button
                          onClick={() => {
                            setPropsEntries((prev) => ({
                              ...prev,
                              [key]: val === 'true' ? 'false' : 'true',
                            }));
                            setDirtyProps(true);
                          }}
                          className={`w-10 h-5 rounded-full transition-colors p-0.5 ${
                            val === 'true' ? 'bg-emerald-500' : 'bg-slate-700'
                          }`}
                        >
                          <div
                            className={`w-4 h-4 rounded-full bg-white transition-transform ${
                              val === 'true' ? 'translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      ) : meta?.type === 'select' && meta.options ? (
                        <select
                          value={val}
                          onChange={(e) => {
                            setPropsEntries((prev) => ({ ...prev, [key]: e.target.value }));
                            setDirtyProps(true);
                          }}
                          className="bg-[#111827] border border-white/10 rounded-lg px-2 py-1 text-xs text-slate-200"
                        >
                          {meta.options.map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type={meta?.type === 'number' ? 'number' : 'text'}
                          value={val}
                          onChange={(e) => {
                            setPropsEntries((prev) => ({ ...prev, [key]: e.target.value }));
                            setDirtyProps(true);
                          }}
                          className="w-28 bg-[#111827] border border-white/10 rounded-lg px-2 py-1 text-xs font-mono text-slate-200 text-right"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {(dirtyProps || pinnedPulse.completed) && (
              <button
                onClick={() => void savePinnedProps()}
                className="w-full py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center justify-center gap-1.5"
                style={{ backgroundColor: accent }}
              >
                {pinnedPulse.completed ? (
                  <>
                    <AnimatedCheckmark size={14} color="#020617" />
                    Saved!
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" />
                    Save Pinned Changes
                  </>
                )}
              </button>
            )}
          </div>
        );

      case 'players':
        return (
          <div className="space-y-2.5">
            {state.onlinePlayers.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">
                {isRunning ? 'No players currently connected.' : 'Server is offline.'}
              </div>
            ) : (
              state.onlinePlayers.map((p) => (
                <div
                  key={p.name}
                  className="flex items-center justify-between bg-[#090d16]/70 border border-white/[0.06] rounded-xl px-3 py-2"
                >
                  <div className="flex items-center gap-2.5">
                    <div
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold uppercase"
                      style={{ backgroundColor: hexToRgba(accent, 0.2), color: accent }}
                    >
                      {p.name.slice(0, 2)}
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-slate-100">{p.name}</div>
                      <div className="text-[10px] text-slate-500">
                        Joined {new Date(p.joinedAt).toLocaleTimeString([], { hour12: false })}
                      </div>
                    </div>
                  </div>
                  {hasPerm('server.players') && (
                    <button
                      onClick={() =>
                        void api
                          .playerAction(server.id, { action: 'kick', target: p.name })
                          .catch((err) =>
                            pushToast({ level: 'error', title: 'Kick failed', message: (err as Error).message }),
                          )
                      }
                      className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                      title={`Kick ${p.name}`}
                    >
                      <UserMinus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
            {hasPerm('server.players') && (
              <button
                onClick={() => onNavigateTab('players')}
                className="text-[11px] text-slate-400 hover:text-slate-200 underline underline-offset-4"
              >
                Manage whitelist, ops &amp; bans →
              </button>
            )}
          </div>
        );

      case 'backups': {
        const latest = backups[0];
        return (
          <div className="space-y-3">
            {latest ? (
              <div className="bg-[#090d16]/70 border border-white/[0.06] rounded-xl p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    Latest Verified Backup
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {formatBytes(latest.sizeBytes)}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate">{latest.fileName}</div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
                  <span>{new Date(latest.createdAt).toLocaleString()}</span>
                  {latest.cloudSync.status === 'synced' && (
                    <span className="text-sky-300 flex items-center gap-1">
                      <Cloud className="w-3 h-3" /> Google Drive
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-500 py-2">No backups recorded yet for this server.</div>
            )}

            <div className="flex items-center gap-2">
              <button
                disabled={runningBackup}
                onClick={() => void triggerQuickBackup()}
                className="flex-1 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center justify-center gap-1.5 disabled:opacity-50"
                style={{ backgroundColor: accent }}
              >
                <Archive className="w-3.5 h-3.5" />
                {runningBackup ? 'Backing up...' : 'Backup Now'}
              </button>
              <button
                onClick={() => onNavigateTab('backups')}
                className="px-3 py-2 rounded-xl text-xs font-medium bg-white/[0.05] hover:bg-white/10 text-slate-200 border border-white/10"
              >
                All ({backups.length})
              </button>
            </div>
          </div>
        );
      }

      case 'schedules': {
        const activeTasks = schedules.filter((t) => t.enabled);
        return (
          <div className="space-y-2.5">
            {activeTasks.length === 0 ? (
              <div className="text-xs text-slate-500 py-2">No scheduled tasks active.</div>
            ) : (
              activeTasks.slice(0, 4).map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between bg-[#090d16]/70 border border-white/[0.06] rounded-xl px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100 truncate">{t.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {t.trigger === 'on-server-stop'
                        ? 'Triggers on server stop'
                        : `Next: ${t.nextRunAt ? new Date(t.nextRunAt).toLocaleString() : t.cron}`}
                    </div>
                  </div>
                  <button
                    onClick={() =>
                      void api
                        .runScheduleNow(server.id, t.id)
                        .then(() => pushToast({ level: 'info', title: `Triggered "${t.name}"` }))
                    }
                    className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/15 text-slate-300"
                    title="Run now"
                  >
                    <Play className="w-3 h-3 fill-current" />
                  </button>
                </div>
              ))
            )}
            <button
              onClick={() => onNavigateTab('schedules')}
              className="text-[11px] text-slate-400 hover:text-slate-200 underline underline-offset-4"
            >
              Manage schedules &amp; WoL auto-start →
            </button>
          </div>
        );
      }

      case 'server-info':
        return (
          <div className="space-y-2 text-xs">
            <div className="flex justify-between py-1 border-b border-white/[0.05]">
              <span className="text-slate-500">Loader</span>
              <span className="text-slate-200 font-medium">
                {loaderLabel(server.loader)} {server.mcVersion || ''}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-white/[0.05]">
              <span className="text-slate-500">Launch Mode</span>
              <span className="text-slate-200 font-mono">{server.launch.mode}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-white/[0.05] gap-4">
              <span className="text-slate-500 shrink-0">Java Runtime</span>
              <span className="text-slate-300 font-mono truncate" title={server.launch.javaPath}>
                {server.launch.javaPath}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-white/[0.05] gap-4">
              <span className="text-slate-500 shrink-0">Directory</span>
              <span className="text-slate-300 font-mono truncate" title={server.path}>
                {server.path}
              </span>
            </div>
            {!isRemote && (
              <button
                onClick={() =>
                  void openPathInExplorer(server.path).then((err) => {
                    if (err) pushToast({ level: 'warning', title: err });
                  })
                }
                className="w-full mt-2 py-2 rounded-xl bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 font-medium flex items-center justify-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Open Folder in Explorer
              </button>
            )}
          </div>
        );
    }
  };

  const widgetIcon = (id: DashboardWidgetId) => {
    switch (id) {
      case 'metrics':
        return <Cpu className="w-4 h-4" style={{ color: accent }} />;
      case 'console':
        return <Terminal className="w-4 h-4" style={{ color: accent }} />;
      case 'quick-commands':
        return <Zap className="w-4 h-4" style={{ color: accent }} />;
      case 'pinned-config':
        return <SlidersHorizontal className="w-4 h-4" style={{ color: accent }} />;
      case 'players':
        return <Users className="w-4 h-4" style={{ color: accent }} />;
      case 'backups':
        return <Archive className="w-4 h-4" style={{ color: accent }} />;
      case 'schedules':
        return <CalendarClock className="w-4 h-4" style={{ color: accent }} />;
      case 'server-info':
        return <Info className="w-4 h-4" style={{ color: accent }} />;
    }
  };

  const widgetPermOk = (id: DashboardWidgetId): boolean => {
    if (!isRemote) return true;
    switch (id) {
      case 'console':
        return hasPerm('server.console');
      case 'quick-commands':
        return hasPerm('server.console');
      case 'pinned-config':
        return hasPerm('server.config');
      case 'backups':
        return hasPerm('server.backups');
      case 'schedules':
        return hasPerm('server.schedules');
      default:
        return true;
    }
  };

  const displayedWidgets = (editLayout
    ? sortedWidgets
    : sortedWidgets.filter((w) => w.enabled)
  ).filter((w) => widgetPermOk(w.id));

  return (
    <div className="space-y-4 pb-20">
      {/* Dashboard Toolbar */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <LayoutDashboard className="w-4 h-4" style={{ color: accent }} />
          <span>Custom dashboard for <strong className="text-slate-200">{server.name}</strong></span>
        </div>

        <div className="flex items-center gap-2">
          {editLayout ? (
            <>
              <button
                onClick={() => {
                  setWidgets([...server.ui.widgets].sort((a, b) => a.order - b.order));
                  setEditLayout(false);
                }}
                className="px-3 py-1.5 rounded-lg text-xs text-slate-300 bg-white/[0.05] hover:bg-white/10 border border-white/10"
              >
                Cancel
              </button>
              <button
                disabled={savingLayout}
                onClick={() => void saveLayout()}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-950 flex items-center gap-1.5"
                style={{ backgroundColor: accent }}
              >
                <Check className="w-3.5 h-3.5" />
                {savingLayout ? 'Saving...' : 'Save Layout'}
              </button>
            </>
          ) : (
            hasPerm('server.customize') && (
              <>
                <button
                  onClick={() => setEditLayout(true)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.04] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  Edit Widgets
                </button>
                <button
                  onClick={() => onNavigateTab('customize')}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-1.5"
                  style={{
                    backgroundColor: hexToRgba(accent, 0.12),
                    borderColor: hexToRgba(accent, 0.32),
                    color: accent,
                  }}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Customize Theme
                </button>
              </>
            )
          )}
        </div>
      </div>

      {/* Widgets Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {displayedWidgets.map((w, idx) => {
          const isDragging = draggingWidgetId === w.id;
          const isOver = overWidgetId === w.id && draggingWidgetId !== null && draggingWidgetId !== w.id;

          return (
          <div
            key={w.id}
            draggable={editLayout}
            onDragStart={(e) => {
              if (!editLayout) return;
              setDraggingWidgetId(w.id);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', w.id);
            }}
            onDragOver={(e) => {
              if (!editLayout || !draggingWidgetId) return;
              e.preventDefault();
              if (overWidgetId !== w.id) setOverWidgetId(w.id);
            }}
            onDragLeave={() => {
              if (overWidgetId === w.id) setOverWidgetId(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              dropWidget(w.id);
            }}
            onDragEnd={() => {
              setDraggingWidgetId(null);
              setOverWidgetId(null);
            }}
            className={`${w.span === 2 ? 'lg:col-span-2' : 'lg:col-span-1'} ${
              !w.enabled ? 'opacity-45 border-dashed' : ''
            } ${
              isDragging
                ? 'msm-drag-lifted'
                : isOver
                  ? 'msm-drag-target'
                  : ''
            } msm-card border border-white/[0.08] p-4 flex flex-col gap-3 transition-all`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                {editLayout && (
                  <GripVertical className="w-3.5 h-3.5 text-slate-500 cursor-grab active:cursor-grabbing" />
                )}
                {widgetIcon(w.id)}
                <span>{WIDGET_LABELS[w.id]}</span>
              </div>

              {editLayout && (
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => moveWidget(w.id, -1)}
                    disabled={idx === 0}
                    className="p-1 rounded bg-white/[0.06] hover:bg-white/15 text-slate-300 disabled:opacity-30"
                    title="Move up"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => moveWidget(w.id, 1)}
                    disabled={idx === displayedWidgets.length - 1}
                    className="p-1 rounded bg-white/[0.06] hover:bg-white/15 text-slate-300 disabled:opacity-30"
                    title="Move down"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => toggleWidgetSpan(w.id)}
                    className="px-2 py-1 rounded text-[11px] bg-white/[0.06] hover:bg-white/15 text-slate-200 flex items-center gap-1"
                    title="Toggle half / full width"
                  >
                    <Maximize2 className="w-3 h-3" />
                    {w.span === 2 ? 'Full' : 'Half'}
                  </button>
                  <button
                    onClick={() => toggleWidgetEnabled(w.id)}
                    className={`p-1 rounded ${
                      w.enabled
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/15 text-rose-300'
                    }`}
                    title={w.enabled ? 'Hide widget' : 'Show widget'}
                  >
                    {w.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  </button>
                </div>
              )}
            </div>

            {w.enabled && renderWidgetBody(w.id)}
          </div>
          );
        })}
      </div>

      <UnsavedChangesBar
        dirty={isDashboardDirty}
        saving={savingLayout || savingProps}
        saved={layoutPulse.completed || pinnedPulse.completed}
        accentColor={accent}
        saveLabel={isLayoutDirty && !dirtyProps ? 'Save Layout' : 'Save Changes'}
        onSave={handleSaveDashboard}
        onRevert={handleRevertDashboard}
      />
    </div>
  );
}
