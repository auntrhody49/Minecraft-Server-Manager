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

export function sanitizeSlug(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').slice(0, 64) || 'server';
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

  const regexStr = `^${normPat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`;
  return new RegExp(regexStr, 'i').test(normRel);
}

/**
 * Identifies critical Minecraft world & core config files that must NEVER be
 * silently skipped if locked during backup capture.
 */
export function isCriticalWorldFile(archivePath: string): boolean {
  const norm = archivePath.replace(/\\/g, '/').toLowerCase();
  return (
    /(^|\/)level\.dat(_old)?$/.test(norm) ||
    /(^|\/)(region|entities|poi)\/[^/]+\.mca$/.test(norm) ||
    /(^|\/)(dim-?1|dimensions\/.+)\/(region|entities|poi)\/[^/]+\.mca$/.test(norm) ||
    /(^|\/)playerdata\/[^/]+\.dat$/.test(norm) ||
    /(^|\/)data\/[^/]+\.dat$/.test(norm) ||
    norm === 'server.properties'
  );
}

async function probeFileReadableWithRetry(
  filePath: string,
  maxAttempts: number,
  delayMs: number,
): Promise<{ ok: boolean; error?: string }> {
  let lastError = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const fd = fs.openSync(filePath, 'r');
      fs.closeSync(fd);
      return { ok: true };
    } catch (err) {
      lastError = (err as Error).message;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  return { ok: false, error: lastError };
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
 * Verifies a zip archive's central directory AND optionally test-decompresses
 * every entry stream (validating DEFLATE stream + CRC-32 + uncompressed sizes
 * in O(1) memory) plus optional critical-entry presence check.
 */
export function verifyZipArchive(
  zipPath: string,
  options: { verifyStreams?: boolean; requirePattern?: RegExp } = {},
): Promise<{ valid: boolean; entryCount: number; matchedPattern?: boolean; error?: string }> {
  const verifyStreams = options.verifyStreams ?? true;

  return new Promise((resolve) => {
    let settled = false;
    const done = (res: {
      valid: boolean;
      entryCount: number;
      matchedPattern?: boolean;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    yauzl.open(
      zipPath,
      { lazyEntries: true, autoClose: true, validateEntrySizes: true },
      (err, zipfile) => {
        if (err || !zipfile) {
          done({ valid: false, entryCount: 0, error: err?.message ?? 'Unable to open archive' });
          return;
        }

        let count = 0;
        let matchedPattern = !options.requirePattern;

        zipfile.readEntry();
        zipfile.on('entry', (entry: yauzl.Entry) => {
          count++;
          if (options.requirePattern && options.requirePattern.test(entry.fileName)) {
            matchedPattern = true;
          }

          if (!verifyStreams || /\/$/.test(entry.fileName)) {
            zipfile.readEntry();
            return;
          }

          zipfile.openReadStream(entry, (streamErr, readStream) => {
            if (streamErr || !readStream) {
              zipfile.close();
              done({
                valid: false,
                entryCount: count,
                error: `Corrupt ZIP entry "${entry.fileName}": ${streamErr?.message ?? 'unreadable stream'}`,
              });
              return;
            }

            readStream.on('data', () => {
              // Drain decompressed bytes through zlib + yauzl size/CRC verification
            });
            readStream.on('error', (readErr) => {
              zipfile.close();
              done({
                valid: false,
                entryCount: count,
                error: `Decompression/CRC error in "${entry.fileName}": ${readErr.message}`,
              });
            });
            readStream.on('end', () => {
              zipfile.readEntry();
            });
          });
        });

        zipfile.on('end', () => {
          if (count === 0) {
            done({ valid: false, entryCount: 0, error: 'Archive is empty' });
            return;
          }
          if (!matchedPattern) {
            done({
              valid: false,
              entryCount: count,
              matchedPattern: false,
              error: 'Archive is missing expected Minecraft world data (level.dat)',
            });
            return;
          }
          done({ valid: true, entryCount: count, matchedPattern: true });
        });

        zipfile.on('error', (zipErr) => {
          done({ valid: false, entryCount: count, error: zipErr.message });
        });
      },
    );
  });
}

/**
 * Safely extracts a verified zip archive to a target directory with Zip-Slip protection.
 */
function extractZipSafely(zipPath: string, targetDir: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const targetAbs = path.resolve(targetDir);
    fs.mkdirSync(targetAbs, { recursive: true });

    yauzl.open(
      zipPath,
      { lazyEntries: true, autoClose: true, validateEntrySizes: true },
      (err, zipfile) => {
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
      },
    );
  });
}

/**
 * Finds all world directories in a server root: `<level-name>`, `<level-name>_nether`,
 * `<level-name>_the_end`, PLUS any extra top-level directory containing a `level.dat`
 * (e.g. Multiverse-Core or custom plugin worlds).
 */
export function discoverWorldDirectories(serverRoot: string): string[] {
  const rootAbs = path.resolve(serverRoot);
  const props = readServerPropertiesFile(path.join(rootAbs, 'server.properties')).entries;
  const levelName = props['level-name'] || 'world';

  const found = new Set<string>([levelName, `${levelName}_nether`, `${levelName}_the_end`]);
  try {
    const entries = fs.readdirSync(rootAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (fs.existsSync(path.join(rootAbs, entry.name, 'level.dat'))) {
        found.add(entry.name);
      }
    }
  } catch {
    // ignore
  }

  return Array.from(found).filter((name) => {
    const full = path.join(rootAbs, name);
    try {
      return fs.existsSync(full) && fs.statSync(full).isDirectory();
    } catch {
      return false;
    }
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

  /**
   * Returns a stable backup subfolder slug for a server, locking it onto
   * `server.backupSettings.folderSlug` on first use so renaming the server's
   * display name never splits local or Google Drive backup folders.
   */
  ensureFolderSlug(server: ServerProfile): string {
    if (server.backupSettings.folderSlug?.trim()) {
      return sanitizeSlug(server.backupSettings.folderSlug);
    }
    const slug = sanitizeSlug(server.name);
    const stored = this.store.getServer(server.id);
    if (stored && !stored.backupSettings.folderSlug) {
      stored.backupSettings = { ...stored.backupSettings, folderSlug: slug };
      this.store.upsertServer(stored);
    }
    server.backupSettings.folderSlug = slug;
    return slug;
  }

  resolveBackupDir(server: ServerProfile): string {
    const root = server.backupSettings.customDir?.trim() || this.store.getSettings().backupRootDir.trim();
    if (!root) {
      throw new Error('No backup root directory configured. Set one in App Settings.');
    }
    const slug = this.ensureFolderSlug(server);
    const targetDir = path.resolve(root, slug);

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
    // 1. All world folders (default level-name, Paper split dimensions, AND any extra Multiverse/custom level.dat dirs)
    const worldDirs = discoverWorldDirectories(rootAbs);
    for (const w of worldDirs) {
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
   * 3. Retries & strictly validates readability of all critical world files (never silently skips locked world chunks).
   * 4. Streams files into `.zip.tmp` while hashing SHA-256 + MD5.
   * 5. ALWAYS re-enables `save-on` in `finally`.
   * 6. Verifies ZIP central directory AND decompresses every entry stream (CRC-32 + sizes) BEFORE committing.
   * 7. Atomically commits `.zip` + `.meta.json` sidecar.
   * 8. Prunes old local backups safely (preserves cloud-synced records as Cloud-Only; never deletes pre-restore or last backup).
   * 9. Optionally uploads to Google Drive without failing the local verified backup on transient cloud errors.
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

    const folderSlug = this.ensureFolderSlug(server);
    const backupDir = this.resolveBackupDir(server);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    const tag = trigger === 'pre-restore' ? `pre-restore_${profile}` : profile;
    const shortId = jobId.slice(-6);
    const fileName = `${folderSlug}_${tag}_${stamp}_${shortId}.zip`;
    const finalZipPath = path.join(backupDir, fileName);
    const tmpZipPath = `${finalZipPath}.tmp`;
    const metaPath = finalZipPath.replace(/\.zip$/i, '.meta.json');
    if (fs.existsSync(finalZipPath)) {
      throw new Error(`Refusing to overwrite existing backup archive: ${fileName}`);
    }

    let disabledAutoSave = false;
    const warnings: string[] = [];
    const skippedFiles: string[] = [];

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
        const flushed = await waitPromise;
        if (!flushed) {
          warnings.push('Console flush confirmation timed out after 25s; waited extra settle buffer before archiving.');
          await new Promise((r) => setTimeout(r, 1800));
        } else {
          // Brief pause to let Windows flush file buffers to disk
          await new Promise((r) => setTimeout(r, 800));
        }
      }

      const fileList = this.collectFilesForProfile(server, profile);
      const totalBytes = fileList.reduce((acc, f) => acc + f.sizeBytes, 0);
      if (fileList.length === 0) {
        throw new Error('No files matched this backup profile.');
      }

      const hasWorldLevelDatOnDisk = fileList.some((f) => /(^|\/)level\.dat$/i.test(f.archivePath));

      // Validate file readability BEFORE piping: retry & fail loudly for critical world files!
      const readableFiles: Array<{ absPath: string; archivePath: string; sizeBytes: number }> = [];
      for (const item of fileList) {
        const critical = isCriticalWorldFile(item.archivePath);
        const probe = await probeFileReadableWithRetry(item.absPath, critical ? 4 : 1, 250);
        if (probe.ok) {
          readableFiles.push(item);
        } else if (critical) {
          throw new Error(
            `Cannot create complete backup: critical world/config file "${item.archivePath}" is locked or unreadable (${probe.error}).`,
          );
        } else {
          skippedFiles.push(item.archivePath);
        }
      }

      if (readableFiles.length === 0) {
        throw new Error('No readable files were available to archive.');
      }

      this.emitProgress({
        jobId,
        serverId,
        phase: 'archiving',
        percent: 10,
        bytesProcessed: 0,
        totalBytes,
        message: `Archiving ${readableFiles.length} files (${(totalBytes / (1024 * 1024)).toFixed(1)} MB uncompressed)...`,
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
          const pct = Math.min(86, 10 + Math.round((prog.fs.processedBytes / Math.max(1, totalBytes)) * 76));
          this.emitProgress({
            jobId,
            serverId,
            phase: 'archiving',
            percent: pct,
            bytesProcessed: prog.fs.processedBytes,
            totalBytes,
            message: `Archiving ${prog.entries.processed}/${readableFiles.length} files...`,
          });
        });

        archive.pipe(hasher).pipe(output);

        for (const item of readableFiles) {
          archive.file(item.absPath, { name: item.archivePath });
          archivedFileCount++;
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

      // Deep ZIP verification (central directory + stream decompression / CRC-32 + level.dat check) BEFORE committing!
      this.emitProgress({
        jobId,
        serverId,
        phase: 'verifying',
        percent: 90,
        bytesProcessed: totalBytes,
        totalBytes,
        message: 'Verifying ZIP stream integrity (CRC-32) & checksums...',
      });

      const verify = await verifyZipArchive(tmpZipPath, {
        verifyStreams: true,
        requirePattern: hasWorldLevelDatOnDisk ? /(^|\/)level\.dat$/i : undefined,
      });
      if (!verify.valid) {
        throw new Error(`Backup archive failed integrity verification: ${verify.error}`);
      }

      fs.renameSync(tmpZipPath, finalZipPath);
      const finalStat = fs.statSync(finalZipPath);

      const record: BackupRecord = {
        id: jobId,
        serverId,
        serverName: server.name,
        folderSlug,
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
        ...(skippedFiles.length > 0 ? { skippedFiles } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      };

      fs.writeFileSync(metaPath, JSON.stringify(record, null, 2), 'utf8');
      this.store.upsertBackup(record);

      // Local retention pruning (NEVER deletes pre-restore backups, NEVER deletes the last remaining local backup,
      // and preserves cloud-synced records as Cloud-Only!)
      if (trigger !== 'pre-restore') {
        this.pruneLocalBackups(server);
      }

      // Optional Google Drive upload — decoupled so a transient internet drop NEVER fails a valid local backup!
      const shouldUpload =
        (options.uploadToCloud ?? server.backupSettings.autoUploadToCloud) &&
        this.store.getSettings().cloud.provider !== 'none';

      let cloudErrorMsg: string | null = null;
      if (shouldUpload) {
        try {
          await this.uploadBackupToCloud(record.id, jobId);
        } catch (cloudErr) {
          cloudErrorMsg = (cloudErr as Error).message;
          this.wsHub.broadcast({
            type: 'toast',
            level: 'warning',
            title: 'Local Backup Saved — Cloud Sync Failed',
            message: `Local archive is verified on disk, but Google Drive upload failed: ${cloudErrorMsg}`,
          });
        }
      }

      const finalRecord = this.store.getBackup(record.id) ?? record;
      this.emitProgress({
        jobId,
        serverId,
        phase: 'done',
        percent: 100,
        bytesProcessed: finalRecord.sizeBytes,
        totalBytes: finalRecord.sizeBytes,
        message: cloudErrorMsg
          ? `Local backup verified (${(finalRecord.sizeBytes / (1024 * 1024)).toFixed(1)} MB), but cloud upload failed.`
          : `Backup verified (${(finalRecord.sizeBytes / (1024 * 1024)).toFixed(1)} MB).`,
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

  /**
   * Downloads a cloud-only backup back to the local backup directory, verifying
   * SHA-256/MD5 checksums and full ZIP stream integrity before committing.
   */
  async downloadBackupFromCloud(
    serverId: string,
    backupId: string,
    existingJobId?: string,
  ): Promise<BackupRecord> {
    const server = this.store.getServer(serverId);
    if (!server) throw new Error(`Server not found: ${serverId}`);
    const backup = this.store.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) {
      throw new Error('Backup record not found for this server.');
    }
    if (backup.cloudSync.status !== 'synced') {
      throw new Error('This backup is not synced to cloud storage.');
    }

    const backupDir = this.resolveBackupDir(server);
    const destPath =
      backup.localPath && !isPathInside(backup.localPath, server.path)
        ? backup.localPath
        : path.join(backupDir, path.basename(backup.fileName));
    const jobId = existingJobId ?? `dl-${crypto.randomBytes(5).toString('hex')}`;
    const acquireLock = !existingJobId;
    if (acquireLock) {
      if (this.activeServerLocks.has(serverId)) {
        throw new Error(`Another backup, restore, or download is already running for "${server.name}".`);
      }
      this.activeServerLocks.add(serverId);
    }

    try {
      this.emitProgress({
        jobId,
        serverId,
        phase: 'downloading',
        percent: 5,
        bytesProcessed: 0,
        totalBytes: backup.sizeBytes,
        message: `Downloading ${backup.fileName} from cloud...`,
        backupId: backup.id,
      });

      await this.cloudService.downloadBackup(backup, destPath, (p) => {
        this.emitProgress({
          jobId,
          serverId,
          phase: 'downloading',
          percent: Math.min(88, Math.max(5, Math.round(p.percent * 0.85))),
          bytesProcessed: p.bytesUploaded,
          totalBytes: p.totalBytes,
          message: `Downloading from cloud (${p.percent}%)...`,
          backupId: backup.id,
        });
      });

      this.emitProgress({
        jobId,
        serverId,
        phase: 'verifying',
        percent: 92,
        bytesProcessed: backup.sizeBytes,
        totalBytes: backup.sizeBytes,
        message: 'Verifying downloaded archive SHA-256 & ZIP CRC-32...',
        backupId: backup.id,
      });

      const hashes = await computeFileHashes(destPath);
      if (backup.sha256 && hashes.sha256 !== backup.sha256) {
        fs.unlinkSync(destPath);
        throw new Error('Downloaded cloud backup failed SHA-256 verification and was removed.');
      }
      if (backup.md5 && hashes.md5 !== backup.md5) {
        fs.unlinkSync(destPath);
        throw new Error('Downloaded cloud backup failed MD5 verification and was removed.');
      }
      const zipRes = await verifyZipArchive(destPath, { verifyStreams: true });
      if (!zipRes.valid) {
        fs.unlinkSync(destPath);
        throw new Error(`Downloaded cloud backup failed ZIP verification: ${zipRes.error}`);
      }

      backup.localPath = destPath;
      backup.sizeBytes = fs.statSync(destPath).size;
      backup.verified = true;
      this.store.upsertBackup(backup);
      this.writeSidecarMeta(backup);

      if (!existingJobId) {
        this.emitProgress({
          jobId,
          serverId,
          phase: 'done',
          percent: 100,
          bytesProcessed: backup.sizeBytes,
          totalBytes: backup.sizeBytes,
          message: `Downloaded & verified ${backup.fileName} locally.`,
          backupId: backup.id,
        });
      }

      return backup;
    } catch (err) {
      if (!existingJobId) {
        this.emitProgress({
          jobId,
          serverId,
          phase: 'error',
          percent: 0,
          bytesProcessed: 0,
          message: `Cloud download failed: ${(err as Error).message}`,
          error: (err as Error).message,
        });
      }
      throw err;
    } finally {
      if (acquireLock) {
        this.activeServerLocks.delete(serverId);
      }
    }
  }

  /**
   * Scans the server's backup directory for existing `.zip` backups (and `.meta.json`
   * sidecars) that aren't indexed yet — useful after reinstalling Windows, moving a
   * backup drive, or copying a backup ZIP manually from Google Drive.
   */
  async scanAndImportBackups(serverId: string): Promise<{ imported: number; total: number }> {
    const server = this.store.getServer(serverId);
    if (!server) throw new Error(`Server not found: ${serverId}`);

    const backupDir = this.resolveBackupDir(server);
    if (!fs.existsSync(backupDir)) {
      return { imported: 0, total: this.store.getBackups(serverId).length };
    }

    const existing = this.store.getBackups(serverId);
    const existingByPath = new Set(existing.map((b) => path.resolve(b.localPath).toLowerCase()));
    const existingByFile = new Map(existing.map((b) => [b.fileName.toLowerCase(), b]));

    const zipEntries = fs
      .readdirSync(backupDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.zip$/i.test(e.name));

    let imported = 0;

    for (const entry of zipEntries) {
      const fullPath = path.resolve(backupDir, entry.name);
      if (existingByPath.has(fullPath.toLowerCase())) continue;

      // Re-link existing cloud-only or relocated record if filename matches
      const matchedRecord = existingByFile.get(entry.name.toLowerCase());
      if (matchedRecord) {
        matchedRecord.localPath = fullPath;
        this.store.upsertBackup(matchedRecord);
        imported++;
        continue;
      }

      const metaPath = fullPath.replace(/\.zip$/i, '.meta.json');
      let sidecar: Partial<BackupRecord> | null = null;
      if (fs.existsSync(metaPath)) {
        try {
          sidecar = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<BackupRecord>;
        } catch {
          sidecar = null;
        }
      }

      const stat = fs.statSync(fullPath);
      const hashes = await computeFileHashes(fullPath);
      const zipRes = await verifyZipArchive(fullPath, { verifyStreams: true });
      const checksumOk = !sidecar?.sha256 || sidecar.sha256 === hashes.sha256;

      const inferredProfile: BackupProfile =
        sidecar?.profile === 'full' || /_full_/i.test(entry.name) ? 'full' : 'worlds-configs';
      const inferredTrigger: BackupRecord['trigger'] =
        sidecar?.trigger ?? (/pre-restore/i.test(entry.name) ? 'pre-restore' : 'manual');

      const record: BackupRecord = {
        id:
          sidecar?.id && !this.store.getBackup(sidecar.id)
            ? sidecar.id
            : `imp-${crypto.randomBytes(6).toString('hex')}`,
        serverId,
        serverName: server.name,
        folderSlug: this.ensureFolderSlug(server),
        profile: inferredProfile,
        fileName: entry.name,
        localPath: fullPath,
        sizeBytes: stat.size,
        fileCount: sidecar?.fileCount ?? zipRes.entryCount,
        sha256: hashes.sha256,
        md5: hashes.md5,
        verified: zipRes.valid && checksumOk,
        createdAt: sidecar?.createdAt ?? stat.mtime.toISOString(),
        note: sidecar?.note ?? 'Imported from backup folder',
        trigger: inferredTrigger,
        cloudSync: sidecar?.cloudSync ?? { status: 'none' },
      };

      this.store.upsertBackup(record);
      imported++;
    }

    return { imported, total: this.store.getBackups(serverId).length };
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

        // Preserve metadata record if backup is safely synced to cloud so user can still download/restore it!
        const hasCloudCopy =
          old.cloudSync.status === 'synced' &&
          Boolean(old.cloudSync.remoteId || old.cloudSync.remotePath);
        if (!hasCloudCopy) {
          this.store.removeBackupRecord(old.id);
        }
      } catch {
        // ignore
      }
    }
  }

  /**
   * Maximum-caution restore:
   * 1. Requires server to be STOPPED.
   * 2. If archive is Cloud-Only (pruned locally), automatically downloads & verifies it from cloud first!
   * 3. Re-verifies SHA-256 checksum & deep ZIP CRC-32 stream integrity.
   * 4. Automatically creates a `pre-restore` safety backup FIRST.
   * 5. Extracts to staging area with Zip-Slip protection, renames existing world folders to temp backup
   *    before copying, and automatically rolls back if any copy error occurs!
   */
  async restoreBackup(
    serverId: string,
    backupId: string,
    confirmationText: string,
  ): Promise<{ safetyBackupId: string; restoredFiles: number }> {
    const server = this.store.getServer(serverId);
    if (!server) throw new Error(`Server not found: ${serverId}`);

    if (confirmationText.trim() !== server.name.trim()) {
      throw new Error(`Restore confirmation mismatch. Type "${server.name}" exactly to proceed.`);
    }

    const status = this.processManager.getStatus(serverId);
    if (status !== 'stopped' && status !== 'crashed') {
      throw new Error(`Stop "${server.name}" completely before restoring a backup.`);
    }

    let backup = this.store.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) {
      throw new Error('Backup record not found for this server.');
    }

    const jobId = `rst-${crypto.randomBytes(5).toString('hex')}`;

    // If local archive was pruned or moved, pull it cleanly from cloud storage first!
    if (!fs.existsSync(backup.localPath)) {
      if (backup.cloudSync.status === 'synced') {
        backup = await this.downloadBackupFromCloud(serverId, backupId, jobId);
      } else {
        throw new Error(`Backup archive missing on disk: ${backup.localPath}`);
      }
    }

    // Re-verify full SHA-256 + CRC-32 stream integrity BEFORE touching anything
    this.emitProgress({
      jobId,
      serverId,
      phase: 'verifying',
      percent: 15,
      bytesProcessed: 0,
      message: 'Re-verifying backup SHA-256 & ZIP CRC-32 before restore...',
    });

    const hashes = await computeFileHashes(backup.localPath);
    if (backup.sha256 && hashes.sha256 !== backup.sha256) {
      throw new Error(
        `Restore aborted! Backup archive checksum mismatch (file may be corrupted on disk).`,
      );
    }
    const zipCheck = await verifyZipArchive(backup.localPath, { verifyStreams: true });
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
    const movedWorldBackups: Array<{ dest: string; tempPrev: string }> = [];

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
        message: 'Applying staged files atomically into server folder...',
      });

      const stagedTop = fs.readdirSync(stageDir, { withFileTypes: true });
      const currentProps = readServerPropertiesFile(path.join(server.path, 'server.properties')).entries;
      const stagedProps = readServerPropertiesFile(path.join(stageDir, 'server.properties')).entries;
      const currentLevel = currentProps['level-name'] || 'world';
      const stagedLevel = stagedProps['level-name'] || currentLevel;

      const worldDirNames = new Set([
        currentLevel,
        `${currentLevel}_nether`,
        `${currentLevel}_the_end`,
        stagedLevel,
        `${stagedLevel}_nether`,
        `${stagedLevel}_the_end`,
        ...discoverWorldDirectories(server.path),
        ...discoverWorldDirectories(stageDir),
      ]);

      const swapStamp = Date.now();
      for (const entry of stagedTop) {
        const src = path.join(stageDir, entry.name);
        const dest = path.join(server.path, entry.name);
        const isWorldDir =
          entry.isDirectory() &&
          (worldDirNames.has(entry.name) || fs.existsSync(path.join(src, 'level.dat')));

        if (isWorldDir && fs.existsSync(dest)) {
          // Instant atomic rename to temp backup before copying so we can auto-rollback if cpSync fails!
          const tempPrev = path.join(server.path, `.${entry.name}.msm-pre-restore-${swapStamp}`);
          fs.renameSync(dest, tempPrev);
          movedWorldBackups.push({ dest, tempPrev });
        }
        fs.cpSync(src, dest, { recursive: true, force: true });
      }

      // All files applied cleanly — now remove the temporary pre-restore world copies
      for (const moved of movedWorldBackups) {
        try {
          if (fs.existsSync(moved.tempPrev)) {
            fs.rmSync(moved.tempPrev, { recursive: true, force: true });
          }
        } catch {
          // non-fatal cleanup warning
        }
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
      // AUTOMATIC ROLLBACK: Restore any moved world directories back into place!
      for (const moved of movedWorldBackups.reverse()) {
        try {
          if (fs.existsSync(moved.tempPrev)) {
            if (fs.existsSync(moved.dest)) {
              fs.rmSync(moved.dest, { recursive: true, force: true });
            }
            fs.renameSync(moved.tempPrev, moved.dest);
          }
        } catch {
          // Safety ZIP backup still exists intact
        }
      }

      this.emitProgress({
        jobId,
        serverId,
        phase: 'error',
        percent: 0,
        bytesProcessed: 0,
        message: `Restore failed (original world rolled back): ${(err as Error).message}`,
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

  /**
   * Deletes local backup archive. If the backup is safely synced to Google Drive
   * and existed locally, removes ONLY the local file (keeping the Cloud-Only record
   * so it remains downloadable); deleting an already Cloud-Only or local-only record
   * removes it from the index.
   */
  deleteBackup(backupId: string): { keptCloudRecord: boolean } {
    const backup = this.store.getBackup(backupId);
    if (!backup) throw new Error('Backup not found.');
    const existedLocally = fs.existsSync(backup.localPath);
    if (existedLocally) {
      fs.unlinkSync(backup.localPath);
    }
    const meta = backup.localPath.replace(/\.zip$/i, '.meta.json');
    if (fs.existsSync(meta)) {
      fs.unlinkSync(meta);
    }

    const hasCloudCopy =
      backup.cloudSync.status === 'synced' &&
      Boolean(backup.cloudSync.remoteId || backup.cloudSync.remotePath);
    if (existedLocally && hasCloudCopy) {
      return { keptCloudRecord: true };
    }

    this.store.removeBackupRecord(backupId);
    return { keptCloudRecord: false };
  }

  async verifyExistingBackup(
    backupId: string,
  ): Promise<{ valid: boolean; sha256Matches: boolean; entryCount: number; error?: string }> {
    const backup = this.store.getBackup(backupId);
    if (!backup) throw new Error('Backup not found.');
    if (!fs.existsSync(backup.localPath)) {
      return { valid: false, sha256Matches: false, entryCount: 0, error: 'Archive missing on disk' };
    }
    const hashes = await computeFileHashes(backup.localPath);
    const sha256Matches = !backup.sha256 || hashes.sha256 === backup.sha256;
    const zipRes = await verifyZipArchive(backup.localPath, { verifyStreams: true });
    const valid = sha256Matches && zipRes.valid;
    backup.verified = valid;
    this.store.upsertBackup(backup);
    this.writeSidecarMeta(backup);
    return { valid, sha256Matches, entryCount: zipRes.entryCount, error: zipRes.error };
  }
}
