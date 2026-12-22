import { spawn, execFile, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ConsoleLine,
  MetricSample,
  OnlinePlayer,
  ServerProfile,
  ServerRuntimeState,
  ServerStatus,
} from '@msm/shared';
import type { DataStore } from '../config/store.js';
import type { WsHub } from '../ws/hub.js';
import { pingMinecraftServer } from './mcPing.js';
import { detectPortConflicts, readServerPortInfo } from './portChecker.js';

const MAX_CONSOLE_LINES = 2000;
const MAX_METRIC_SAMPLES = 60;

interface ConsoleWaiter {
  regex: RegExp;
  resolve: (matchedLine: string) => void;
  timer: NodeJS.Timeout;
}

export interface ServerStopEvent {
  serverId: string;
  exitCode: number | null;
  wasStopRequested: boolean;
  isRestart: boolean;
  isCrash: boolean;
  uptimeSec: number;
  hadPlayers: boolean;
}

interface ManagedServerRuntime {
  serverId: string;
  status: ServerStatus;
  proc: ChildProcess | null;
  pid?: number;
  startedAt?: number;
  hadPlayersThisSession: boolean;
  exitCode?: number | null;
  stopRequested: boolean;
  restartAfterStop: boolean;
  cpuPercent: number;
  memoryMb: number;
  onlinePlayers: Map<string, OnlinePlayer>;
  consoleLines: ConsoleLine[];
  nextLineId: number;
  stdoutBuffer: string;
  stderrBuffer: string;
  metricsHistory: MetricSample[];
  crashTimestamps: number[];
  waiters: Set<ConsoleWaiter>;
  prevCpuSec?: number;
  prevCpuTime?: number;
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Builds a strictly PID-scoped PowerShell metrics script that ONLY queries the
 * managed Minecraft server PID(s) (and for script-mode launchers, their direct
 * child tree via WQL-filtered Win32_Process). Never enumerates or opens handles
 * to unrelated system processes or games.
 */
export function buildIsolatedMetricsScript(
  entries: Array<{ pid: number; includeChildren: boolean }>,
): string {
  const valid = entries.filter((e) => Number.isInteger(e.pid) && e.pid > 0);
  const directPids = valid.filter((e) => !e.includeChildren).map((e) => e.pid);
  const treePids = valid.filter((e) => e.includeChildren).map((e) => e.pid);

  if (directPids.length === 0 && treePids.length === 0) {
    return '';
  }

  // Fast path: direct Java launches have a single known PID — query strictly by -Id only.
  if (treePids.length === 0) {
    return `
$out = @(Get-Process -Id ${directPids.join(',')} -ErrorAction SilentlyContinue) | ForEach-Object {
  [PSCustomObject]@{
    Id = [int]$_.Id
    WorkingSet64 = [int64]$_.WorkingSet64
    CPU = if ($null -ne $_.CPU) { [math]::Round([double]$_.CPU, 4) } else { 0 }
  }
}
if ($out) { $out | ConvertTo-Json -Compress }
`;
  }

  const directBlock =
    directPids.length > 0
      ? `
foreach ($p in @(Get-Process -Id ${directPids.join(',')} -ErrorAction SilentlyContinue)) {
  $results.Add([PSCustomObject]@{
    Id = [int]$p.Id
    WorkingSet64 = [int64]$p.WorkingSet64
    CPU = if ($null -ne $p.CPU) { [math]::Round([double]$p.CPU, 4) } else { 0 }
  })
}
`
      : '';

  return `
$results = New-Object System.Collections.Generic.List[object]
${directBlock}
foreach ($r in @(${treePids.join(',')})) {
  $seen = New-Object System.Collections.Generic.HashSet[int]
  $frontier = New-Object System.Collections.Generic.List[int]
  [void]$seen.Add([int]$r)
  [void]$frontier.Add([int]$r)
  $mem = [int64]0
  $cpu = [double]0
  $found = $false
  $depth = 0
  while ($frontier.Count -gt 0 -and $depth -lt 4) {
    $depth++
    $filter = ($frontier | ForEach-Object { "ProcessId=$_ OR ParentProcessId=$_" }) -join ' OR '
    $rows = @(Get-CimInstance -ClassName Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime -ErrorAction SilentlyContinue)
    $nextFrontier = New-Object System.Collections.Generic.List[int]
    foreach ($row in $rows) {
      $pidVal = [int]$row.ProcessId
      $ppidVal = [int]$row.ParentProcessId
      if ($frontier.Contains($pidVal)) {
        $found = $true
        if ($null -ne $row.WorkingSetSize) { $mem += [int64]$row.WorkingSetSize }
        $k = if ($null -ne $row.KernelModeTime) { [double]$row.KernelModeTime } else { 0 }
        $u = if ($null -ne $row.UserModeTime) { [double]$row.UserModeTime } else { 0 }
        $cpu += ($k + $u) / 10000000.0
      } elseif ($seen.Contains($ppidVal) -and -not $seen.Contains($pidVal)) {
        [void]$seen.Add($pidVal)
        [void]$nextFrontier.Add($pidVal)
      }
    }
    $frontier = $nextFrontier
  }
  if (-not $found) {
    $fallback = Get-Process -Id $r -ErrorAction SilentlyContinue
    if ($fallback) {
      $found = $true
      $mem = [int64]$fallback.WorkingSet64
      $cpu = if ($null -ne $fallback.CPU) { [double]$fallback.CPU } else { 0 }
    }
  }
  if ($found) {
    $results.Add([PSCustomObject]@{ Id = [int]$r; WorkingSet64 = $mem; CPU = [math]::Round($cpu, 4) })
  }
}
if ($results.Count -gt 0) { $results | ConvertTo-Json -Compress }
`;
}

export class ProcessManager {
  private readonly runtimes = new Map<string, ManagedServerRuntime>();
  private readonly stopListeners = new Set<(event: ServerStopEvent) => Promise<void> | void>();
  private metricsTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private metricsPollInFlight = false;

  onServerStopped(listener: (event: ServerStopEvent) => Promise<void> | void): () => void {
    this.stopListeners.add(listener);
    return () => {
      this.stopListeners.delete(listener);
    };
  }

  private async emitServerStopped(event: ServerStopEvent): Promise<void> {
    if (this.stopListeners.size === 0) return;
    await Promise.allSettled(
      Array.from(this.stopListeners).map((listener) => Promise.resolve(listener(event))),
    );
  }

  constructor(
    private readonly store: DataStore,
    private readonly wsHub: WsHub,
  ) {}

  startMonitoring(): void {
    this.metricsTimer = setInterval(() => {
      void this.pollProcessMetrics();
    }, 3000);

    this.pingTimer = setInterval(() => {
      void this.pollMinecraftPings();
    }, 5000);
  }

  stopMonitoring(): void {
    if (this.metricsTimer) clearInterval(this.metricsTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
  }

  private getOrCreateRuntime(serverId: string): ManagedServerRuntime {
    let rt = this.runtimes.get(serverId);
    if (!rt) {
      rt = {
        serverId,
        status: 'stopped',
        proc: null,
        hadPlayersThisSession: false,
        stopRequested: false,
        restartAfterStop: false,
        cpuPercent: 0,
        memoryMb: 0,
        onlinePlayers: new Map(),
        consoleLines: [],
        nextLineId: 1,
        stdoutBuffer: '',
        stderrBuffer: '',
        metricsHistory: [],
        crashTimestamps: [],
        waiters: new Set(),
      };
      this.runtimes.set(serverId, rt);
    }
    return rt;
  }

  getConsoleHistory(serverId: string, limit = 500): ConsoleLine[] {
    const rt = this.getOrCreateRuntime(serverId);
    if (rt.consoleLines.length <= limit) return rt.consoleLines;
    return rt.consoleLines.slice(rt.consoleLines.length - limit);
  }

  clearConsoleHistory(serverId: string): void {
    const rt = this.getOrCreateRuntime(serverId);
    rt.consoleLines = [];
  }

  private appendConsole(
    serverId: string,
    stream: ConsoleLine['stream'],
    text: string,
  ): void {
    const rt = this.getOrCreateRuntime(serverId);
    const line: ConsoleLine = {
      id: rt.nextLineId++,
      timestamp: new Date().toISOString(),
      stream,
      text,
    };
    rt.consoleLines.push(line);
    if (rt.consoleLines.length > MAX_CONSOLE_LINES) {
      rt.consoleLines.shift();
    }

    this.wsHub.broadcast({ type: 'server:console', serverId, line });

    const clean = stripAnsi(text);

    // Notify any active console pattern waiters (e.g. safe live backup waiting for save-all flush)
    for (const waiter of rt.waiters) {
      if (waiter.regex.test(clean)) {
        clearTimeout(waiter.timer);
        rt.waiters.delete(waiter);
        waiter.resolve(clean);
      }
    }

    // Parse server lifecycle & player events from stdout
    if (stream === 'stdout' || stream === 'stderr') {
      if (rt.status === 'starting' && /Done \([\d.,]+s\)! For help/i.test(clean)) {
        rt.status = 'running';
        void this.broadcastState(serverId);
      }

      const joinMatch = /:\s+([A-Za-z0-9_]{3,16}) joined the game/.exec(clean);
      if (joinMatch?.[1]) {
        const name = joinMatch[1];
        rt.hadPlayersThisSession = true;
        rt.onlinePlayers.set(name.toLowerCase(), {
          name,
          joinedAt: new Date().toISOString(),
        });
        void this.broadcastState(serverId);
      }

      const leaveMatch = /:\s+([A-Za-z0-9_]{3,16}) left the game/.exec(clean);
      if (leaveMatch?.[1]) {
        rt.onlinePlayers.delete(leaveMatch[1].toLowerCase());
        void this.broadcastState(serverId);
      }
    }
  }

  /**
   * Waits until the server console outputs a line matching `regex` or times out.
   */
  waitForConsoleMatch(serverId: string, regex: RegExp, timeoutMs: number): Promise<boolean> {
    const rt = this.getOrCreateRuntime(serverId);
    if (!rt.proc) return Promise.resolve(false);

    return new Promise((resolve) => {
      const waiter: ConsoleWaiter = {
        regex,
        resolve: () => resolve(true),
        timer: setTimeout(() => {
          rt.waiters.delete(waiter);
          resolve(false);
        }, timeoutMs),
      };
      rt.waiters.add(waiter);
    });
  }

  getStatus(serverId: string): ServerStatus {
    return this.getOrCreateRuntime(serverId).status;
  }

  async getRuntimeState(serverId: string): Promise<ServerRuntimeState> {
    const server = this.store.getServer(serverId);
    if (!server) {
      throw new Error(`Server not found: ${serverId}`);
    }
    const rt = this.getOrCreateRuntime(serverId);
    const portInfo = readServerPortInfo(server.path);
    const isActive = rt.status === 'running' || rt.status === 'starting' || rt.status === 'stopping';
    const conflicts = await detectPortConflicts(server, this.store.getServers(), isActive);

    return {
      serverId,
      status: rt.status,
      pid: rt.pid,
      startedAt: rt.startedAt ? new Date(rt.startedAt).toISOString() : undefined,
      uptimeSec: rt.startedAt && isActive ? Math.floor((Date.now() - rt.startedAt) / 1000) : 0,
      cpuPercent: isActive ? rt.cpuPercent : 0,
      memoryMb: isActive ? rt.memoryMb : 0,
      maxMemoryMb: server.launch.maxRamMb,
      onlinePlayers: isActive ? Array.from(rt.onlinePlayers.values()) : [],
      maxPlayers: portInfo.maxPlayers,
      motd: portInfo.motd,
      port: portInfo.serverPort,
      rconPort: portInfo.rconPort,
      rconEnabled: portInfo.rconEnabled,
      queryPort: portInfo.queryPort,
      queryEnabled: portInfo.queryEnabled,
      portConflicts: conflicts,
      exitCode: rt.exitCode,
      metricsHistory: rt.metricsHistory,
    };
  }

  async broadcastState(serverId: string): Promise<void> {
    try {
      const state = await this.getRuntimeState(serverId);
      this.wsHub.broadcast({ type: 'server:state', state });
    } catch {
      // Server may have been removed
    }
  }

  private buildJavaDirectArgs(server: ServerProfile): { command: string; args: string[] } {
    const launch = server.launch;
    const args: string[] = [];

    // If Forge/NeoForge uses @user_jvm_args.txt, load it first and then apply any explicit RAM overrides after it
    if (launch.useJvmArgsFile && fs.existsSync(path.join(server.path, 'user_jvm_args.txt'))) {
      args.push('@user_jvm_args.txt');
      if (launch.maxRamMb && launch.maxRamMb > 0) {
        const effectiveMin =
          launch.minRamMb && launch.minRamMb > 0
            ? Math.min(launch.minRamMb, launch.maxRamMb)
            : launch.maxRamMb;
        args.push(`-Xms${effectiveMin}M`, `-Xmx${launch.maxRamMb}M`);
      }
    } else {
      if (launch.minRamMb && launch.minRamMb > 0) {
        const effectiveMin =
          launch.maxRamMb && launch.maxRamMb > 0
            ? Math.min(launch.minRamMb, launch.maxRamMb)
            : launch.minRamMb;
        args.push(`-Xms${effectiveMin}M`);
      }
      if (launch.maxRamMb && launch.maxRamMb > 0) args.push(`-Xmx${launch.maxRamMb}M`);
    }

    for (const flag of launch.jvmArgs) {
      if (flag.trim()) args.push(flag.trim());
    }

    if (launch.forgeArgsFile) {
      args.push(`@${launch.forgeArgsFile}`);
    } else if (launch.serverJar) {
      args.push('-jar', launch.serverJar);
    } else {
      throw new Error('No server JAR or Forge win_args.txt configured for Direct Java Mode.');
    }

    const programArgs = [...launch.extraProgramArgs];
    if (!programArgs.some((a) => a.toLowerCase() === 'nogui')) {
      programArgs.push('nogui');
    }
    args.push(...programArgs);

    return {
      command: launch.javaPath || 'java',
      args,
    };
  }

  async startServer(serverId: string): Promise<void> {
    const server = this.store.getServer(serverId);
    if (!server) throw new Error(`Server not found: ${serverId}`);

    const rt = this.getOrCreateRuntime(serverId);
    if (rt.proc || rt.status === 'starting' || rt.status === 'running') {
      throw new Error(`Server "${server.name}" is already running or starting.`);
    }

    if (!fs.existsSync(server.path)) {
      throw new Error(`Server directory does not exist: ${server.path}`);
    }

    // Warn on live port conflict before starting
    const conflicts = await detectPortConflicts(server, this.store.getServers(), false);
    const liveConflict = conflicts.find((c) => c.liveProcess);
    if (liveConflict) {
      throw new Error(
        `Port ${liveConflict.port} is already in use by ${liveConflict.conflictWith}. Stop that process or change server-port in Config first.`,
      );
    }

    rt.status = 'starting';
    rt.stopRequested = false;
    rt.restartAfterStop = false;
    rt.hadPlayersThisSession = false;
    rt.exitCode = null;
    rt.onlinePlayers.clear();
    rt.cpuPercent = 0;
    rt.memoryMb = 0;
    rt.prevCpuSec = undefined;
    rt.prevCpuTime = undefined;

    let child: ChildProcess;
    if (server.launch.mode === 'script' && server.launch.scriptPath) {
      const scriptAbs = path.isAbsolute(server.launch.scriptPath)
        ? server.launch.scriptPath
        : path.join(server.path, server.launch.scriptPath);
      if (!fs.existsSync(scriptAbs)) {
        rt.status = 'stopped';
        throw new Error(`Launch script not found: ${scriptAbs}`);
      }

      if (/\.ps1$/i.test(scriptAbs)) {
        this.appendConsole(serverId, 'system', `Launching PowerShell script: ${scriptAbs}`);
        child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptAbs], {
          cwd: server.path,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } else {
        this.appendConsole(serverId, 'system', `Launching batch script: ${scriptAbs} nogui`);
        child = spawn('cmd.exe', ['/c', scriptAbs, 'nogui'], {
          cwd: server.path,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      }
    } else {
      const { command, args } = this.buildJavaDirectArgs(server);
      this.appendConsole(serverId, 'system', `Starting: "${command}" ${args.join(' ')}`);
      child = spawn(command, args, {
        cwd: server.path,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }

    rt.proc = child;
    rt.pid = child.pid;
    rt.startedAt = Date.now();
    await this.broadcastState(serverId);

    const handleChunk = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      const str = chunk.toString('utf8');
      if (stream === 'stdout') {
        rt.stdoutBuffer += str;
        const lines = rt.stdoutBuffer.split(/\r?\n/);
        rt.stdoutBuffer = lines.pop() ?? '';
        for (const l of lines) {
          if (l.length > 0) this.appendConsole(serverId, 'stdout', l);
        }
      } else {
        rt.stderrBuffer += str;
        const lines = rt.stderrBuffer.split(/\r?\n/);
        rt.stderrBuffer = lines.pop() ?? '';
        for (const l of lines) {
          if (l.length > 0) this.appendConsole(serverId, 'stderr', l);
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => handleChunk('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => handleChunk('stderr', chunk));

    child.on('error', (err) => {
      this.appendConsole(serverId, 'system', `Process error: ${err.message}`);
      rt.proc = null;
      rt.pid = undefined;
      rt.status = 'crashed';
      void this.broadcastState(serverId);
    });

    child.on('close', (code) => {
      if (rt.stdoutBuffer) {
        this.appendConsole(serverId, 'stdout', rt.stdoutBuffer);
        rt.stdoutBuffer = '';
      }
      if (rt.stderrBuffer) {
        this.appendConsole(serverId, 'stderr', rt.stderrBuffer);
        rt.stderrBuffer = '';
      }

      // Cancel any pending waiters
      for (const w of rt.waiters) {
        clearTimeout(w.timer);
      }
      rt.waiters.clear();

      rt.proc = null;
      rt.pid = undefined;
      rt.exitCode = code;
      rt.cpuPercent = 0;
      rt.memoryMb = 0;
      rt.onlinePlayers.clear();

      const wasStopRequested = rt.stopRequested;
      const shouldRestart = rt.restartAfterStop;
      const uptimeSec = rt.startedAt ? Math.max(0, Math.floor((Date.now() - rt.startedAt) / 1000)) : 0;
      const hadPlayers = rt.hadPlayersThisSession;
      rt.stopRequested = false;
      rt.restartAfterStop = false;
      rt.startedAt = undefined;
      rt.hadPlayersThisSession = false;

      const isCrash = !wasStopRequested && code !== 0;
      if (!isCrash) {
        rt.status = 'stopped';
        this.appendConsole(serverId, 'system', `Server stopped cleanly (exit code ${code ?? 0}).`);
      } else {
        rt.status = 'crashed';
        this.appendConsole(serverId, 'system', `Server exited unexpectedly (exit code ${code ?? 'unknown'}).`);
      }

      void this.broadcastState(serverId);

      // Determine whether crash auto-restart will kick in
      const latestServer = this.store.getServer(serverId);
      let willAutoRestartCrash = false;
      if (!shouldRestart && isCrash && latestServer?.autoRestartOnCrash) {
        const now = Date.now();
        rt.crashTimestamps = rt.crashTimestamps.filter((ts) => now - ts < 5 * 60 * 1000);
        rt.crashTimestamps.push(now);
        if (rt.crashTimestamps.length <= 3) {
          willAutoRestartCrash = true;
        } else {
          this.appendConsole(
            serverId,
            'system',
            'Crash loop detected (3+ crashes in 5 minutes). Auto-restart paused.',
          );
        }
      }

      const stopEvent: ServerStopEvent = {
        serverId,
        exitCode: code,
        wasStopRequested,
        isRestart: shouldRestart || willAutoRestartCrash,
        isCrash,
        uptimeSec,
        hadPlayers,
      };

      if (shouldRestart) {
        void this.emitServerStopped(stopEvent).finally(() => {
          setTimeout(() => {
            void this.startServer(serverId).catch((err) => {
              this.appendConsole(serverId, 'system', `Restart failed: ${(err as Error).message}`);
            });
          }, 1500);
        });
        return;
      }

      if (willAutoRestartCrash) {
        this.appendConsole(
          serverId,
          'system',
          `Auto-restarting after crash in 5s (attempt ${rt.crashTimestamps.length}/3)...`,
        );
        void this.emitServerStopped(stopEvent).finally(() => {
          setTimeout(() => {
            void this.startServer(serverId).catch(() => {});
          }, 5000);
        });
        return;
      }

      void this.emitServerStopped(stopEvent);
    });
  }

  sendCommand(serverId: string, command: string): void {
    const rt = this.getOrCreateRuntime(serverId);
    if (!rt.proc || !rt.proc.stdin || !rt.proc.stdin.writable) {
      throw new Error('Server is not running.');
    }
    // Strip embedded CR/LF so a single command call can never smuggle multiple console lines
    const trimmed = command.replace(/[\r\n]+/g, ' ').trim();
    if (!trimmed) return;
    this.appendConsole(serverId, 'input', `> ${trimmed}`);
    rt.proc.stdin.write(`${trimmed}\n`);
  }

  async stopServer(serverId: string, force = false): Promise<void> {
    const server = this.store.getServer(serverId);
    const rt = this.getOrCreateRuntime(serverId);
    if (!rt.proc) {
      rt.status = 'stopped';
      await this.broadcastState(serverId);
      return;
    }

    rt.stopRequested = true;
    rt.status = 'stopping';
    await this.broadcastState(serverId);

    if (force) {
      await this.killProcessTree(serverId);
      return;
    }

    this.appendConsole(serverId, 'system', 'Sending graceful "stop" command...');
    try {
      rt.proc.stdin?.write('stop\n');
    } catch {
      // Ignore stdin write failure
    }

    // If script mode had a trailing `pause`, send a newline shortly after JVM exits
    const timeoutMs = (server?.launch.gracefulStopTimeoutSec ?? 45) * 1000;
    const procRef = rt.proc;

    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      procRef.once('close', done);
      const timer = setTimeout(() => {
        procRef.off('close', done);
        this.appendConsole(
          serverId,
          'system',
          `Graceful stop timed out after ${Math.round(timeoutMs / 1000)}s. Force-killing process tree...`,
        );
        void this.killProcessTree(serverId).finally(resolve);
      }, timeoutMs);
    });
  }

  async restartServer(serverId: string): Promise<void> {
    const rt = this.getOrCreateRuntime(serverId);
    if (!rt.proc) {
      await this.startServer(serverId);
      return;
    }
    rt.restartAfterStop = true;
    await this.stopServer(serverId, false);
  }

  async killProcessTree(serverId: string): Promise<void> {
    const rt = this.getOrCreateRuntime(serverId);
    const pid = rt.pid ?? rt.proc?.pid;
    if (!pid) return;

    rt.stopRequested = true;
    this.appendConsole(serverId, 'system', `Force-killing process tree (PID ${pid})...`);

    if (process.platform === 'win32') {
      await new Promise<void>((resolve) => {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => resolve());
      });
    } else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore already dead process
      }
    }
  }

  async stopAllServersGracefully(): Promise<void> {
    const activeIds: string[] = [];
    for (const [id, rt] of this.runtimes.entries()) {
      if (rt.proc) activeIds.push(id);
    }
    if (activeIds.length === 0) return;
    await Promise.allSettled(activeIds.map((id) => this.stopServer(id, false)));
  }

  /**
   * Batched lightweight Windows process metric collector: queries ONLY our own
   * running Minecraft server PID(s) in a single PowerShell call every 3 seconds
   * without enumerating or touching any unrelated system processes.
   */
  private async pollProcessMetrics(): Promise<void> {
    if (this.metricsPollInFlight) return;

    const activeEntries: Array<{
      serverId: string;
      pid: number;
      includeChildren: boolean;
      rt: ManagedServerRuntime;
    }> = [];
    for (const [serverId, rt] of this.runtimes.entries()) {
      if (
        rt.proc &&
        rt.pid &&
        Number.isInteger(rt.pid) &&
        rt.pid > 0 &&
        (rt.status === 'running' || rt.status === 'starting' || rt.status === 'stopping')
      ) {
        const profile = this.store.getServer(serverId);
        activeEntries.push({
          serverId,
          pid: rt.pid,
          includeChildren: profile?.launch.mode === 'script',
          rt,
        });
      }
    }
    if (activeEntries.length === 0) return;

    const psScript = buildIsolatedMetricsScript(activeEntries);
    if (!psScript) return;

    this.metricsPollInFlight = true;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 2500, windowsHide: true },
      (err, stdout) => {
        this.metricsPollInFlight = false;
        if (err || !stdout.trim()) return;
        try {
          const parsed = JSON.parse(stdout.trim()) as
            | { Id: number; WorkingSet64: number; CPU: number | null }
            | Array<{ Id: number; WorkingSet64: number; CPU: number | null }>;
          const list = Array.isArray(parsed) ? parsed : [parsed];
          const byPid = new Map(list.map((p) => [p.Id, p]));
          const now = Date.now();
          const cpuCount = Math.max(1, (process.env.NUMBER_OF_PROCESSORS ? parseInt(process.env.NUMBER_OF_PROCESSORS, 10) : 4) || 4);

          for (const entry of activeEntries) {
            const info = byPid.get(entry.pid);
            if (!info) continue;
            const memMb = Math.round(info.WorkingSet64 / (1024 * 1024));
            let cpuPct = 0;
            if (typeof info.CPU === 'number' && entry.rt.prevCpuSec !== undefined && entry.rt.prevCpuTime !== undefined) {
              const dtSec = (now - entry.rt.prevCpuTime) / 1000;
              const dCpu = Math.max(0, info.CPU - entry.rt.prevCpuSec);
              if (dtSec > 0) {
                cpuPct = Math.min(100, Math.round((dCpu / (dtSec * cpuCount)) * 1000) / 10);
              }
            }
            if (typeof info.CPU === 'number') {
              entry.rt.prevCpuSec = info.CPU;
              entry.rt.prevCpuTime = now;
            }
            entry.rt.cpuPercent = cpuPct;
            entry.rt.memoryMb = memMb;
            entry.rt.metricsHistory.push({
              timestamp: now,
              cpuPercent: cpuPct,
              memoryMb: memMb,
              playerCount: entry.rt.onlinePlayers.size,
            });
            if (entry.rt.metricsHistory.length > MAX_METRIC_SAMPLES) {
              entry.rt.metricsHistory.shift();
            }
            void this.broadcastState(entry.serverId);
          }
        } catch {
          // Ignore malformed output
        }
      },
    );
  }

  /**
   * Supplements console join/leave parsing with standard Minecraft Server List Ping
   * on 127.0.0.1:<port> so player lists and counts stay accurate.
   */
  private async pollMinecraftPings(): Promise<void> {
    for (const server of this.store.getServers()) {
      const rt = this.runtimes.get(server.id);
      if (!rt || !rt.proc || (rt.status !== 'running' && rt.status !== 'starting')) continue;
      const portInfo = readServerPortInfo(server.path);
      const ping = await pingMinecraftServer('127.0.0.1', portInfo.serverPort, 1500);
      if (!ping) continue;

      if (rt.status === 'starting') {
        rt.status = 'running';
      }
      if (ping.playersOnline > 0) {
        rt.hadPlayersThisSession = true;
      }
      if (ping.samplePlayers.length > 0) {
        const nextMap = new Map<string, OnlinePlayer>();
        for (const p of ping.samplePlayers) {
          const existing = rt.onlinePlayers.get(p.name.toLowerCase());
          nextMap.set(p.name.toLowerCase(), {
            name: p.name,
            uuid: p.id,
            joinedAt: existing?.joinedAt ?? new Date().toISOString(),
          });
        }
        rt.onlinePlayers = nextMap;
      } else if (ping.playersOnline === 0 && rt.onlinePlayers.size > 0) {
        rt.onlinePlayers.clear();
      }
      void this.broadcastState(server.id);
    }
  }
}
