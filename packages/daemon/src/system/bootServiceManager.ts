import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { BootServiceStatus } from '@msm/shared';

export const BOOT_TASK_NAME = 'MinecraftServerManager-BootDaemon';

/**
 * Resolves the repository/installation `scripts/` directory containing
 * install-boot-service.ps1 and uninstall-boot-service.ps1.
 */
function getScriptsDir(): string {
  const candidates: string[] = [];
  if (process.env.MSM_SCRIPTS_DIR) candidates.push(process.env.MSM_SCRIPTS_DIR);
  candidates.push(
    path.resolve(process.cwd(), 'scripts'),
    path.resolve(process.cwd(), '..', '..', 'scripts'),
  );
  // Support both CJS bundled daemon (`resources/daemon.cjs` -> `resources/scripts`) and ESM dev
  const entryDir = process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : process.cwd();
  candidates.push(
    path.join(entryDir, 'scripts'),
    path.resolve(entryDir, '..', '..', '..', 'scripts'),
  );
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'install-boot-service.ps1'))) return c;
  }
  return candidates[0]!;
}

export function getBootServiceStatus(): Promise<BootServiceStatus> {
  if (process.platform !== 'win32') {
    return Promise.resolve({
      installed: false,
      running: false,
      taskName: BOOT_TASK_NAME,
      runsBeforeLogin: false,
    });
  }

  const ps = `
$t = Get-ScheduledTask -TaskName '${BOOT_TASK_NAME}' -ErrorAction SilentlyContinue
if (-not $t) { Write-Output '{"installed":false}'; exit 0 }
$info = Get-ScheduledTaskInfo -TaskName '${BOOT_TASK_NAME}' -ErrorAction SilentlyContinue
[PSCustomObject]@{
  installed = $true
  state = $t.State.ToString()
  running = ($t.State -eq 'Running')
  lastRunTime = if ($info.LastRunTime -and $info.LastRunTime.Year -gt 2000) { $info.LastRunTime.ToString('o') } else { $null }
  nextRunTime = if ($info.NextRunTime -and $info.NextRunTime.Year -gt 2000) { $info.NextRunTime.ToString('o') } else { $null }
} | ConvertTo-Json -Compress
`;

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { timeout: 5000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout.trim()) {
          resolve({
            installed: false,
            running: false,
            taskName: BOOT_TASK_NAME,
            runsBeforeLogin: false,
          });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as {
            installed: boolean;
            running?: boolean;
            state?: string;
            lastRunTime?: string;
            nextRunTime?: string;
          };
          resolve({
            installed: Boolean(parsed.installed),
            running: Boolean(parsed.running),
            taskName: BOOT_TASK_NAME,
            runsBeforeLogin: Boolean(parsed.installed),
            state: parsed.state,
            lastRunTime: parsed.lastRunTime,
            nextRunTime: parsed.nextRunTime,
          });
        } catch {
          resolve({
            installed: false,
            running: false,
            taskName: BOOT_TASK_NAME,
            runsBeforeLogin: false,
          });
        }
      },
    );
  });
}

/**
 * Installs the Windows AtStartup (pre-login, WoL-compatible) SYSTEM task.
 * Launches PowerShell elevated via standard Windows UAC prompt so the user
 * approves once without touching Task Scheduler manually.
 */
export function installBootService(): Promise<{ startedElevation: boolean; scriptPath: string }> {
  const scriptPath = path.join(getScriptsDir(), 'install-boot-service.ps1');
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Boot service installer script not found at: ${scriptPath}`);
  }

  return new Promise((resolve, reject) => {
    const escapedScript = scriptPath.replace(/'/g, "''");
    const cmd = `Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${escapedScript}'`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', cmd],
      { timeout: 60000, windowsHide: true },
      (err) => {
        if (err) {
          reject(new Error(`UAC elevation was cancelled or failed: ${err.message}`));
          return;
        }
        resolve({ startedElevation: true, scriptPath });
      },
    );
  });
}

export function uninstallBootService(): Promise<{ startedElevation: boolean }> {
  const scriptPath = path.join(getScriptsDir(), 'uninstall-boot-service.ps1');
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Boot service uninstaller script not found at: ${scriptPath}`);
  }

  return new Promise((resolve, reject) => {
    const escapedScript = scriptPath.replace(/'/g, "''");
    const cmd = `Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${escapedScript}'`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', cmd],
      { timeout: 60000, windowsHide: true },
      (err) => {
        if (err) {
          reject(new Error(`UAC elevation was cancelled or failed: ${err.message}`));
          return;
        }
        resolve({ startedElevation: true });
      },
    );
  });
}
