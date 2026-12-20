import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let resolvedDataDir: string | null = null;

function canWriteDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the shared application data directory.
 * Prefers %ProgramData%\MinecraftServerManager on Windows so a pre-login
 * Windows boot service (SYSTEM) and the desktop Electron UI share the exact
 * same registry, settings, schedules, and token without ever writing files
 * into the user's Minecraft server folders.
 */
export function getDataDir(): string {
  if (resolvedDataDir) return resolvedDataDir;

  const envOverride = process.env.MSM_DATA_DIR?.trim();
  if (envOverride && canWriteDir(envOverride)) {
    resolvedDataDir = envOverride;
    return resolvedDataDir;
  }

  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const programData = process.env.ProgramData || 'C:\\ProgramData';
    candidates.push(path.join(programData, 'MinecraftServerManager'));
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      candidates.push(path.join(localAppData, 'MinecraftServerManager'));
    }
  }
  candidates.push(path.join(os.homedir(), '.minecraft-server-manager'));
  candidates.push(path.join(process.cwd(), '.msm-data'));

  for (const candidate of candidates) {
    if (canWriteDir(candidate)) {
      resolvedDataDir = candidate;
      return resolvedDataDir;
    }
  }

  throw new Error(`Unable to create writable data directory. Tried: ${candidates.join(', ')}`);
}

export function getAssetsDir(): string {
  const dir = path.join(getDataDir(), 'assets');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getLogsDir(): string {
  const dir = path.join(getDataDir(), 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDaemonTokenPath(): string {
  return path.join(getDataDir(), 'daemon.token');
}
