import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import {
  assertSafeHttpsUrl,
  compareVersions,
  isPrereleaseVersion,
  normalizeVersion,
  parseChecksumForAsset,
  pickLatestEligibleRelease,
  verifySha256ConstantTime,
} from './updaterUtils';

export const UPDATE_GITHUB_REPO = 'auntrhody49/Minecraft-Server-Manager';
export const UPDATE_ASSET_NAME = 'msm-installer.exe';
export const UPDATE_CHECKSUM_ASSET = 'SHA256SUMS.txt';

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // Every 6 hours
const MAX_API_BYTES = 2 * 1024 * 1024; // 2 MB cap for GitHub JSON / SHA256SUMS.txt
const MAX_INSTALLER_BYTES = 512 * 1024 * 1024; // 512 MB safety ceiling

export type UpdateStateKind =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'error';

export interface UpdateStatus {
  state: UpdateStateKind;
  repo: string;
  currentVersion: string;
  includePrereleases: boolean;
  latestVersion?: string;
  isPrerelease?: boolean;
  releaseUrl?: string;
  releaseNotes?: string;
  publishedAt?: string;
  downloadPercent?: number;
  bytesDownloaded?: number;
  totalBytes?: number;
  lastCheckedAt?: string;
  error?: string;
}

interface GithubAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

interface GithubRelease {
  tag_name: string;
  html_url: string;
  body?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: GithubAsset[];
}

function httpsGetBuffer(
  url: string,
  redirectsLeft = 5,
  requireGithubHost = true,
): Promise<{ status: number; body: Buffer }> {
  const safeUrl = assertSafeHttpsUrl(url, undefined, requireGithubHost);

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, value?: { status: number; body: Buffer }) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value!);
    };

    const req = https.get(
      safeUrl,
      {
        headers: {
          'User-Agent': `Minecraft-Server-Manager/${app.getVersion()}`,
          Accept: 'application/vnd.github+json',
        },
        timeout: 15000,
      },
      (res) => {
        const code = res.statusCode ?? 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            finish(new Error('Too many HTTPS redirects while contacting GitHub.'));
            return;
          }
          try {
            const nextUrl = assertSafeHttpsUrl(res.headers.location, safeUrl, requireGithubHost);
            void httpsGetBuffer(nextUrl, redirectsLeft - 1, requireGithubHost).then(
              (val) => finish(null, val),
              (err) => finish(err instanceof Error ? err : new Error(String(err))),
            );
          } catch (err) {
            finish(err instanceof Error ? err : new Error(String(err)));
          }
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_API_BYTES) {
            req.destroy();
            res.destroy();
            finish(new Error('GitHub metadata response exceeded safety size limit.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish(null, { status: code, body: Buffer.concat(chunks) }));
        res.on('error', (err) => finish(err));
      },
    );

    req.on('timeout', () => {
      req.destroy();
      finish(new Error('GitHub request timed out.'));
    });
    req.on('error', (err) => finish(err));
  });
}

function downloadFileWithProgress(
  url: string,
  destPath: string,
  onProgress: (downloaded: number, total: number) => void,
  redirectsLeft = 6,
): Promise<void> {
  const safeUrl = assertSafeHttpsUrl(url, undefined, true);

  return new Promise((resolve, reject) => {
    let settled = false;
    let ws: fs.WriteStream | null = null;

    const cleanupPartial = () => {
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // ignore cleanup failure
      }
    };

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) {
        if (ws) ws.destroy();
        cleanupPartial();
        reject(err);
      } else {
        resolve();
      }
    };

    const req = https.get(
      safeUrl,
      {
        headers: {
          'User-Agent': `Minecraft-Server-Manager/${app.getVersion()}`,
        },
        timeout: 60000,
      },
      (res) => {
        const code = res.statusCode ?? 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            finish(new Error('Too many HTTPS redirects while downloading update.'));
            return;
          }
          try {
            const nextUrl = assertSafeHttpsUrl(res.headers.location, safeUrl, true);
            void downloadFileWithProgress(nextUrl, destPath, onProgress, redirectsLeft - 1).then(
              () => finish(),
              (err) => finish(err instanceof Error ? err : new Error(String(err))),
            );
          } catch (err) {
            finish(err instanceof Error ? err : new Error(String(err)));
          }
          return;
        }

        if (code !== 200) {
          res.resume();
          finish(new Error(`Download failed (HTTP ${code}).`));
          return;
        }

        const total = parseInt(String(res.headers['content-length'] || '0'), 10) || 0;
        if (total > MAX_INSTALLER_BYTES) {
          res.resume();
          finish(new Error('Installer download exceeds maximum allowed size.'));
          return;
        }

        let downloaded = 0;
        let lastEmit = 0;

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        ws = fs.createWriteStream(destPath);

        res.on('data', (chunk: Buffer) => {
          downloaded += chunk.length;
          if (downloaded > MAX_INSTALLER_BYTES) {
            req.destroy();
            res.destroy();
            finish(new Error('Installer download exceeded maximum allowed size.'));
            return;
          }
          const now = Date.now();
          if (now - lastEmit >= 120 || (total > 0 && downloaded >= total)) {
            lastEmit = now;
            onProgress(downloaded, total);
          }
        });
        res.on('error', (err) => finish(err));
        ws.on('error', (err) => finish(err));
        ws.on('finish', () => finish());
        res.pipe(ws);
      },
    );

    req.on('timeout', () => {
      req.destroy();
      finish(new Error('Update download timed out.'));
    });
    req.on('error', (err) => finish(err));
  });
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

function buildUpdateTrampolineCmd(electronPid: number, daemonPid?: number): string {
  const pidChecks = [electronPid, daemonPid].filter(
    (pid): pid is number => typeof pid === 'number' && Number.isInteger(pid) && pid > 0,
  );

  const lines: string[] = [
    '@echo off',
    'setlocal',
    'set /a tries=0',
    ':wait_loop',
    'set /a tries+=1',
    'if %tries% gtr 30 goto run_installer',
  ];

  for (const pid of pidChecks) {
    lines.push(
      `tasklist /FI "PID eq ${pid}" /NH /FO CSV 2>nul | findstr /C:"\\"${pid}\\"" >nul`,
      'if not errorlevel 1 (',
      '  ping -n 2 127.0.0.1 >nul',
      '  goto wait_loop',
      ')',
    );
  }

  lines.push(
    ':run_installer',
    '"%~dp0msm-installer.exe" /S --force-run',
    'endlocal',
    '',
  );

  return lines.join('\r\n');
}

export class AppUpdater {
  private status: UpdateStatus;
  private includePrereleases: boolean;
  private latestRelease: GithubRelease | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private startupTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly onBeforeInstallQuit: () => { daemonPid?: number },
    initialIncludePrereleases?: boolean,
  ) {
    const currentVersion = app.getVersion();
    this.includePrereleases =
      typeof initialIncludePrereleases === 'boolean'
        ? initialIncludePrereleases
        : isPrereleaseVersion(currentVersion);
    this.status = {
      state: 'idle',
      repo: UPDATE_GITHUB_REPO,
      currentVersion,
      includePrereleases: this.includePrereleases,
    };
  }

  getStatus(): UpdateStatus {
    return { ...this.status };
  }

  setIncludePrereleases(enabled: boolean): UpdateStatus {
    this.includePrereleases = Boolean(enabled);
    return this.setStatus({ includePrereleases: this.includePrereleases });
  }

  private setStatus(patch: Partial<UpdateStatus>): UpdateStatus {
    this.status = {
      ...this.status,
      ...patch,
      currentVersion: app.getVersion(),
      repo: UPDATE_GITHUB_REPO,
      includePrereleases: this.includePrereleases,
    };
    const win = this.getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('msm:update-status', this.status);
    }
    return this.getStatus();
  }

  startBackgroundChecks(): void {
    // Check 6 seconds after launch so the UI settles first
    this.startupTimer = setTimeout(() => {
      void this.checkForUpdates(true);
    }, 6000);
    this.intervalTimer = setInterval(() => {
      void this.checkForUpdates(true);
    }, CHECK_INTERVAL_MS);
  }

  stop(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
  }

  async checkForUpdates(silent = false): Promise<UpdateStatus> {
    if (
      this.status.state === 'checking' ||
      this.status.state === 'downloading' ||
      this.status.state === 'verifying' ||
      this.status.state === 'installing'
    ) {
      return this.getStatus();
    }

    if (!silent) {
      this.setStatus({ state: 'checking', error: undefined });
    }

    try {
      const apiUrl = this.includePrereleases
        ? `https://api.github.com/repos/${UPDATE_GITHUB_REPO}/releases?per_page=15`
        : `https://api.github.com/repos/${UPDATE_GITHUB_REPO}/releases/latest`;
      const res = await httpsGetBuffer(apiUrl, 5, true);

      // 404 simply means no published release exists yet in the GitHub repository
      if (res.status === 404) {
        this.latestRelease = null;
        return this.setStatus({
          state: 'up-to-date',
          lastCheckedAt: new Date().toISOString(),
          latestVersion: app.getVersion(),
          isPrerelease: undefined,
          error: undefined,
        });
      }

      if (res.status !== 200) {
        throw new Error(`GitHub returned HTTP ${res.status}`);
      }

      const rawParsed = JSON.parse(res.body.toString('utf8')) as GithubRelease | GithubRelease[];
      const candidates = Array.isArray(rawParsed) ? rawParsed : [rawParsed];
      const release = pickLatestEligibleRelease(
        candidates,
        this.includePrereleases,
        UPDATE_ASSET_NAME,
      );

      if (!release) {
        this.latestRelease = null;
        return this.setStatus({
          state: 'up-to-date',
          lastCheckedAt: new Date().toISOString(),
          latestVersion: app.getVersion(),
          isPrerelease: undefined,
          error: undefined,
        });
      }

      const latestVer = normalizeVersion(release.tag_name);
      const safeReleaseUrl = release.html_url
        ? assertSafeHttpsUrl(release.html_url, undefined, true)
        : `https://github.com/${UPDATE_GITHUB_REPO}/releases`;

      if (compareVersions(latestVer, app.getVersion()) > 0) {
        this.latestRelease = release;
        return this.setStatus({
          state: 'available',
          latestVersion: latestVer,
          isPrerelease: Boolean(release.prerelease),
          releaseUrl: safeReleaseUrl,
          releaseNotes: release.body || '',
          publishedAt: release.published_at,
          lastCheckedAt: new Date().toISOString(),
          error: undefined,
        });
      }

      this.latestRelease = null;
      return this.setStatus({
        state: 'up-to-date',
        latestVersion: latestVer,
        isPrerelease: Boolean(release.prerelease),
        releaseUrl: safeReleaseUrl,
        lastCheckedAt: new Date().toISOString(),
        error: undefined,
      });
    } catch (err) {
      if (silent) {
        // Don't bother the user with offline/transient background check failures
        return this.getStatus();
      }
      return this.setStatus({
        state: 'error',
        lastCheckedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async downloadAndInstall(): Promise<{ ok: boolean; error?: string }> {
    if (
      this.status.state === 'downloading' ||
      this.status.state === 'verifying' ||
      this.status.state === 'installing'
    ) {
      return { ok: false, error: 'An update is already in progress.' };
    }

    const release = this.latestRelease;
    if (!release) {
      return { ok: false, error: 'No update is currently available.' };
    }

    const installerAsset = release.assets.find(
      (a) => a.name.toLowerCase() === UPDATE_ASSET_NAME.toLowerCase(),
    );
    const checksumAsset = release.assets.find(
      (a) => a.name.toLowerCase() === UPDATE_CHECKSUM_ASSET.toLowerCase(),
    );

    if (!installerAsset) {
      const msg = `Release is missing ${UPDATE_ASSET_NAME}.`;
      this.setStatus({ state: 'error', error: msg });
      return { ok: false, error: msg };
    }
    if (!checksumAsset) {
      const msg = `Release is missing ${UPDATE_CHECKSUM_ASSET}. Update aborted for security.`;
      this.setStatus({ state: 'error', error: msg });
      return { ok: false, error: msg };
    }

    const latestVer = normalizeVersion(release.tag_name);
    const tempDir = path.join(os.tmpdir(), `msm-update-${latestVer}`);
    const tmpInstallerPath = path.join(tempDir, `${UPDATE_ASSET_NAME}.tmp`);
    const installerPath = path.join(tempDir, UPDATE_ASSET_NAME);

    try {
      const safeChecksumUrl = assertSafeHttpsUrl(checksumAsset.browser_download_url, undefined, true);
      const safeInstallerUrl = assertSafeHttpsUrl(installerAsset.browser_download_url, undefined, true);

      this.setStatus({
        state: 'downloading',
        downloadPercent: 0,
        bytesDownloaded: 0,
        totalBytes: installerAsset.size,
        error: undefined,
      });

      // 1. Fetch expected SHA-256 hash over HTTPS from GitHub
      const sumRes = await httpsGetBuffer(safeChecksumUrl, 5, true);
      if (sumRes.status !== 200) {
        throw new Error(`Failed to fetch ${UPDATE_CHECKSUM_ASSET} (HTTP ${sumRes.status}).`);
      }
      const expectedHash = parseChecksumForAsset(
        sumRes.body.toString('utf8'),
        UPDATE_ASSET_NAME,
      );
      if (!expectedHash) {
        throw new Error(
          `Could not find SHA-256 entry for ${UPDATE_ASSET_NAME} in ${UPDATE_CHECKSUM_ASSET}.`,
        );
      }

      // 2. Download installer to temporary file with live progress
      await downloadFileWithProgress(
        safeInstallerUrl,
        tmpInstallerPath,
        (downloaded, total) => {
          const effTotal = total || installerAsset.size || 1;
          this.setStatus({
            state: 'downloading',
            bytesDownloaded: downloaded,
            totalBytes: effTotal,
            downloadPercent: Math.min(100, Math.round((downloaded / effTotal) * 100)),
          });
        },
      );

      // 3. Strictly verify SHA-256 checksum (constant-time) BEFORE moving or executing
      this.setStatus({ state: 'verifying', downloadPercent: 100 });
      const actualHash = await sha256File(tmpInstallerPath);
      if (!verifySha256ConstantTime(actualHash, expectedHash)) {
        try {
          fs.unlinkSync(tmpInstallerPath);
        } catch {
          // ignore
        }
        throw new Error(
          `SHA-256 verification failed! Expected ${expectedHash.slice(0, 12)}…, got ${actualHash.slice(0, 12)}…. Downloaded file removed.`,
        );
      }

      // 4. Atomically commit verified installer into place
      try {
        if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath);
      } catch {
        // ignore
      }
      fs.renameSync(tmpInstallerPath, installerPath);

      // 5. Launch a detached trampoline that waits for Electron + local daemon PIDs to release file locks,
      //    then executes the silent NSIS upgrade and relaunches the updated application.
      this.setStatus({ state: 'installing' });
      const { daemonPid } = this.onBeforeInstallQuit();

      if (process.platform === 'win32') {
        const trampolinePath = path.join(tempDir, 'apply-update.cmd');
        fs.writeFileSync(
          trampolinePath,
          buildUpdateTrampolineCmd(process.pid, daemonPid),
          'ascii',
        );
        const child = spawn('cmd.exe', ['/c', trampolinePath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
      } else {
        const child = spawn(installerPath, ['/S', '--force-run'], {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
      }

      setTimeout(() => {
        app.quit();
      }, 200);

      return { ok: true };
    } catch (err) {
      try {
        if (fs.existsSync(tmpInstallerPath)) fs.unlinkSync(tmpInstallerPath);
      } catch {
        // ignore
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus({ state: 'error', error: msg });
      return { ok: false, error: msg };
    }
  }
}
