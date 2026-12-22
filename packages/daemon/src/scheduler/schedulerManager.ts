import { Cron } from 'croner';
import type { ScheduleTask } from '@msm/shared';
import type { BackupManager } from '../backups/backupManager.js';
import type { DataStore } from '../config/store.js';
import type { ProcessManager, ServerStopEvent } from '../servers/processManager.js';
import type { WsHub } from '../ws/hub.js';

/**
 * Pure evaluator for event-triggered `on-server-stop` backup conditions.
 */
export function evaluateOnStopConditions(
  task: ScheduleTask,
  event: ServerStopEvent,
  nowMs = Date.now(),
): { shouldRun: boolean; skipReason?: string } {
  const cond = task.payload.onStop ?? {};
  const skipOnRestart = cond.skipOnRestart ?? true;

  if (skipOnRestart && event.isRestart) {
    return { shouldRun: false, skipReason: 'Skipped (server restart)' };
  }

  if (cond.skipOnCrash && event.isCrash) {
    return { shouldRun: false, skipReason: 'Skipped (server crashed)' };
  }

  const uptimeMin = event.uptimeSec / 60;
  if (
    typeof cond.minUptimeMinutes === 'number' &&
    cond.minUptimeMinutes > 0 &&
    uptimeMin < cond.minUptimeMinutes
  ) {
    return {
      shouldRun: false,
      skipReason: `Skipped (uptime ${uptimeMin.toFixed(1)}m < ${cond.minUptimeMinutes}m minimum)`,
    };
  }

  if (
    typeof cond.maxUptimeMinutes === 'number' &&
    cond.maxUptimeMinutes > 0 &&
    uptimeMin >= cond.maxUptimeMinutes
  ) {
    return {
      shouldRun: false,
      skipReason: `Skipped (uptime ${uptimeMin.toFixed(1)}m >= ${cond.maxUptimeMinutes}m limit)`,
    };
  }

  if (cond.onlyIfPlayersJoined && !event.hadPlayers) {
    return { shouldRun: false, skipReason: 'Skipped (no players joined during session)' };
  }

  if (
    typeof cond.cooldownMinutes === 'number' &&
    cond.cooldownMinutes > 0 &&
    task.lastRunAt &&
    task.lastStatus === 'ok'
  ) {
    const lastMs = new Date(task.lastRunAt).getTime();
    if (!Number.isNaN(lastMs)) {
      const elapsedMin = (nowMs - lastMs) / 60000;
      if (elapsedMin >= 0 && elapsedMin < cond.cooldownMinutes) {
        const remaining = Math.max(1, Math.ceil(cond.cooldownMinutes - elapsedMin));
        return {
          shouldRun: false,
          skipReason: `Skipped (cooldown active — ${remaining}m remaining)`,
        };
      }
    }
  }

  return { shouldRun: true };
}

export class SchedulerManager {
  private readonly jobs = new Map<string, Cron>();
  private unsubscribeStop: (() => void) | null = null;
  private active = false;

  constructor(
    private readonly store: DataStore,
    private readonly processManager: ProcessManager,
    private readonly backupManager: BackupManager,
    private readonly wsHub: WsHub,
  ) {}

  startAll(): void {
    this.active = true;
    if (!this.unsubscribeStop) {
      this.unsubscribeStop = this.processManager.onServerStopped((event) =>
        this.handleServerStopped(event),
      );
    }
    this.reloadAll();
  }

  stopAll(): void {
    this.active = false;
    if (this.unsubscribeStop) {
      this.unsubscribeStop();
      this.unsubscribeStop = null;
    }
    this.clearCronJobs();
  }

  private clearCronJobs(): void {
    for (const job of this.jobs.values()) {
      job.stop();
    }
    this.jobs.clear();
  }

  reloadAll(): void {
    this.clearCronJobs();
    for (const task of this.store.getSchedules()) {
      if (task.enabled && (task.trigger ?? 'cron') === 'cron') {
        this.registerTask(task);
      }
    }
  }

  private registerTask(task: ScheduleTask): void {
    if (!task.cron?.trim()) return;
    try {
      const job = new Cron(task.cron, { protect: true }, () => {
        void this.executeTask(task.id);
      });
      this.jobs.set(task.id, job);
      const next = job.nextRun();
      if (next) {
        task.nextRunAt = next.toISOString();
        this.store.upsertSchedule(task);
      }
    } catch (err) {
      console.error(`[scheduler] Invalid cron "${task.cron}" for task "${task.name}":`, err);
    }
  }

  validateCron(expr: string): { valid: boolean; nextRunAt?: string; error?: string } {
    try {
      const probe = new Cron(expr, { paused: true });
      const next = probe.nextRun();
      probe.stop();
      return { valid: true, nextRunAt: next?.toISOString() };
    } catch (err) {
      return { valid: false, error: (err as Error).message };
    }
  }

  getTasksWithNextRun(serverId?: string): ScheduleTask[] {
    return this.store.getSchedules(serverId).map((t) => {
      if ((t.trigger ?? 'cron') === 'on-server-stop') {
        return { ...t, trigger: 'on-server-stop', nextRunAt: undefined };
      }
      const job = this.jobs.get(t.id);
      return {
        ...t,
        trigger: 'cron',
        nextRunAt: t.enabled && job ? job.nextRun()?.toISOString() : undefined,
      };
    });
  }

  /**
   * Handles enabled `on-server-stop` backup tasks for a server that just exited.
   */
  async handleServerStopped(event: ServerStopEvent): Promise<void> {
    if (!this.active) return;
    const tasks = this.store
      .getSchedules(event.serverId)
      .filter((t) => t.enabled && t.trigger === 'on-server-stop');

    for (const task of tasks) {
      const decision = evaluateOnStopConditions(task, event);
      if (!decision.shouldRun) {
        task.lastRunAt = new Date().toISOString();
        task.lastStatus = 'skipped';
        task.lastError = decision.skipReason;
        this.store.upsertSchedule(task);
        this.wsHub.broadcast({ type: 'schedule:updated', serverId: event.serverId });
        continue;
      }

      const uptimeLabel =
        event.uptimeSec >= 60
          ? `${Math.round(event.uptimeSec / 60)}m`
          : `${event.uptimeSec}s`;
      await this.executeTask(task.id, {
        bypassOnlyIfRunning: true,
        noteOverride: `On-stop backup (${task.name} • uptime ${uptimeLabel})`,
      });
    }
  }

  async executeTask(
    taskId: string,
    opts?: { bypassOnlyIfRunning?: boolean; noteOverride?: string },
  ): Promise<void> {
    const task = this.store.getSchedule(taskId);
    if (!task) return;
    const server = this.store.getServer(task.serverId);
    if (!server) return;

    const status = this.processManager.getStatus(server.id);

    try {
      if (!opts?.bypassOnlyIfRunning && task.payload.onlyIfRunning && status !== 'running') {
        task.lastRunAt = new Date().toISOString();
        task.lastStatus = 'skipped';
        task.lastError = 'Server was not running';
        this.store.upsertSchedule(task);
        this.wsHub.broadcast({ type: 'schedule:updated', serverId: server.id });
        return;
      }

      switch (task.action) {
        case 'start':
          if (status === 'stopped' || status === 'crashed') {
            await this.processManager.startServer(server.id);
          }
          break;

        case 'stop':
          if (status === 'running' || status === 'starting') {
            await this.sendCountdownWarnings(server.id, task.payload.warningMinutes, 'stopping');
            await this.processManager.stopServer(server.id, false);
          }
          break;

        case 'restart':
          if (status === 'running') {
            await this.sendCountdownWarnings(server.id, task.payload.warningMinutes, 'restarting');
          }
          await this.processManager.restartServer(server.id);
          break;

        case 'command':
          if (status === 'running' && task.payload.command) {
            this.processManager.sendCommand(server.id, task.payload.command);
          }
          break;

        case 'backup':
          await this.backupManager.createBackup(server.id, {
            profile: task.payload.backupProfile ?? server.backupSettings.defaultProfile,
            trigger: 'scheduled',
            note: opts?.noteOverride ?? `Scheduled task: ${task.name}`,
            uploadToCloud: task.payload.uploadToCloud,
          });
          break;
      }

      task.lastRunAt = new Date().toISOString();
      task.lastStatus = 'ok';
      task.lastError = undefined;
    } catch (err) {
      task.lastRunAt = new Date().toISOString();
      task.lastStatus = 'error';
      task.lastError = (err as Error).message;
    }

    const job = this.jobs.get(task.id);
    task.nextRunAt =
      task.enabled && (task.trigger ?? 'cron') === 'cron' && job
        ? job.nextRun()?.toISOString()
        : undefined;
    this.store.upsertSchedule(task);
    this.wsHub.broadcast({ type: 'schedule:updated', serverId: server.id });
  }

  private async sendCountdownWarnings(
    serverId: string,
    minutes: number[] | undefined,
    verb: 'restarting' | 'stopping',
  ): Promise<void> {
    if (!minutes || minutes.length === 0) return;
    const sorted = [...new Set(minutes.filter((m) => m > 0))].sort((a, b) => b - a);
    if (sorted.length === 0) return;

    for (let i = 0; i < sorted.length; i++) {
      const curMin = sorted[i]!;
      const nextMin = sorted[i + 1] ?? 0;
      if (this.processManager.getStatus(serverId) !== 'running') return;
      try {
        this.processManager.sendCommand(
          serverId,
          `say [Server] Scheduled ${verb} in ${curMin} minute${curMin === 1 ? '' : 's'}!`,
        );
      } catch {
        return;
      }
      const waitMs = (curMin - nextMin) * 60 * 1000;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  /**
   * Auto-starts all servers marked `autoStartOnBoot` when the daemon starts
   * (especially important for Wake-on-LAN pre-login Windows Service startup).
   */
  async runBootAutoStarts(): Promise<void> {
    const bootServers = this.store.getServers().filter((s) => s.autoStartOnBoot);
    for (const server of bootServers) {
      try {
        const status = this.processManager.getStatus(server.id);
        if (status === 'stopped') {
          console.log(`[boot] Auto-starting server "${server.name}"...`);
          await this.processManager.startServer(server.id);
          // Stagger boot launches by 3 seconds to avoid saturating disk I/O
          await new Promise((r) => setTimeout(r, 3000));
        }
      } catch (err) {
        console.error(`[boot] Failed to auto-start "${server.name}":`, err);
      }
    }
  }
}
