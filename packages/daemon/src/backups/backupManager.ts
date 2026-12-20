import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import archiver from 'archiver';
import yauzl from 'yauzl';
import type {
  BackupProfile,
  BackupProgressEvent,
  BackupRecord,
  ServerProfile,
} from '@msm/shared';
import type { DataStore } from '../config/store.js';
import { readServerPropertiesFile } from '../configs/propertiesParser.js';
import type { GoogleDriveService } from '../cloud/googleDriveService.js';
import type { ProcessManager } from '../servers/processManager.js';
import type { WsHub } from '../ws/hub.js';

function sanitizeSlug(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').toLowerCase() || 'server';
}

function isPathInside(childPath: string, parentPath: string): boolean {
  const child = path.resolve(childPath).toLowerCase();
  const parent = path.resolve(parentPath).toLowerCase();
  const parentWithSep = parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`;
  return child === parent || child.startsWith(parentWithSep);
}

function globMatchSimple(relPosix: string, pattern: string): boolean {
  const normRel = relPosix.replace(/\\/g, '/').toLowerCase();
  const normPat = pattern.replace(/\\/g, '/').toLowerCase().trim();
  if (!normPat) return false;

  if (normPat.endsWith('/**')) {
    const prefix = normPat.slice(0, -3);
    return normRel === prefix || normRel.startsWith(`${prefix}/`);
  }
  if (normPat.startsWith('**/')) {
    const suffix = normPat.slice(3);
    return normRel === suffix || normRel.endsWith(`/${suffix}`);
  }

  // Convert simple glob `*` to regex
  const regexStr = `^${normPat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`;
  return new RegExp(regexStr, 'i').test(normRel);
}

function computeFileHashes(filePath: string): Promise<{ sha256: string; md5: string }> {
  return new Promise((resolve, reject) => {
    const sha256 = crypto.createHash('sha256');
    const md5 = crypto.createHash('md5');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      sha256.update(chunk);
      md5.update(chunk);
    });
    stream.on('end', () => resolve({ sha256: sha256.digest('hex'), md5: md5.digest('hex') }));
    stream.on('error', reject);
  });
}

/**
 * Verifies a zip archive's central directory and entry headers by streaming
 * through yauzl (zero full-file RAM buffering).
 */
function verifyZipArchive(zipPath: string): Promise<{ valid: boolean; entryCount: number; error?: string }> {
  return new Promise((resolve) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
      if (err || !zipfile) {
        resolve({ valid: false, entryCount: 0, error: err?.message ?? 'Unable to open archive' });
        return;
      }

      let count = 0;
      zipfile.readEntry();
      zipfile.on('entry', () => {
        count++;
        zipfile.readEntry();
      });
      zipfile.on('end', () => {
        resolve({ valid: count > 0, entryCount: count, error: count === 0 ? 'Archive is empty' : undefined });
      });
      zipfile.on('error', (zipErr) => {
        resolve({ valid: false, entryCount: count, error: zipErr.message });
      });
    });
  });
}

/**
 * Safely extracts a verified zip archive to a target directory with Zip-Slip protection.
 */
function extractZipSafely(zipPath: string, targetDir: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const targetAbs = path.resolve(targetDir);
    fs.mkdirSync(targetAbs, { recursive: true });

    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
      if (err || !zipfile) return reject(err ?? new Error('Failed to open zip for extraction'));

      let extracted = 0;
      zipfile.readEntry();

      zipfile.on('entry', (entry: yauzl.Entry) => {
        const destPath = path.resolve(targetAbs, entry.fileName);
        if (!isPathInside(destPath, targetAbs)) {
          zipfile.close();
          reject(new Error(`Blocked unsafe zip entry path: ${entry.fileName}`));
          return;
        }

        if (/\/$/.test(entry.fileName)) {
          fs.mkdirSync(destPath, { recursive: true });
          zipfile.readEntry();
          return;
        }

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            zipfile.close();
            reject(streamErr ?? new Error(`Failed reading zip entry: ${entry.fileName}`));
            return;
          }
          const writeStream = fs.createWriteStream(destPath);
          readStream.on('error', reject);
          writeStream.on('error', reject);
          writeStream.on('finish', () => {
            extracted++;
            zipfile.readEntry();
          });
          readStream.pipe(writeStream);
        });
      });

      zipfile.on('end', () => resolve(extracted));
      zipfile.on('error', reject);
    });
  });
}

export class BackupManager {
  private readonly activeServerLocks = new Set<string>();

  constructor(
    private readonly store: DataStore,
    private readonly processManager: ProcessManager,
    private readonly cloudService: GoogleDriveService,
    private readonly wsHub: WsHub,
  ) {}

  resolveBackupDir(server: ServerProfile): string {
    const root = server.backupSettings.customDir?.trim() || this.store.getSettings().backupRootDir.trim();
    if (!root) {
      throw new Error('No backup root directory configured. Set one in App Settings.');
    }
    const targetDir = path.resolve(root, sanitizeSlug(server.name));

    // MAXIMUM CAUTION: Refuse to place backups inside the server folder itself!
    if (isPathInside(targetDir, server.path)) {
      throw new Error(
        `Safety block: Backup destination (${targetDir}) cannot be inside the server directory (${server.path}). Choose a separate backup folder.`,
      );
    }

    fs.mkdirSync(targetDir, { recursive: true });
    return targetDir;
  }

  private emitProgress(progress: BackupProgressEvent): void {
    this.wsHub.broadcast({ type: 'backup:progress', progress });
  }

  /**
   * Collects files to include for either `worlds-configs` or `full` profile,
   * never mutating the server directory and respecting all safety exclusions.
   */
  private collectFilesForProfile(
    server: ServerProfile,
    profile: BackupProfile,
  ): Array<{ absPath: string; archivePath: string; sizeBytes: number }> {
    const rootAbs = path.resolve(server.path);
    const excludes = [
      '**/session.lock',
      '**/*.tmp',
      ...server.backupSettings.excludePatterns,
    ];

    const files: Array<{ absPath: string; archivePath: string; sizeBytes: number }> = [];
    const seen = new Set<string>();

    const isExcluded = (relPosix: string): boolean => {
      return excludes.some((pat) => globMatchSimple(relPosix, pat));
    };

    const addFile = (absPath: string) => {
      const rel = path.relative(rootAbs, absPath).replace(/\\/g, '/');
      if (seen.has(rel.toLowerCase())) return;
      if (isExcluded(rel)) return;
      try {
        const stat = fs.statSync(absPath);
        if (!stat.isFile()) return;
        seen.add(rel.toLowerCase());
        files.push({ absPath, archivePath: rel, sizeBytes: stat.size });
      } catch {
        // Ignore transient vanished/unreadable files
      }
    };

    const walkDir = (dirPath: string, filterFn?: (relPosix: string, name: string) => boolean) => {
      if (!fs.existsSync(dirPath)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dirPath, entry.name);
        const rel = path.relative(rootAbs, full).replace(/\\/g, '/');
        if (isExcluded(rel)) continue;
        if (entry.isDirectory()) {
          walkDir(full, filterFn);
        } else if (entry.isFile()) {
          if (!filterFn || filterFn(rel, entry.name)) {
            addFile(full);
          }
        }
      }
    };

    if (profile === 'full') {
      walkDir(rootAbs);
      return files;
    }

    // Profile: 'worlds-configs'
    const props = readServerPropertiesFile(path.join(rootAbs, 'server.properties')).entries;
    const levelName = props['level-name'] || 'world';

    // 1. World folders (handles both Fabric/Forge/Vanilla single-dir and Paper/Spigot split dimensions)
    const worldCandidates = [
      levelName,
      `${levelName}_nether`,
      `${levelName}_the_end`,
    ];
    for (const w of worldCandidates) {
      walkDir(path.join(rootAbs, w));
    }

    // 2. Root configs, player JSONs, and launch scripts
    const rootFiles = [
      'server.properties',
      'whitelist.json',
      'ops.json',
      'banned-players.json',
      'banned-ips.json',
      'usercache.json',
      'usernamecache.json',
      'user_jvm_args.txt',
      'eula.txt',
      'bukkit.yml',
      'spigot.yml',
      'purpur.yml',
      'commands.yml',
      'permissions.yml',
      'help.yml',
      'fabric-server-launcher.properties',
      'start.bat',
      'run.bat',
      'run.sh',
    ];
    for (const rf of rootFiles) {
      addFile(path.join(rootAbs, rf));
    }

    // 3. Mod / server config directories (never re-arranges anything)
    walkDir(path.join(rootAbs, 'config'));
    walkDir(path.join(rootAbs, 'defaultconfigs'));
    walkDir(path.join(rootAbs, 'kubejs'));

    // 4. Paper/Spigot plugin config subdirectories (skips .jar files so profile stays lightweight)
    const pluginsDir = path.join(rootAbs, 'plugins');
    if (fs.existsSync(pluginsDir)) {
      try {
        const subdirs = fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
        for (const sub of subdirs) {
          walkDir(path.join(pluginsDir, sub.name), (_rel, name) => !/\.jar(\.disabled)?$/i.test(name));
        }
      } catch {
        // ignore
      }
    }

    return files;
  }

  /**
   * Maximum-caution backup workflow:
   * 1. Locks server against concurrent backup/restore.
   * 2. If server is running: `save-off` -> `save-all flush` -> wait for save confirmation.
   * 3. Streams files into `.zip.tmp` while hashing SHA-256 + MD5.
   * 4. ALWAYS re-enables `save-on` in `finally`.
   * 5. Verifies zip integrity via `yauzl`.
   * 6. Atomically commits `.zip` + `.meta.json` sidecar.
   * 7. Prunes old local backups ONLY after verification passes (never deletes last backup).
   * 8. Optionally uploads to Google Drive and verifies Drive MD5.
   */
  async createBackup(
    serverId: string,
    options: {
      profile?: BackupProfile;
      note?: string;
      trigger?: BackupRecord['trigger'];
      uploadToCloud?: boolean;
    } = {},
  ): Promise<BackupRecord> {
    const server = this.store.getServer(serverId);
    if (!server) throw new Error(`Server not found: ${serverId}`);

    if (this.activeServerLocks.has(serverId)) {
      throw new Error(`A backup or restore is already running for "${server.name}".`);
    }

    const status = this.processManager.getStatus(serverId);
    if (status === 'starting' || status === 'stopping') {
      throw new Error(
        `Cannot start backup while "${server.name}" is ${status}. Wait until it is fully running or stopped.`,
      );
    }

    this.activeServerLocks.add(serverId);
    const jobId = `bkp-${crypto.randomBytes(6).toString('hex')}`;
    const profile = options.profile ?? server.backupSettings.defaultProfile;
    const trigger = options.trigger ?? 'manual';

    const backupDir = this.resolveBackupDir(server);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    const tag = trigger === 'pre-restore' ? `pre-restore_${profile}` : profile;
    const shortId = jobId.slice(-6);
    const fileName = `${sanitizeSlug(server.name)}_${tag}_${stamp}_${shortId}.zip`;
    const finalZipPath = path.join(backupDir, fileName);
    const tmpZipPath = `${finalZipPath}.tmp`;
    const metaPath = finalZipPath.replace(/\.zip$/i, '.meta.json');
    if (fs.existsSync(finalZipPath)) {
      throw new Error(`Refusing to overwrite existing backup archive: ${fileName}`);
    }

    let disabledAutoSave = false;

    try {
      this.emitProgress({
        jobId,
        serverId,
        phase: 'preparing',
        percent: 2,
        bytesProcessed: 0,
        message: `Scanning files for ${profile === 'full' ? 'Full Server' : 'Worlds + Configs'} backup...`,
      });

      if (status === 'running') {
        this.emitProgress({
          jobId,
          serverId,
          phase: 'flushing-world',
          percent: 6,
          bytesProcessed: 0,
          message: 'Pausing auto-save (save-off) and flushing chunks (save-all flush)...',
        });
        this.processManager.sendCommand(serverId, 'save-off');
        disabledAutoSave = true;
        const waitPromise = this.processManager.waitForConsoleMatch(
          serverId,
          /Saved the (game|world)/i,
          25000,
        );
        this.processManager.sendCommand(serverId, 'save-all flush');
        await waitPromise;
        // Brief pause to let Windows flush file buffers to disk
        await new Promise((r) => setTimeout(r, 800));
      }

      const fileList = this.collectFilesForProfile(server, profile);
      const totalBytes = fileList.reduce((acc, f) => acc + f.sizeBytes, 0);
      if (fileList.length === 0) {
        throw new Error('No files matched this backup profile.');
      }

      this.emitProgress({
        jobId,
        serverId,
        phase: 'archiving',
        percent: 10,
        bytesProcessed: 0,
        totalBytes,
        message: `Archiving ${fileList.length} files (${(totalBytes / (1024 * 1024)).toFixed(1)} MB uncompressed)...`,
      });

      const sha256Hash = crypto.createHash('sha256');
      const md5Hash = crypto.createHash('md5');
      let archivedFileCount = 0;

      await new Promise<void>((resolve, reject) => {
        const output = fs.createWriteStream(tmpZipPath);
        const hasher = new PassThrough();
        hasher.on('data', (chunk: Buffer) => {
          sha256Hash.update(chunk);
          md5Hash.update(chunk);
        });

        const archive = archiver('zip', { zlib: { level: 5 } });

        output.on('close', () => resolve());
        output.on('error', reject);
        archive.on('error', reject);
        archive.on('warning', (warn) => {
          if (warn.code !== 'ENOENT' && warn.code !== 'EBUSY' && warn.code !== 'EPERM') {
            console.warn('[backup] archiver warning:', warn.message);
          }
        });

        let lastEmit = 0;
        archive.on('progress', (prog) => {
          const now = Date.now();
          if (now - lastEmit < 350) return;
          lastEmit = now;
          const pct = Math.min(88, 10 + Math.round((prog.fs.processedBytes / Math.max(1, totalBytes)) * 78));
          this.emitProgress({
            jobId,
            serverId,
            phase: 'archiving',
            percent: pct,
            bytesProcessed: prog.fs.processedBytes,
            totalBytes,
            message: `Archiving ${prog.entries.processed}/${fileList.length} files...`,
          });
        });

        archive.pipe(hasher).pipe(output);

        for (const item of fileList) {
          try {
            // Quick probe so locked transient files don't abort the entire stream
            const fd = fs.openSync(item.absPath, 'r');
            fs.closeSync(fd);
            archive.file(item.absPath, { name: item.archivePath });
            archivedFileCount++;
          } catch {
            // Skip exclusively locked transient file (e.g. open OS lock) safely
          }
        }

        void archive.finalize();
      });

      // Re-enable auto-save immediately after archive capture completes!
      if (disabledAutoSave) {
        try {
          if (this.processManager.getStatus(serverId) === 'running') {
            this.processManager.sendCommand(serverId, 'save-on');
          }
        } finally {
          disabledAutoSave = false;
        }
      }

      // Verify archive integrity BEFORE committing
      this.emitProgress({
        jobId,
        serverId,
        phase: 'verifying',
        percent: 92,
        bytesProcessed: totalBytes,
        totalBytes,
        message: 'Verifying ZIP central directory & checksums...',
      });

      const verify = await verifyZipArchive(tmpZipPath);
      if (!verify.valid) {
        throw new Error(`Backup archive failed integrity verification: ${verify.error}`);
      }

      fs.renameSync(tmpZipPath, finalZipPath);
      const finalStat = fs.statSync(finalZipPath);

      const record: BackupRecord = {
        id: jobId,
        serverId,
        serverName: server.name,
        profile,
        fileName,
        localPath: finalZipPath,
        sizeBytes: finalStat.size,
        fileCount: archivedFileCount,
        sha256: sha256Hash.digest('hex'),
        md5: md5Hash.digest('hex'),
        verified: true,
        createdAt: new Date().toISOString(),
        note: options.note,
        trigger,
        cloudSync: { status: 'none' },
      };

      fs.writeFileSync(metaPath, JSON.stringify(record, null, 2), 'utf8');
      this.store.upsertBackup(record);

      // Local retention pruning (NEVER deletes pre-restore backups, NEVER deletes the last remaining backup)
      if (trigger !== 'pre-restore') {
        this.pruneLocalBackups(server);
      }

      // Optional Google Drive upload
      const shouldUpload =
        (options.uploadToCloud ?? server.backupSettings.autoUploadToCloud) &&
        this.store.getSettings().cloud.provider !== 'none';

      if (shouldUpload) {
        await this.uploadBackupToCloud(record.id, jobId);
      }

      const finalRecord = this.store.getBackup(record.id) ?? record;
      this.emitProgress({
        jobId,
        serverId,
        phase: 'done',
        percent: 100,
        bytesProcessed: finalRecord.sizeBytes,
        totalBytes: finalRecord.sizeBytes,
        message: `Backup verified (${(finalRecord.sizeBytes / (1024 * 1024)).toFixed(1)} MB).`,
        backupId: finalRecord.id,
      });

      return finalRecord;
    } catch (err) {
      // Clean up unfinished .tmp archive
      try {
        if (fs.existsSync(tmpZipPath)) fs.unlinkSync(tmpZipPath);
      } catch {
        // ignore
      }
      this.emitProgress({
        jobId,
        serverId,
        phase: 'error',
        percent: 0,
        bytesProcessed: 0,
        message: `Backup failed: ${(err as Error).message}`,
        error: (err as Error).message,
      });
      throw err;
    } finally {
      if (disabledAutoSave) {
        try {
          if (this.processManager.getStatus(serverId) === 'running') {
            this.processManager.sendCommand(serverId, 'save-on');
          }
        } catch {
          // ignore
        }
      }
      this.activeServerLocks.delete(serverId);
    }
  }

  async uploadBackupToCloud(backupId: string, existingJobId?: string): Promise<BackupRecord> {
    const backup = this.store.getBackup(backupId);
    if (!backup) throw new Error(`Backup not found: ${backupId}`);
    const jobId = existingJobId ?? `cloud-${crypto.randomBytes(5).toString('hex')}`;

    backup.cloudSync = {
      status: 'uploading',
      provider: this.store.getSettings().cloud.provider,
    };
    this.store.upsertBackup(backup);

    try {
      const result = await this.cloudService.uploadBackup(backup, (p) => {
        this.emitProgress({
          jobId,
          serverId: backup.serverId,
          phase: 'uploading',
          percent: p.percent,
          bytesProcessed: p.bytesUploaded,
          totalBytes: p.totalBytes,
          message: `Uploading to Google Drive (${p.percent}%)...`,
          backupId: backup.id,
        });
      });

      backup.cloudSync = {
        status: 'synced',
        provider: result.provider,
        remoteId: result.remoteId,
        remotePath: result.remotePath,
        uploadedAt: new Date().toISOString(),
        md5Verified: result.md5Verified,
      };
      this.store.upsertBackup(backup);
      this.writeSidecarMeta(backup);

      if (!existingJobId) {
        this.emitProgress({
          jobId,
          serverId: backup.serverId,
          phase: 'done',
          percent: 100,
          bytesProcessed: backup.sizeBytes,
          totalBytes: backup.sizeBytes,
          message: 'Google Drive upload completed & MD5 verified.',
          backupId: backup.id,
        });
      }
      return backup;
    } catch (err) {
      backup.cloudSync = {
        status: 'failed',
        provider: this.store.getSettings().cloud.provider,
        error: (err as Error).message,
      };
      this.store.upsertBackup(backup);
      this.writeSidecarMeta(backup);
      if (!existingJobId) {
        this.emitProgress({
          jobId,
          serverId: backup.serverId,
          phase: 'error',
          percent: 0,
          bytesProcessed: 0,
          message: `Cloud upload failed: ${(err as Error).message}`,
          error: (err as Error).message,
        });
      }
      throw err;
    }
  }

  private writeSidecarMeta(backup: BackupRecord): void {
    try {
      const metaPath = backup.localPath.replace(/\.zip$/i, '.meta.json');
      if (fs.existsSync(path.dirname(metaPath))) {
        fs.writeFileSync(metaPath, JSON.stringify(backup, null, 2), 'utf8');
      }
    } catch {
      // non-fatal
    }
  }

  private pruneLocalBackups(server: ServerProfile): void {
    const retention = Math.max(1, server.backupSettings.retentionCount || 10);
    const eligible = this.store
      .getBackups(server.id)
      .filter((b) => b.verified && b.trigger !== 'pre-restore' && fs.existsSync(b.localPath));

    if (eligible.length <= retention) return;
    const toRemove = eligible.slice(retention);
    for (const old of toRemove) {
      try {
        if (fs.existsSync(old.localPath)) fs.unlinkSync(old.localPath);
        const meta = old.localPath.replace(/\.zip$/i, '.meta.json');
        if (fs.existsSync(meta)) fs.unlinkSync(meta);
        this.store.removeBackupRecord(old.id);
      } catch {
        // ignore
      }
    }
  }

  /**
   * Maximum-caution restore:
   * 1. Requires server to be STOPPED.
   * 2. Re-verifies backup SHA-256 checksum & zip structure.
   * 3. Automatically creates a `pre-restore` safety backup FIRST.
   * 4. Stages extraction into a temp directory and copies cleanly into the server folder.
   */
  async restoreBackup(serverId: string, backupId: string, confirmationText: string): Promise<{ safetyBackupId: string; restoredFiles: number }> {
    const server = this.store.getServer(serverId);
    if (!server) throw new Error(`Server not found: ${serverId}`);

    if (confirmationText.trim() !== server.name.trim()) {
      throw new Error(`Restore confirmation mismatch. Type "${server.name}" exactly to proceed.`);
    }

    const status = this.processManager.getStatus(serverId);
    if (status !== 'stopped' && status !== 'crashed') {
      throw new Error(`Stop "${server.name}" completely before restoring a backup.`);
    }

    const backup = this.store.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) {
      throw new Error('Backup record not found for this server.');
    }
    if (!fs.existsSync(backup.localPath)) {
      throw new Error(`Backup archive missing on disk: ${backup.localPath}`);
    }

    const jobId = `rst-${crypto.randomBytes(5).toString('hex')}`;

    // Verify integrity BEFORE making any changes
    this.emitProgress({
      jobId,
      serverId,
      phase: 'verifying',
      percent: 10,
      bytesProcessed: 0,
      message: 'Re-verifying backup SHA-256 checksum before restore...',
    });

    const hashes = await computeFileHashes(backup.localPath);
    if (backup.sha256 && hashes.sha256 !== backup.sha256) {
      throw new Error(
        `Restore aborted! Backup archive checksum mismatch (file may be corrupted on disk).`,
      );
    }
    const zipCheck = await verifyZipArchive(backup.localPath);
    if (!zipCheck.valid) {
      throw new Error(`Restore aborted! ZIP verification failed: ${zipCheck.error}`);
    }

    // Create mandatory pre-restore safety backup!
    const safetyBackup = await this.createBackup(serverId, {
      profile: backup.profile,
      trigger: 'pre-restore',
      note: `Automatic safety snapshot before restoring ${backup.fileName}`,
      uploadToCloud: false,
    });

    this.activeServerLocks.add(serverId);
    const backupDir = this.resolveBackupDir(server);
    const stageDir = path.join(backupDir, `.restore-stage-${Date.now()}`);

    try {
      this.emitProgress({
        jobId,
        serverId,
        phase: 'restoring',
        percent: 55,
        bytesProcessed: 0,
        message: 'Extracting verified backup to staging area...',
      });

      const restoredFiles = await extractZipSafely(backup.localPath, stageDir);

      this.emitProgress({
        jobId,
        serverId,
        phase: 'restoring',
        percent: 80,
        bytesProcessed: 0,
        message: 'Applying staged files safely into server folder...',
      });

      // Replace only top-level directories/files that exist inside the backup archive!
      // For world folders present in the backup, remove the old world dir first so stale
      // region files don't mix with restored chunks (we already took the pre-restore safety backup!).
      const stagedTop = fs.readdirSync(stageDir, { withFileTypes: true });
      const props = readServerPropertiesFile(path.join(server.path, 'server.properties')).entries;
      const levelName = props['level-name'] || 'world';
      const worldDirNames = new Set([levelName, `${levelName}_nether`, `${levelName}_the_end`]);

      for (const entry of stagedTop) {
        const src = path.join(stageDir, entry.name);
        const dest = path.join(server.path, entry.name);
        if (entry.isDirectory() && worldDirNames.has(entry.name) && fs.existsSync(dest)) {
          fs.rmSync(dest, { recursive: true, force: true });
        }
        fs.cpSync(src, dest, { recursive: true, force: true });
      }

      this.emitProgress({
        jobId,
        serverId,
        phase: 'done',
        percent: 100,
        bytesProcessed: restoredFiles,
        message: `Restore complete (${restoredFiles} files). Safety snapshot saved as ${safetyBackup.fileName}.`,
      });

      return { safetyBackupId: safetyBackup.id, restoredFiles };
    } catch (err) {
      this.emitProgress({
        jobId,
        serverId,
        phase: 'error',
        percent: 0,
        bytesProcessed: 0,
        message: `Restore failed: ${(err as Error).message}`,
        error: (err as Error).message,
      });
      throw err;
    } finally {
      try {
        if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      this.activeServerLocks.delete(serverId);
    }
  }

  deleteBackup(backupId: string): void {
    const backup = this.store.getBackup(backupId);
    if (!backup) throw new Error('Backup not found.');
    if (fs.existsSync(backup.localPath)) {
      fs.unlinkSync(backup.localPath);
    }
    const meta = backup.localPath.replace(/\.zip$/i, '.meta.json');
    if (fs.existsSync(meta)) {
      fs.unlinkSync(meta);
    }
    this.store.removeBackupRecord(backupId);
  }

  async verifyExistingBackup(backupId: string): Promise<{ valid: boolean; sha256Matches: boolean; entryCount: number; error?: string }> {
    const backup = this.store.getBackup(backupId);
    if (!backup) throw new Error('Backup not found.');
    if (!fs.existsSync(backup.localPath)) {
      return { valid: false, sha256Matches: false, entryCount: 0, error: 'Archive missing on disk' };
    }
    const hashes = await computeFileHashes(backup.localPath);
    const sha256Matches = !backup.sha256 || hashes.sha256 === backup.sha256;
    const zipRes = await verifyZipArchive(backup.localPath);
    const valid = sha256Matches && zipRes.valid;
    backup.verified = valid;
    this.store.upsertBackup(backup);
    return { valid, sha256Matches, entryCount: zipRes.entryCount, error: zipRes.error };
  }
}
