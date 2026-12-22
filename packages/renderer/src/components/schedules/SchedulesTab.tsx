import { useEffect, useState } from 'react';
import type {
  BackupProfile,
  OnStopBackupConditions,
  ScheduleTask,
  ScheduleTriggerType,
  ServerProfile,
} from '@msm/shared';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Pencil,
  Play,
  Plus,
  Power,
  PowerOff,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAppStore } from '../../stores/useAppStore';

interface SchedulesTabProps {
  server: ServerProfile;
}

const CRON_PRESETS = [
  { label: 'Daily 4:00 AM', cron: '0 4 * * *' },
  { label: 'Every 6 Hours', cron: '0 */6 * * *' },
  { label: 'Every 2 Hours', cron: '0 */2 * * *' },
  { label: 'Weekly Sun 3:00 AM', cron: '0 3 * * 0' },
  { label: 'Every 30 Minutes', cron: '*/30 * * * *' },
];

function summarizeOnStopConditions(cond?: OnStopBackupConditions): string[] {
  const c = cond ?? {};
  const parts: string[] = [];
  if (c.skipOnRestart ?? true) parts.push('Skip on restart');
  else parts.push('Includes restarts');
  if (c.skipOnCrash) parts.push('Skip on crash');
  if (typeof c.minUptimeMinutes === 'number' && c.minUptimeMinutes > 0) {
    parts.push(`Min uptime ${c.minUptimeMinutes}m`);
  }
  if (typeof c.maxUptimeMinutes === 'number' && c.maxUptimeMinutes > 0) {
    parts.push(`Max uptime < ${c.maxUptimeMinutes}m`);
  }
  if (c.onlyIfPlayersJoined) parts.push('Only if players joined');
  if (typeof c.cooldownMinutes === 'number' && c.cooldownMinutes > 0) {
    parts.push(`Cooldown ${c.cooldownMinutes}m`);
  }
  return parts;
}

function parseOptionalPositiveNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.round(parsed * 100) / 100;
}

export function SchedulesTab({ server }: SchedulesTabProps) {
  const systemInfo = useAppStore((s) => s.systemInfo);
  const scheduleTick = useAppStore((s) => s.scheduleTick[server.id] ?? 0);
  const refreshServers = useAppStore((s) => s.refreshServers);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const pushToast = useAppStore((s) => s.pushToast);

  const [tasks, setTasks] = useState<ScheduleTask[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);

  // Create / Edit task form state
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<ScheduleTriggerType>('cron');
  const [cron, setCron] = useState('0 4 * * *');
  const [cronPreview, setCronPreview] = useState<{
    valid: boolean;
    nextRunAt?: string;
    error?: string;
  } | null>(null);
  const [action, setAction] = useState<ScheduleTask['action']>('backup');
  const [command, setCommand] = useState('say Scheduled announcement!');
  const [warningsStr, setWarningsStr] = useState('5, 1');
  const [backupProfile, setBackupProfile] = useState<BackupProfile>('worlds-configs');
  const [uploadToCloud, setUploadToCloud] = useState(true);
  const [onlyIfRunning, setOnlyIfRunning] = useState(false);

  // On-server-stop backup customizations
  const [skipOnRestart, setSkipOnRestart] = useState(true);
  const [skipOnCrash, setSkipOnCrash] = useState(false);
  const [onlyIfPlayersJoined, setOnlyIfPlayersJoined] = useState(false);
  const [minUptimeStr, setMinUptimeStr] = useState('');
  const [maxUptimeStr, setMaxUptimeStr] = useState('');
  const [cooldownStr, setCooldownStr] = useState('');

  const accent = server.ui.accentColor;

  const load = async () => {
    try {
      const res = await api.listSchedules(server.id);
      setTasks(res.tasks);
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to load schedules', message: (err as Error).message });
    }
  };

  useEffect(() => {
    void load();
  }, [server.id, scheduleTick]);

  useEffect(() => {
    if (!showModal || trigger !== 'cron') {
      setCronPreview(null);
      return;
    }
    const t = setTimeout(() => {
      void api.validateCron(cron).then(setCronPreview).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [cron, showModal, trigger]);

  const openCreateModal = () => {
    setEditingTaskId(null);
    setName('');
    setTrigger('cron');
    setCron('0 4 * * *');
    setAction('backup');
    setCommand('say Scheduled announcement!');
    setWarningsStr('5, 1');
    setBackupProfile(server.backupSettings.defaultProfile);
    setUploadToCloud(server.backupSettings.autoUploadToCloud);
    setOnlyIfRunning(false);
    setSkipOnRestart(true);
    setSkipOnCrash(false);
    setOnlyIfPlayersJoined(false);
    setMinUptimeStr('');
    setMaxUptimeStr('');
    setCooldownStr('');
    setShowModal(true);
  };

  const openEditModal = (task: ScheduleTask) => {
    const taskTrigger: ScheduleTriggerType =
      task.trigger === 'on-server-stop' ? 'on-server-stop' : 'cron';
    const onStop = task.payload.onStop ?? {};

    setEditingTaskId(task.id);
    setName(task.name);
    setTrigger(taskTrigger);
    setCron(task.cron || '0 4 * * *');
    setAction(taskTrigger === 'on-server-stop' ? 'backup' : task.action);
    setCommand(task.payload.command || 'say Scheduled announcement!');
    setWarningsStr((task.payload.warningMinutes ?? [5, 1]).join(', '));
    setBackupProfile(task.payload.backupProfile ?? server.backupSettings.defaultProfile);
    setUploadToCloud(task.payload.uploadToCloud ?? false);
    setOnlyIfRunning(Boolean(task.payload.onlyIfRunning));
    setSkipOnRestart(onStop.skipOnRestart ?? true);
    setSkipOnCrash(Boolean(onStop.skipOnCrash));
    setOnlyIfPlayersJoined(Boolean(onStop.onlyIfPlayersJoined));
    setMinUptimeStr(
      typeof onStop.minUptimeMinutes === 'number' && onStop.minUptimeMinutes > 0
        ? String(onStop.minUptimeMinutes)
        : '',
    );
    setMaxUptimeStr(
      typeof onStop.maxUptimeMinutes === 'number' && onStop.maxUptimeMinutes > 0
        ? String(onStop.maxUptimeMinutes)
        : '',
    );
    setCooldownStr(
      typeof onStop.cooldownMinutes === 'number' && onStop.cooldownMinutes > 0
        ? String(onStop.cooldownMinutes)
        : '',
    );
    setShowModal(true);
  };

  const toggleBootAutoStart = async () => {
    try {
      await api.updateServer(server.id, { autoStartOnBoot: !server.autoStartOnBoot });
      await refreshServers();
      pushToast({
        level: 'success',
        title: !server.autoStartOnBoot ? 'WoL Boot Auto-Start Enabled' : 'WoL Boot Auto-Start Disabled',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Update failed', message: (err as Error).message });
    }
  };

  const minUptimeNum = parseOptionalPositiveNumber(minUptimeStr);
  const maxUptimeNum = parseOptionalPositiveNumber(maxUptimeStr);
  const cooldownNum = parseOptionalPositiveNumber(cooldownStr);
  const invalidUptimeRange =
    trigger === 'on-server-stop' &&
    minUptimeNum !== undefined &&
    maxUptimeNum !== undefined &&
    minUptimeNum >= maxUptimeNum;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (invalidUptimeRange) return;

    const warningMinutes = warningsStr
      .split(',')
      .map((n) => parseInt(n.trim(), 10))
      .filter((n) => !Number.isNaN(n) && n > 0);

    const effectiveAction: ScheduleTask['action'] =
      trigger === 'on-server-stop' ? 'backup' : action;

    const onStopPayload: OnStopBackupConditions | undefined =
      trigger === 'on-server-stop'
        ? {
            skipOnRestart,
            skipOnCrash,
            onlyIfPlayersJoined,
            minUptimeMinutes: minUptimeNum,
            maxUptimeMinutes: maxUptimeNum,
            cooldownMinutes: cooldownNum,
          }
        : undefined;

    const taskData: Partial<ScheduleTask> = {
      name:
        name.trim() ||
        (trigger === 'on-server-stop' ? 'Backup on Server Stop' : `${effectiveAction} schedule`),
      trigger,
      cron: trigger === 'cron' ? cron.trim() : '',
      action: effectiveAction,
      payload: {
        command: effectiveAction === 'command' ? command : undefined,
        warningMinutes:
          effectiveAction === 'restart' || effectiveAction === 'stop' ? warningMinutes : undefined,
        backupProfile: effectiveAction === 'backup' ? backupProfile : undefined,
        uploadToCloud: effectiveAction === 'backup' ? uploadToCloud : undefined,
        onlyIfRunning: trigger === 'cron' ? onlyIfRunning : false,
        onStop: onStopPayload,
      },
    };

    try {
      if (editingTaskId) {
        await api.updateSchedule(server.id, editingTaskId, taskData);
        pushToast({ level: 'success', title: 'Scheduled Task Updated' });
      } else {
        await api.createSchedule(server.id, { ...taskData, enabled: true });
        pushToast({ level: 'success', title: 'Scheduled Task Created' });
      }
      setShowModal(false);
      setEditingTaskId(null);
      await load();
    } catch (err) {
      pushToast({
        level: 'error',
        title: editingTaskId ? 'Update failed' : 'Create failed',
        message: (err as Error).message,
      });
    }
  };

  const handleToggleTask = async (task: ScheduleTask) => {
    await api.updateSchedule(server.id, task.id, { enabled: !task.enabled });
    await load();
  };

  const handleDelete = async (task: ScheduleTask) => {
    if (!window.confirm(`Delete schedule "${task.name}"?`)) return;
    await api.deleteSchedule(server.id, task.id);
    await load();
  };

  return (
    <div className="space-y-5">
      {/* Wake-on-LAN / Pre-Login Boot Auto-Start Card (Local Host Only) */}
      {!server.remote && (
        <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 max-w-2xl">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <Power className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-white flex items-center gap-2">
                Wake-on-LAN / Pre-Login Boot Auto-Start
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full border ${
                    systemInfo?.bootService.installed
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  }`}
                >
                  {systemInfo?.bootService.installed ? 'Boot Service Installed' : 'Boot Service Not Installed'}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Starts <strong>{server.name}</strong> automatically as soon as your PC powers on (even via WoL before you log into Windows),
                replacing manual Windows Task Scheduler entries.
              </p>
              {!systemInfo?.bootService.installed && (
                <button
                  onClick={() => setActiveView({ kind: 'settings' })}
                  className="text-xs text-amber-300 hover:text-amber-200 underline underline-offset-4 mt-1.5"
                >
                  Install Pre-Login Boot Service in App Settings →
                </button>
              )}
            </div>
          </div>

          <button
            onClick={() => void toggleBootAutoStart()}
            className={`px-4 py-2 rounded-xl text-xs font-semibold border transition-colors ${
              server.autoStartOnBoot
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/10'
            }`}
          >
            {server.autoStartOnBoot ? 'Enabled on PC Boot ✓' : 'Enable Boot Auto-Start'}
          </button>
        </div>
      )}

      {/* Scheduled Tasks Header */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white">Schedules &amp; Automated Backups</h3>
          <p className="text-xs text-slate-400">
            Automate recurring cron tasks or trigger safe backups automatically whenever this server stops.
          </p>
        </div>
        <button
          onClick={openCreateModal}
          className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-1.5 shrink-0"
          style={{ backgroundColor: accent }}
        >
          <Plus className="w-4 h-4" />
          New Schedule
        </button>
      </div>

      {/* Task List */}
      <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl overflow-hidden divide-y divide-white/[0.05]">
        {tasks.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500 space-y-2">
            <CalendarClock className="w-8 h-8 text-slate-600 mx-auto" />
            <p>No scheduled or on-stop tasks configured for {server.name}.</p>
          </div>
        ) : (
          tasks.map((t) => {
            const isOnStop = t.trigger === 'on-server-stop';
            const ruleTags = isOnStop ? summarizeOnStopConditions(t.payload.onStop) : [];

            return (
              <div
                key={t.id}
                className={`p-4 flex flex-wrap items-center justify-between gap-4 ${
                  !t.enabled ? 'opacity-55' : ''
                }`}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-white">{t.name}</span>
                    <span className="text-[10px] uppercase font-semibold px-2 py-0.5 rounded bg-white/[0.08] text-slate-200">
                      {t.action}
                    </span>
                    {isOnStop ? (
                      <span className="text-[10px] uppercase font-semibold px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 flex items-center gap-1">
                        <PowerOff className="w-3 h-3" />
                        On Server Stop
                      </span>
                    ) : (
                      <code className="text-[11px] px-2 py-0.5 rounded bg-[#090d16] text-slate-300 border border-white/[0.06]">
                        {t.cron}
                      </code>
                    )}
                    {t.lastStatus && (
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded ${
                          t.lastStatus === 'ok'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : t.lastStatus === 'skipped'
                              ? 'bg-slate-500/20 text-slate-300'
                              : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        Last: {t.lastStatus}
                      </span>
                    )}
                  </div>

                  {isOnStop && ruleTags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {ruleTags.map((tag) => (
                        <span
                          key={tag}
                          className="text-[10px] px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.07] text-slate-300"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="text-[11px] text-slate-400">
                    {!t.enabled
                      ? 'Disabled'
                      : isOnStop
                        ? 'Triggers automatically when server stops'
                        : t.nextRunAt
                          ? `Next run: ${new Date(t.nextRunAt).toLocaleString()}`
                          : 'Active'}
                    {t.lastRunAt ? ` • Last ran: ${new Date(t.lastRunAt).toLocaleString()}` : ''}
                  </div>
                  {t.lastError && (
                    <div
                      className={`text-[11px] ${
                        t.lastStatus === 'skipped' ? 'text-slate-400' : 'text-rose-300'
                      }`}
                    >
                      {t.lastError}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() =>
                      void api
                        .runScheduleNow(server.id, t.id)
                        .then(() => pushToast({ level: 'info', title: `Triggered "${t.name}"` }))
                    }
                    className="px-2.5 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    Run Now
                  </button>
                  <button
                    onClick={() => openEditModal(t)}
                    className="p-1.5 rounded-lg bg-white/[0.04] hover:bg-white/10 border border-white/[0.08] text-slate-300 hover:text-white"
                    title="Edit schedule"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => void handleToggleTask(t)}
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors ${
                      t.enabled ? 'bg-emerald-500' : 'bg-slate-700'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white transition-transform ${
                        t.enabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                  <button
                    onClick={() => void handleDelete(t)}
                    className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-300"
                    title="Delete schedule"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Create / Edit Schedule Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="bg-[#0f1623] border border-white/10 rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">
                {editingTaskId ? 'Edit Scheduled Task' : 'New Scheduled Task'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">Task Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  trigger === 'on-server-stop'
                    ? 'e.g. Auto-Backup on Stop'
                    : 'e.g. Nightly World Backup + Drive Sync'
                }
                className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
              />
            </div>

            {/* Trigger Mode Switcher */}
            <div>
              <label className="block text-xs text-slate-300 mb-1.5">Trigger</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTrigger('cron')}
                  className={`px-3 py-2 rounded-xl text-xs font-semibold border flex items-center justify-center gap-1.5 transition-colors ${
                    trigger === 'cron'
                      ? 'bg-white/12 border-white/30 text-white'
                      : 'bg-[#090d16] border-white/10 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  Time Schedule (Cron)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTrigger('on-server-stop');
                    setAction('backup');
                  }}
                  className={`px-3 py-2 rounded-xl text-xs font-semibold border flex items-center justify-center gap-1.5 transition-colors ${
                    trigger === 'on-server-stop'
                      ? 'bg-sky-500/20 border-sky-400/45 text-sky-200'
                      : 'bg-[#090d16] border-white/10 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <PowerOff className="w-3.5 h-3.5" />
                  On Server Stop
                </button>
              </div>
            </div>

            {trigger === 'cron' && (
              <div>
                <label className="block text-xs text-slate-300 mb-1">Action</label>
                <select
                  value={action}
                  onChange={(e) => setAction(e.target.value as ScheduleTask['action'])}
                  className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                >
                  <option value="backup">Create Safe Backup (+ optional Google Drive upload)</option>
                  <option value="restart">Timed Server Restart (with chat countdown)</option>
                  <option value="command">Send Console Command</option>
                  <option value="start">Start Server</option>
                  <option value="stop">Stop Server</option>
                </select>
              </div>
            )}

            {(action === 'backup' || trigger === 'on-server-stop') && (
              <div className="space-y-2.5 bg-[#090d16] border border-white/[0.06] rounded-xl p-3">
                <div className="text-[11px] font-semibold text-slate-300">Backup Profile</div>
                <select
                  value={backupProfile}
                  onChange={(e) => setBackupProfile(e.target.value as BackupProfile)}
                  className="w-full bg-[#111827] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="worlds-configs">Worlds + Configs</option>
                  <option value="full">Full Server Snapshot</option>
                </select>
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={uploadToCloud}
                    onChange={(e) => setUploadToCloud(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  Auto-upload to Google Drive (if configured)
                </label>
              </div>
            )}

            {trigger === 'on-server-stop' ? (
              <div className="space-y-3 bg-[#090d16] border border-sky-500/20 rounded-xl p-3.5">
                <div>
                  <div className="text-xs font-semibold text-sky-200">On-Stop Backup Rules</div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Runs automatically after the server finishes shutting down and flushes world files to disk.
                  </p>
                </div>

                <div className="space-y-2">
                  <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={skipOnRestart}
                      onChange={(e) => setSkipOnRestart(e.target.checked)}
                      className="mt-0.5 accent-emerald-500"
                    />
                    <div>
                      <div className="font-medium">Skip backup on Restart</div>
                      <div className="text-[11px] text-slate-500">
                        Only backs up on a full stop; skips manual, scheduled, and crash auto-restarts.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={skipOnCrash}
                      onChange={(e) => setSkipOnCrash(e.target.checked)}
                      className="mt-0.5 accent-emerald-500"
                    />
                    <div>
                      <div className="font-medium">Skip backup if server crashed</div>
                      <div className="text-[11px] text-slate-500">
                        Avoids backing up after an unexpected non-zero exit crash.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyIfPlayersJoined}
                      onChange={(e) => setOnlyIfPlayersJoined(e.target.checked)}
                      className="mt-0.5 accent-emerald-500"
                    />
                    <div>
                      <div className="font-medium">Only backup if players joined</div>
                      <div className="text-[11px] text-slate-500">
                        Skips backup if nobody connected during that server session.
                      </div>
                    </div>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-white/[0.06]">
                  <div>
                    <label className="block text-[11px] text-slate-300 mb-1">
                      Min Uptime (min)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={minUptimeStr}
                      onChange={(e) => setMinUptimeStr(e.target.value)}
                      placeholder="No min"
                      className="w-full bg-[#111827] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white"
                    />
                    <div className="text-[10px] text-slate-500 mt-0.5">Skip if ran less</div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-300 mb-1">
                      Max Uptime (min)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={maxUptimeStr}
                      onChange={(e) => setMaxUptimeStr(e.target.value)}
                      placeholder="No limit"
                      className="w-full bg-[#111827] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white"
                    />
                    <div className="text-[10px] text-slate-500 mt-0.5">Only if under X min</div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-300 mb-1">
                      Cooldown (min)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={cooldownStr}
                      onChange={(e) => setCooldownStr(e.target.value)}
                      placeholder="None"
                      className="w-full bg-[#111827] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white"
                    />
                    <div className="text-[10px] text-slate-500 mt-0.5">Min gap between runs</div>
                  </div>
                </div>

                {invalidUptimeRange && (
                  <div className="text-[11px] text-rose-400">
                    Min Uptime must be smaller than Max Uptime.
                  </div>
                )}
              </div>
            ) : (
              <>
                {(action === 'restart' || action === 'stop') && (
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      In-game warning countdowns (minutes, comma-separated)
                    </label>
                    <input
                      value={warningsStr}
                      onChange={(e) => setWarningsStr(e.target.value)}
                      placeholder="10, 5, 1"
                      className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
                    />
                  </div>
                )}

                {action === 'command' && (
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Console Command</label>
                    <input
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                      placeholder="save-all"
                      className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs text-slate-300 mb-1">Schedule (Cron Expression)</label>
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {CRON_PRESETS.map((p) => (
                      <button
                        type="button"
                        key={p.cron}
                        onClick={() => setCron(p.cron)}
                        className={`px-2 py-1 rounded-md text-[11px] border ${
                          cron === p.cron
                            ? 'bg-white/15 border-white/30 text-white'
                            : 'bg-[#090d16] border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <input
                    value={cron}
                    onChange={(e) => setCron(e.target.value)}
                    className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                  {cronPreview && (
                    <div
                      className={`text-[11px] mt-1.5 flex items-center gap-1.5 ${
                        cronPreview.valid ? 'text-emerald-300' : 'text-rose-400'
                      }`}
                    >
                      {cronPreview.valid ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Next run:{' '}
                          {cronPreview.nextRunAt
                            ? new Date(cronPreview.nextRunAt).toLocaleString()
                            : 'Valid'}
                        </>
                      ) : (
                        <span>Invalid cron: {cronPreview.error}</span>
                      )}
                    </div>
                  )}
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyIfRunning}
                    onChange={(e) => setOnlyIfRunning(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  Only run if the server is currently online
                </label>
              </>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/10 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  invalidUptimeRange ||
                  (trigger === 'cron' && cronPreview !== null && !cronPreview.valid)
                }
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 disabled:opacity-40"
                style={{ backgroundColor: accent }}
              >
                {editingTaskId ? 'Save Changes' : 'Create Schedule'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
