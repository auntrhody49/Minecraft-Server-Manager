import { useEffect, useState } from 'react';
import type { BackupProfile, ScheduleTask, ServerProfile } from '@msm/shared';
import {
  CalendarClock,
  CheckCircle2,
  Play,
  Plus,
  Power,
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

export function SchedulesTab({ server }: SchedulesTabProps) {
  const systemInfo = useAppStore((s) => s.systemInfo);
  const scheduleTick = useAppStore((s) => s.scheduleTick[server.id] ?? 0);
  const refreshServers = useAppStore((s) => s.refreshServers);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const pushToast = useAppStore((s) => s.pushToast);

  const [tasks, setTasks] = useState<ScheduleTask[]>([]);
  const [showCreate, setShowCreate] = useState(false);

  // New task form
  const [name, setName] = useState('');
  const [cron, setCron] = useState('0 4 * * *');
  const [cronPreview, setCronPreview] = useState<{ valid: boolean; nextRunAt?: string; error?: string } | null>(null);
  const [action, setAction] = useState<ScheduleTask['action']>('backup');
  const [command, setCommand] = useState('say Scheduled announcement!');
  const [warningsStr, setWarningsStr] = useState('5, 1');
  const [backupProfile, setBackupProfile] = useState<BackupProfile>('worlds-configs');
  const [uploadToCloud, setUploadToCloud] = useState(true);
  const [onlyIfRunning, setOnlyIfRunning] = useState(false);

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
    if (!showCreate) return;
    const t = setTimeout(() => {
      void api.validateCron(cron).then(setCronPreview).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [cron, showCreate]);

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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const warningMinutes = warningsStr
      .split(',')
      .map((n) => parseInt(n.trim(), 10))
      .filter((n) => !Number.isNaN(n) && n > 0);

    try {
      await api.createSchedule(server.id, {
        name: name.trim() || `${action} schedule`,
        cron: cron.trim(),
        action,
        enabled: true,
        payload: {
          command: action === 'command' ? command : undefined,
          warningMinutes: action === 'restart' || action === 'stop' ? warningMinutes : undefined,
          backupProfile: action === 'backup' ? backupProfile : undefined,
          uploadToCloud: action === 'backup' ? uploadToCloud : undefined,
          onlyIfRunning,
        },
      });
      setShowCreate(false);
      setName('');
      await load();
      pushToast({ level: 'success', title: 'Scheduled Task Created' });
    } catch (err) {
      pushToast({ level: 'error', title: 'Create failed', message: (err as Error).message });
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
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-white">Recurring Schedules</h3>
          <p className="text-xs text-slate-400">
            Automate restarts with in-game warnings, scheduled local + Google Drive backups, or console commands.
          </p>
        </div>
        <button
          onClick={() => setShowCreate(true)}
          className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-1.5"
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
            <p>No recurring schedules configured for {server.name}.</p>
          </div>
        ) : (
          tasks.map((t) => (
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
                  <code className="text-[11px] px-2 py-0.5 rounded bg-[#090d16] text-slate-300 border border-white/[0.06]">
                    {t.cron}
                  </code>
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
                <div className="text-[11px] text-slate-400">
                  {t.nextRunAt ? `Next run: ${new Date(t.nextRunAt).toLocaleString()}` : 'Disabled'}
                  {t.lastRunAt ? ` • Last ran: ${new Date(t.lastRunAt).toLocaleString()}` : ''}
                </div>
                {t.lastError && <div className="text-[11px] text-rose-300">{t.lastError}</div>}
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
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Create Schedule Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="bg-[#0f1623] border border-white/10 rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">New Scheduled Task</h3>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">Task Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Nightly World Backup + Drive Sync"
                className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
              />
            </div>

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

            {action === 'backup' && (
              <div className="space-y-2.5 bg-[#090d16] border border-white/[0.06] rounded-xl p-3">
                <select
                  value={backupProfile}
                  onChange={(e) => setBackupProfile(e.target.value as BackupProfile)}
                  className="w-full bg-[#111827] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="worlds-configs">Worlds + Configs</option>
                  <option value="full">Full Server Snapshot</option>
                </select>
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={uploadToCloud}
                    onChange={(e) => setUploadToCloud(e.target.checked)}
                  />
                  Auto-upload to Google Drive (if configured)
                </label>
              </div>
            )}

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
                      Next run: {cronPreview.nextRunAt ? new Date(cronPreview.nextRunAt).toLocaleString() : 'Valid'}
                    </>
                  ) : (
                    <span>Invalid cron: {cronPreview.error}</span>
                  )}
                </div>
              )}
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={onlyIfRunning}
                onChange={(e) => setOnlyIfRunning(e.target.checked)}
              />
              Only run if the server is currently online
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 rounded-xl text-xs bg-white/[0.06] text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={cronPreview !== null && !cronPreview.valid}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 disabled:opacity-40"
                style={{ backgroundColor: accent }}
              >
                Create Schedule
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
