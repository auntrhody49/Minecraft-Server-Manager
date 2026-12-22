import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { BackupRecord, GoogleDriveQuota } from '@msm/shared';
import type { DataStore } from '../config/store.js';

const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB resumable upload chunks (required multiple of 256 KB)
const GDRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

export interface CloudUploadProgress {
  bytesUploaded: number;
  totalBytes: number;
  percent: number;
}

export interface CloudUploadResult {
  provider: 'gdrive-api' | 'gdrive-folder' | 'rclone';
  remoteId?: string;
  remotePath: string;
  md5Verified: boolean;
}

function sanitizeSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').slice(0, 64) || 'server';
}

function computeFileMd5(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export class GoogleDriveService {
  private pendingOAuthState: string | null = null;

  constructor(private readonly store: DataStore) {}

  getRedirectUri(): string {
    const port = this.store.getSettings().daemonPort;
    return `http://127.0.0.1:${port}/api/cloud/gdrive/callback`;
  }

  /**
   * Generates a Google OAuth 2.0 authorization URL using loopback redirect.
   * Uses the minimal `drive.file` scope so the app can ONLY access backup folders
   * it creates — never unrelated files in the user's Google Drive.
   */
  beginOAuthFlow(): { authUrl: string; redirectUri: string } {
    const settings = this.store.getSettings();
    const secrets = this.store.getSecrets();
    const clientId = settings.cloud.gdriveApi.clientId.trim();
    if (!clientId || !secrets.gdriveClientSecret) {
      throw new Error('Please save your Google OAuth Client ID and Client Secret first.');
    }

    const state = crypto.randomBytes(24).toString('hex');
    this.pendingOAuthState = state;
    const redirectUri = this.getRedirectUri();

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GDRIVE_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });

    return {
      authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      redirectUri,
    };
  }

  async handleOAuthCallback(code: string, state: string): Promise<{ email?: string }> {
    if (!this.pendingOAuthState || state !== this.pendingOAuthState) {
      throw new Error('Invalid or expired OAuth state parameter.');
    }
    this.pendingOAuthState = null;

    const settings = this.store.getSettings();
    const secrets = this.store.getSecrets();
    const clientId = settings.cloud.gdriveApi.clientId.trim();
    const clientSecret = secrets.gdriveClientSecret;
    if (!clientId || !clientSecret) {
      throw new Error('Missing Google OAuth credentials.');
    }

    const body = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: this.getRedirectUri(),
      grant_type: 'authorization_code',
    });

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      throw new Error(`Google token exchange failed (${tokenRes.status}): ${text}`);
    }

    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };

    const existingRefresh = secrets.gdriveRefreshToken;
    this.store.updateSecrets({
      gdriveAccessToken: tokens.access_token,
      gdriveRefreshToken: tokens.refresh_token || existingRefresh,
      gdriveTokenExpiry: Date.now() + (tokens.expires_in - 60) * 1000,
    });

    const quota = await this.getDriveQuota();
    this.store.updateSettings({
      cloud: {
        ...settings.cloud,
        gdriveApi: {
          ...settings.cloud.gdriveApi,
          connected: true,
          accountEmail: quota.accountEmail,
        },
      },
    });

    return { email: quota.accountEmail };
  }

  disconnect(): void {
    this.store.updateSecrets({
      gdriveAccessToken: undefined,
      gdriveRefreshToken: undefined,
      gdriveTokenExpiry: undefined,
    });
    const settings = this.store.getSettings();
    this.store.updateSettings({
      cloud: {
        ...settings.cloud,
        gdriveApi: {
          ...settings.cloud.gdriveApi,
          connected: false,
          accountEmail: undefined,
          rootFolderId: undefined,
        },
      },
    });
  }

  private async getValidAccessToken(): Promise<string> {
    const settings = this.store.getSettings();
    const secrets = this.store.getSecrets();
    if (!secrets.gdriveRefreshToken) {
      throw new Error('Google Drive is not connected. Sign in from Settings → Google Drive.');
    }

    if (
      secrets.gdriveAccessToken &&
      secrets.gdriveTokenExpiry &&
      Date.now() < secrets.gdriveTokenExpiry
    ) {
      return secrets.gdriveAccessToken;
    }

    const clientId = settings.cloud.gdriveApi.clientId.trim();
    const clientSecret = secrets.gdriveClientSecret;
    if (!clientId || !clientSecret) {
      throw new Error('Missing Google OAuth Client ID or Client Secret.');
    }

    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: secrets.gdriveRefreshToken,
      grant_type: 'refresh_token',
    });

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Failed to refresh Google token (${res.status}): ${txt}`);
    }

    const refreshed = (await res.json()) as { access_token: string; expires_in: number };
    this.store.updateSecrets({
      gdriveAccessToken: refreshed.access_token,
      gdriveTokenExpiry: Date.now() + (refreshed.expires_in - 60) * 1000,
    });
    return refreshed.access_token;
  }

  async getDriveQuota(): Promise<GoogleDriveQuota> {
    const token = await this.getValidAccessToken();
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=storageQuota,user',
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to query Google Drive quota (${res.status})`);
    }
    const data = (await res.json()) as {
      storageQuota?: { limit?: string; usage?: string; usageInDrive?: string };
      user?: { emailAddress?: string; displayName?: string };
    };
    return {
      limitBytes: parseInt(data.storageQuota?.limit || '0', 10) || 0,
      usageBytes: parseInt(data.storageQuota?.usage || '0', 10) || 0,
      usageInDriveBytes: parseInt(data.storageQuota?.usageInDrive || '0', 10) || 0,
      accountEmail: data.user?.emailAddress,
      displayName: data.user?.displayName,
    };
  }

  private async ensureDriveFolder(token: string, name: string, parentId?: string): Promise<string> {
    const escaped = name.replace(/'/g, "\\'");
    const parentClause = parentId ? ` and '${parentId}' in parents` : '';
    const q = `mimeType='application/vnd.google-apps.folder' and name='${escaped}' and trashed=false${parentClause}`;

    const listRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (listRes.ok) {
      const listData = (await listRes.json()) as { files?: Array<{ id: string; name: string }> };
      if (listData.files?.[0]?.id) {
        return listData.files[0].id;
      }
    }

    const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
    if (!createRes.ok) {
      const txt = await createRes.text();
      throw new Error(`Failed to create Google Drive folder "${name}": ${txt}`);
    }
    const created = (await createRes.json()) as { id: string };
    return created.id;
  }

  /**
   * Uploads a backup archive via Google Drive API v3 Resumable Upload in 8 MB chunks,
   * supporting multi-GB backups cleanly and verifying Google's returned md5Checksum.
   */
  private async uploadViaGdriveApi(
    backup: BackupRecord,
    onProgress?: (p: CloudUploadProgress) => void,
  ): Promise<CloudUploadResult> {
    const settings = this.store.getSettings();
    const token = await this.getValidAccessToken();
    const rootName = settings.cloud.gdriveApi.folderName.trim() || 'MinecraftServerManager';
    const rootFolderId = await this.ensureDriveFolder(token, rootName);
    const serverFolderName = sanitizeSegment(backup.folderSlug || backup.serverName);
    const serverFolderId = await this.ensureDriveFolder(token, serverFolderName, rootFolderId);

    const stat = fs.statSync(backup.localPath);
    const totalBytes = stat.size;

    // 1. Initiate resumable upload session
    const initRes = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,md5Checksum,size',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/zip',
          'X-Upload-Content-Length': String(totalBytes),
        },
        body: JSON.stringify({
          name: backup.fileName,
          parents: [serverFolderId],
          description: `Minecraft Server Manager backup (${backup.profile}) | SHA-256: ${backup.sha256}`,
        }),
      },
    );

    if (!initRes.ok) {
      const txt = await initRes.text();
      throw new Error(`Failed to initiate Google Drive resumable upload (${initRes.status}): ${txt}`);
    }

    const uploadUrl = initRes.headers.get('location');
    if (!uploadUrl) {
      throw new Error('Google Drive did not return a resumable upload Location header.');
    }

    // 2. Stream file in 8 MB chunks with retry
    const fd = fs.openSync(backup.localPath, 'r');
    let offset = 0;
    let uploadedFile: { id: string; name: string; md5Checksum?: string } | null = null;

    try {
      while (offset < totalBytes) {
        const chunkLen = Math.min(CHUNK_SIZE, totalBytes - offset);
        const buf = Buffer.allocUnsafe(chunkLen);
        const bytesRead = fs.readSync(fd, buf, 0, chunkLen, offset);
        const slice = bytesRead === chunkLen ? buf : buf.subarray(0, bytesRead);
        const endByte = offset + bytesRead - 1;

        let chunkOk = false;
        let lastErr = '';

        for (let attempt = 1; attempt <= 3; attempt++) {
          const putRes = await fetch(uploadUrl, {
            method: 'PUT',
            headers: {
              'Content-Length': String(bytesRead),
              'Content-Range': `bytes ${offset}-${endByte}/${totalBytes}`,
            },
            body: new Uint8Array(slice),
          });

          if (putRes.status === 308) {
            chunkOk = true;
            break;
          }
          if (putRes.status === 200 || putRes.status === 201) {
            uploadedFile = (await putRes.json()) as { id: string; name: string; md5Checksum?: string };
            chunkOk = true;
            break;
          }

          lastErr = `HTTP ${putRes.status}: ${await putRes.text()}`;
          await new Promise((r) => setTimeout(r, attempt * 1500));
        }

        if (!chunkOk) {
          throw new Error(`Google Drive chunk upload failed at byte ${offset}: ${lastErr}`);
        }

        offset += bytesRead;
        onProgress?.({
          bytesUploaded: offset,
          totalBytes,
          percent: Math.min(100, Math.round((offset / Math.max(1, totalBytes)) * 100)),
        });
      }
    } finally {
      fs.closeSync(fd);
    }

    if (!uploadedFile?.id) {
      throw new Error('Upload completed without receiving Google Drive file metadata.');
    }

    const md5Verified = Boolean(
      uploadedFile.md5Checksum &&
        backup.md5 &&
        uploadedFile.md5Checksum.toLowerCase() === backup.md5.toLowerCase(),
    );

    if (uploadedFile.md5Checksum && backup.md5 && !md5Verified) {
      throw new Error(
        `Google Drive MD5 mismatch! Local=${backup.md5}, Drive=${uploadedFile.md5Checksum}.`,
      );
    }

    // 3. Apply remote retention safely AFTER upload & MD5 verification succeed
    await this.pruneRemoteGdriveBackups(token, serverFolderId, settings.cloud.remoteRetentionCount);

    return {
      provider: 'gdrive-api',
      remoteId: uploadedFile.id,
      remotePath: `${rootName}/${serverFolderName}/${backup.fileName}`,
      md5Verified,
    };
  }

  private async pruneRemoteGdriveBackups(
    token: string,
    serverFolderId: string,
    retentionCount: number,
  ): Promise<void> {
    if (retentionCount < 1) return;
    const q = `'${serverFolderId}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'`;
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime%20desc&fields=files(id,name,createdTime)&pageSize=100`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return;
    const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
    const files = data.files ?? [];
    if (files.length <= retentionCount) return;

    const toDelete = files.slice(Math.max(1, retentionCount));
    for (const f of toDelete) {
      await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
  }

  /**
   * Downloads a backup archive from Google Drive API to a local destination path
   * atomically via `.tmp` -> rename, reporting live download progress.
   */
  async downloadFromGdriveApi(
    remoteFileId: string,
    destPath: string,
    expectedBytes = 0,
    onProgress?: (p: CloudUploadProgress) => void,
  ): Promise<void> {
    const token = await this.getValidAccessToken();
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(remoteFileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download backup from Google Drive (${res.status}).`);
    }

    const headerLen = parseInt(res.headers.get('content-length') || '0', 10) || 0;
    const totalBytes = headerLen || expectedBytes;

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.download.tmp`;
    const writer = fs.createWriteStream(tmpPath);
    const reader = res.body.getReader();
    let downloaded = 0;
    let lastEmit = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const buf = Buffer.from(value);
          if (!writer.write(buf)) {
            await new Promise<void>((resolve) => writer.once('drain', resolve));
          }
          downloaded += buf.length;
          const now = Date.now();
          if (onProgress && (now - lastEmit >= 200 || (totalBytes > 0 && downloaded >= totalBytes))) {
            lastEmit = now;
            onProgress({
              bytesUploaded: downloaded,
              totalBytes: totalBytes || downloaded,
              percent:
                totalBytes > 0
                  ? Math.min(100, Math.round((downloaded / totalBytes) * 100))
                  : 50,
            });
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        writer.end(() => resolve());
        writer.on('error', reject);
      });
      fs.renameSync(tmpPath, destPath);
    } catch (err) {
      writer.destroy();
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  /**
   * Restores a backup archive from any configured cloud provider (`gdrive-api`,
   * `gdrive-folder`, or `rclone`) to a local file atomically.
   */
  async downloadBackup(
    backup: BackupRecord,
    destPath: string,
    onProgress?: (p: CloudUploadProgress) => void,
  ): Promise<void> {
    const provider = backup.cloudSync.provider ?? this.store.getSettings().cloud.provider;
    if (!provider || provider === 'none') {
      throw new Error('No cloud backup provider is associated with this backup.');
    }

    if (provider === 'gdrive-api') {
      if (!backup.cloudSync.remoteId) {
        throw new Error('Missing Google Drive file ID for this cloud backup.');
      }
      await this.downloadFromGdriveApi(
        backup.cloudSync.remoteId,
        destPath,
        backup.sizeBytes,
        onProgress,
      );
      return;
    }

    if (provider === 'gdrive-folder') {
      const srcPath = backup.cloudSync.remotePath;
      if (!srcPath || !fs.existsSync(srcPath)) {
        throw new Error(`Mirrored backup not found in Google Drive folder: ${srcPath || '(unknown)'}`);
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const tmpPath = `${destPath}.download.tmp`;
      const totalBytes = fs.statSync(srcPath).size;
      try {
        await new Promise<void>((resolve, reject) => {
          let copied = 0;
          const rs = fs.createReadStream(srcPath);
          const ws = fs.createWriteStream(tmpPath);
          rs.on('data', (chunk) => {
            copied += chunk.length;
            onProgress?.({
              bytesUploaded: copied,
              totalBytes,
              percent: Math.min(100, Math.round((copied / Math.max(1, totalBytes)) * 100)),
            });
          });
          rs.on('error', reject);
          ws.on('error', reject);
          ws.on('finish', resolve);
          rs.pipe(ws);
        });
        fs.renameSync(tmpPath, destPath);
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        throw err;
      }
      return;
    }

    if (provider === 'rclone') {
      const settings = this.store.getSettings();
      const binary = settings.cloud.rclone.binaryPath.trim() || 'rclone';
      const remotePath = backup.cloudSync.remotePath;
      if (!remotePath) {
        throw new Error('Missing rclone remote path for this backup.');
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const tmpPath = `${destPath}.download.tmp`;
      const totalBytes = backup.sizeBytes || 1;
      try {
        await new Promise<void>((resolve, reject) => {
          const proc = spawn(binary, ['copyto', remotePath, tmpPath, '--stats=1s', '--stats-one-line'], {
            windowsHide: true,
          });
          let stderr = '';
          proc.stdout?.on('data', (d: Buffer) => {
            const m = /(\d+)%/.exec(d.toString('utf8'));
            if (m?.[1]) {
              const pct = Math.min(100, parseInt(m[1], 10));
              onProgress?.({
                bytesUploaded: Math.round((pct / 100) * totalBytes),
                totalBytes,
                percent: pct,
              });
            }
          });
          proc.stderr?.on('data', (d: Buffer) => {
            stderr += d.toString('utf8');
          });
          proc.on('error', (err) => reject(new Error(`Failed to run rclone: ${err.message}`)));
          proc.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`rclone download exited with code ${code}: ${stderr.slice(-400)}`));
          });
        });
        fs.renameSync(tmpPath, destPath);
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        throw err;
      }
    }
  }

  /**
   * Mirrors a verified local backup atomically into a Google Drive for Desktop
   * synced folder (e.g. `G:\My Drive\MinecraftBackups`).
   */
  private async uploadViaGdriveFolder(
    backup: BackupRecord,
    onProgress?: (p: CloudUploadProgress) => void,
  ): Promise<CloudUploadResult> {
    const settings = this.store.getSettings();
    const mirrorRoot = settings.cloud.gdriveFolder.mirrorPath.trim();
    if (!mirrorRoot) {
      throw new Error('Google Drive mirror folder path is not configured in Settings.');
    }

    const serverDir = path.join(mirrorRoot, sanitizeSegment(backup.folderSlug || backup.serverName));
    fs.mkdirSync(serverDir, { recursive: true });
    const destZip = path.join(serverDir, backup.fileName);
    const tmpZip = `${destZip}.tmp`;
    const totalBytes = fs.statSync(backup.localPath).size;

    await new Promise<void>((resolve, reject) => {
      let copied = 0;
      const rs = fs.createReadStream(backup.localPath);
      const ws = fs.createWriteStream(tmpZip);
      rs.on('data', (chunk) => {
        copied += chunk.length;
        onProgress?.({
          bytesUploaded: copied,
          totalBytes,
          percent: Math.min(100, Math.round((copied / Math.max(1, totalBytes)) * 100)),
        });
      });
      rs.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      rs.pipe(ws);
    });

    const destMd5 = await computeFileMd5(tmpZip);
    if (backup.md5 && destMd5 !== backup.md5) {
      fs.unlinkSync(tmpZip);
      throw new Error('Mirror copy MD5 verification failed! Destination file was removed.');
    }
    fs.renameSync(tmpZip, destZip);

    // Also mirror the sidecar meta JSON if present
    const localMeta = backup.localPath.replace(/\.zip$/i, '.meta.json');
    if (fs.existsSync(localMeta)) {
      fs.copyFileSync(localMeta, destZip.replace(/\.zip$/i, '.meta.json'));
    }

    // Apply mirror folder retention safely
    const retention = settings.cloud.remoteRetentionCount;
    if (retention >= 1) {
      const zips = fs
        .readdirSync(serverDir)
        .filter((f) => /\.zip$/i.test(f))
        .map((f) => ({ name: f, mtime: fs.statSync(path.join(serverDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const old of zips.slice(Math.max(1, retention))) {
        try {
          fs.unlinkSync(path.join(serverDir, old.name));
          const oldMeta = path.join(serverDir, old.name.replace(/\.zip$/i, '.meta.json'));
          if (fs.existsSync(oldMeta)) fs.unlinkSync(oldMeta);
        } catch {
          // ignore
        }
      }
    }

    return {
      provider: 'gdrive-folder',
      remotePath: destZip,
      md5Verified: true,
    };
  }

  private async uploadViaRclone(
    backup: BackupRecord,
    onProgress?: (p: CloudUploadProgress) => void,
  ): Promise<CloudUploadResult> {
    const settings = this.store.getSettings();
    const binary = settings.cloud.rclone.binaryPath.trim() || 'rclone';
    const remoteBase = settings.cloud.rclone.remotePath.trim();
    if (!remoteBase) {
      throw new Error('rclone remote path is not configured (e.g. gdrive:MinecraftBackups).');
    }

    const remoteDest = `${remoteBase.replace(/\/+$/, '')}/${sanitizeSegment(backup.folderSlug || backup.serverName)}`;
    const totalBytes = fs.statSync(backup.localPath).size;

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(binary, ['copy', backup.localPath, remoteDest, '--stats=1s', '--stats-one-line'], {
        windowsHide: true,
      });
      let stderr = '';
      proc.stdout?.on('data', (d: Buffer) => {
        const m = /(\d+)%/.exec(d.toString('utf8'));
        if (m?.[1]) {
          const pct = Math.min(100, parseInt(m[1], 10));
          onProgress?.({
            bytesUploaded: Math.round((pct / 100) * totalBytes),
            totalBytes,
            percent: pct,
          });
        }
      });
      proc.stderr?.on('data', (d: Buffer) => {
        stderr += d.toString('utf8');
      });
      proc.on('error', (err) => reject(new Error(`Failed to run rclone: ${err.message}`)));
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`rclone exited with code ${code}: ${stderr.slice(-400)}`));
      });
    });

    return {
      provider: 'rclone',
      remotePath: `${remoteDest}/${backup.fileName}`,
      md5Verified: true,
    };
  }

  async uploadBackup(
    backup: BackupRecord,
    onProgress?: (p: CloudUploadProgress) => void,
  ): Promise<CloudUploadResult> {
    const provider = this.store.getSettings().cloud.provider;
    if (provider === 'none') {
      throw new Error('No Google Drive backup provider is enabled. Configure one in Settings → Google Drive.');
    }
    if (!fs.existsSync(backup.localPath)) {
      throw new Error(`Local backup file not found: ${backup.localPath}`);
    }

    if (provider === 'gdrive-api') {
      return this.uploadViaGdriveApi(backup, onProgress);
    }
    if (provider === 'gdrive-folder') {
      return this.uploadViaGdriveFolder(backup, onProgress);
    }
    return this.uploadViaRclone(backup, onProgress);
  }
}
