import { useEffect, useMemo, useState } from 'react';
import type {
  BackupProfile,
  BackupRecord,
  GoogleDriveQuota,
  ServerProfile,
  ServerRuntimeState,
} from '@msm/shared';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cloud,
  CloudUpload,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { formatBytes, openPathInExplorer } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { useCompletedPulse } from '../ui/AnimatedCheckmark';
import { UnsavedChangesBar } from '../ui/UnsavedChangesBar';

interface BackupsTabProps {
  server: ServerProfile;
  state: ServerRuntimeState;
}

export function BackupsTab({ server, state }: BackupsTabProps) {
  const settings = useAppStore((s) => s.settings);
  const progress = useAppStore((s) => s.backupProgress[server.id]);
  const refreshServers = useAppStore((s) => s.refreshServers);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const pushToast = useAppStore((s) => s.pushToast);
  const guardNavigation = useAppStore((s) => s.guardNavigation);

  const [backupDir, setBackupDir] = useState('');
  const [backups, setBackups] = useState<Array<BackupRecord & { existsOnDisk?: boolean }>>([]);
  const [profile, setProfile] = useState<BackupProfile>(server.backupSettings.defaultProfile);
  const [note, setNote] = useState('');
  const [uploadToCloud, setUploadToCloud] = useState(server.backupSettings.autoUploadToCloud);
  const [creating, setCreating] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [quota, setQuota] = useState<GoogleDriveQuota | null>(null);

  // Per-server backup settings panel
  const [showSettings, setShowSettings] = useState(false);
  const [customDir, setCustomDir] = useState(server.backupSettings.customDir || '');
  const [retentionCount, setRetentionCount] = useState(server.backupSettings.retentionCount);
  const [autoCloud, setAutoCloud] = useState(server.backupSettings.autoUploadToCloud);
  const [excludesText, setExcludesText] = useState(server.backupSettings.excludePatterns.join('\n'));
  const [savingSettings, setSavingSettings] = useState(false);
  const backupSettingsPulse = useCompletedPulse(1600);

  // Safe Restore Modal
  const [restoreTarget, setRestoreTarget] = useState<(BackupRecord & { existsOnDisk?: boolean }) | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [restoring, setRestoring] = useState(false);

  const isRemote = Boolean(server.remote?.isRemote);
  const canEditServerConfig = !isRemote || (server.remote?.permissions.includes('server.config') ?? false);
  const accent = server.ui.accentColor;
  const isStopped = state.status === 'stopped' || state.status === 'crashed';
  const cloudProvider = settings?.cloud.provider ?? 'none';

  const load = async () => {
    try {
      const res = await api.listBackups(server.id);
      setBackupDir(res.backupDir);
      setBackups(res.backups);
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to load backups', message: (err as Error).message });
    }
  };

  useEffect(() => {
    void load();
    if (settings?.cloud.provider === 'gdrive-api' && settings.cloud.gdriveApi.connected) {
      void api.getGdriveQuota().then(setQuota).catch(() => setQuota(null));
    }
  }, [server.id, progress?.phase, settings?.cloud.provider, settings?.cloud.gdriveApi.connected]);

  const handleCreate = async () => {
    setCreating(true);
    try {
      await api.createBackup(server.id, {
        profile,
        note: note.trim() || undefined,
        uploadToCloud: cloudProvider !== 'none' ? uploadToCloud : false,
      });
      setNote('');
      await load();
    } catch (err) {
      pushToast({ level: 'error', title: 'Backup Failed', message: (err as Error).message });
    } finally {
      setCreating(false);
    }
  };

  const handleVerify = async (b: BackupRecord) => {
    try {
      const res = await api.verifyBackup(server.id, b.id);
      await load();
      pushToast({
        level: res.valid ? 'success' : 'error',
        title: res.valid ? 'Backup Integrity Verified' : 'Integrity Check Failed',
        message: res.valid
          ? `SHA-256 matched • ${res.entryCount} archive entries readable.`
          : res.error || 'Checksum mismatch detected!',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Verify failed', message: (err as Error).message });
    }
  };

  const handleUploadCloud = async (b: BackupRecord) => {
    try {
      await api.uploadBackupToCloud(server.id, b.id);
      await load();
    } catch (err) {
      pushToast({ level: 'error', title: 'Cloud Upload Failed', message: (err as Error).message });
    }
  };

  const handleDownloadCloud = async (b: BackupRecord) => {
    setDownloadingId(b.id);
    try {
      await api.downloadBackupFromCloud(server.id, b.id);
      await load();
    } catch (err) {
      pushToast({ level: 'error', title: 'Cloud Download Failed', message: (err as Error).message });
    } finally {
      setDownloadingId(null);
    }
  };

  const handleScanFolder = async () => {
    setScanning(true);
    try {
      const res = await api.scanBackups(server.id);
      await load();
      pushToast({
        level: res.imported > 0 ? 'success' : 'info',
        title: res.imported > 0 ? `Imported ${res.imported} Backup${res.imported === 1 ? '' : 's'}` : 'Backup Folder Up to Date',
        message:
          res.imported > 0
            ? `Verified and indexed ${res.imported} archive(s) found in your backup folder.`
            : 'All .zip archives in this server backup folder are already listed.',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Folder Scan Failed', message: (err as Error).message });
    } finally {
      setScanning(false);
    }
  };

  const handleRestore = async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      await api.restoreBackup(server.id, restoreTarget.id, restoreConfirm);
      setRestoreTarget(null);
      setRestoreConfirm('');
      await load();
    } catch (err) {
      pushToast({ level: 'error', title: 'Restore Failed', message: (err as Error).message });
    } finally {
      setRestoring(false);
    }
  };

  const handleDelete = async (b: BackupRecord & { existsOnDisk?: boolean }) => {
    const existsOnDisk = b.existsOnDisk !== false;
    const isCloudOnly = !existsOnDisk && b.cloudSync.status === 'synced';
    const promptMsg =
      existsOnDisk && b.cloudSync.status === 'synced'
        ? `Delete local file "${b.fileName}"?\n\nIts verified Google Drive copy will be preserved as a Cloud-Only backup so you can download or restore it later.`
        : isCloudOnly
          ? `Remove Cloud-Only backup "${b.fileName}" from this list?\n\n(Your file in Google Drive will not be deleted.)`
          : `Delete local backup "${b.fileName}"?`;

    if (!window.confirm(promptMsg)) return;
    try {
      const res = await api.deleteBackup(server.id, b.id);
      await load();
      pushToast({
        level: 'info',
        title: res.keptCloudRecord ? 'Local Copy Deleted' : 'Backup Removed',
        message: res.keptCloudRecord
          ? 'Cloud-Only record kept so you can download or restore from Google Drive.'
          : undefined,
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Delete failed', message: (err as Error).message });
    }
  };

  useEffect(() => {
    setCustomDir(server.backupSettings.customDir || '');
    setRetentionCount(server.backupSettings.retentionCount);
    setAutoCloud(server.backupSettings.autoUploadToCloud);
    setExcludesText(server.backupSettings.excludePatterns.join('\n'));
  }, [server.id, server.backupSettings]);

  const isBackupSettingsDirty = useMemo(() => {
    if (!showSettings) return false;
    return (
      customDir.trim() !== (server.backupSettings.customDir || '').trim() ||
      retentionCount !== server.backupSettings.retentionCount ||
      autoCloud !== server.backupSettings.autoUploadToCloud ||
      excludesText.trim() !== server.backupSettings.excludePatterns.join('\n').trim()
    );
  }, [showSettings, customDir, retentionCount, autoCloud, excludesText, server.backupSettings]);

  const handleRevertBackupSettings = () => {
    setCustomDir(server.backupSettings.customDir || '');
    setRetentionCount(server.backupSettings.retentionCount);
    setAutoCloud(server.backupSettings.autoUploadToCloud);
    setExcludesText(server.backupSettings.excludePatterns.join('\n'));
  };

  const handleSaveServerBackupSettings = async () => {
    setSavingSettings(true);
    try {
      await api.updateServer(server.id, {
        backupSettings: {
          customDir: customDir.trim() || undefined,
          defaultProfile: profile,
          retentionCount: Math.max(1, retentionCount),
          autoUploadToCloud: autoCloud,
          excludePatterns: excludesText
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
        },
      });
      await refreshServers();
      await load();
      backupSettingsPulse.trigger();
      setShowSettings(false);
      pushToast({ level: 'success', title: 'Server Backup Settings Saved' });
    } catch (err) {
      pushToast({ level: 'error', title: 'Save failed', message: (err as Error).message });
    } finally {
      setSavingSettings(false);
    }
  };

  const pickCustomBackupDir = async () => {
    if (!window.msmDesktop) return;
    const picked = await window.msmDesktop.pickFolder(customDir || settings?.backupRootDir);
    if (picked) setCustomDir(picked);
  };

  const activeProgress =
    progress && progress.phase !== 'done' && progress.phase !== 'error' ? progress : null;

  return (
    <div className="space-y-5">
      {/* Safety Architecture Banner + Location Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-[#0f1623] border border-white/[0.07] rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
              <ShieldCheck className="w-4 h-4" />
              Maximum-Caution Local Backup Engine
            </div>
            <div className="flex items-center gap-1.5">
              {canEditServerConfig && (
                <button
                  onClick={() => {
                    if (showSettings) {
                      guardNavigation(() => setShowSettings(false));
                    } else {
                      setShowSettings(true);
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  Backup Settings
                </button>
              )}
              <button
                disabled={scanning || Boolean(activeProgress)}
                onClick={() => void handleScanFolder()}
                title="Scan backup folder for existing .zip archives and import them"
                className="px-2.5 py-1 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
                Scan Folder
              </button>
              {backupDir && !isRemote && (
                <button
                  onClick={() =>
                    void openPathInExplorer(backupDir).then((err) => {
                      if (err) pushToast({ level: 'warning', title: err });
                    })
                  }
                  className="px-2.5 py-1 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Open Folder
                </button>
              )}
            </div>
          </div>

          <div className="text-[11px] text-slate-400 leading-relaxed">
            Stored strictly outside your server directory at{' '}
            <code className="px-1.5 py-0.5 rounded bg-white/[0.07] text-slate-200">{backupDir || settings?.backupRootDir}</code>.
            Running servers use <code className="text-slate-300">save-off → save-all flush → archive .tmp → save-on</code>,
            followed by ZIP structure + SHA-256 verification before atomic commit.
          </div>

          {/* Create Backup Controls */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-1">
            <select
              value={profile}
              onChange={(e) => setProfile(e.target.value as BackupProfile)}
              className="md:col-span-4 bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-slate-100"
            >
              <option value="worlds-configs">Worlds + Configs (Fast, Smaller)</option>
              <option value="full">Full Server Snapshot (Includes Mods/JARs)</option>
            </select>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional note (e.g. Before adding mods)..."
              className="md:col-span-5 bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-slate-100"
            />
            <button
              disabled={creating || Boolean(activeProgress)}
              onClick={() => void handleCreate()}
              className="md:col-span-3 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center justify-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: accent }}
            >
              {creating || activeProgress ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Archive className="w-3.5 h-3.5" />
              )}
              Create Backup
            </button>
          </div>

          {cloudProvider !== 'none' && (
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-0.5">
              <input
                type="checkbox"
                checked={uploadToCloud}
                onChange={(e) => setUploadToCloud(e.target.checked)}
                className="accent-sky-500"
              />
              Also upload verified archive to Google Drive ({cloudProvider})
            </label>
          )}
        </div>

        {/* Google Drive Cloud Card */}
        <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold text-sky-300">
              <Cloud className="w-4 h-4" />
              Google Drive Cloud Backup
            </div>
            {!isRemote && (
              <button
                onClick={() => setActiveView({ kind: 'settings' })}
                className="text-[11px] text-slate-400 hover:text-white underline underline-offset-4"
              >
                Configure
              </button>
            )}
          </div>

          {isRemote ? (
            <div className="text-xs text-slate-400 space-y-1.5">
              <p>Cloud backup credentials and off-site retention are managed directly on the host PC ({server.remote?.hostLabel}).</p>
            </div>
          ) : cloudProvider === 'none' ? (
            <div className="text-xs text-slate-400 space-y-2">
              <p>Connect Google Drive via Native API (resumable multi-GB uploads), Google Drive Desktop folder mirror, or rclone.</p>
              <button
                onClick={() => setActiveView({ kind: 'settings' })}
                className="w-full py-2 rounded-xl text-xs font-semibold bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300"
              >
                Set Up Google Drive →
              </button>
            </div>
          ) : cloudProvider === 'gdrive-api' ? (
            <div className="space-y-2">
              <div className="text-xs text-slate-200 font-medium truncate">
                {settings?.cloud.gdriveApi.connected
                  ? settings.cloud.gdriveApi.accountEmail || 'Connected via Google OAuth'
                  : 'OAuth not signed in yet'}
              </div>
              {quota && quota.limitBytes > 0 && (
                <div>
                  <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                    <span>Drive Storage</span>
                    <span className="font-mono">
                      {formatBytes(quota.usageBytes)} / {formatBytes(quota.limitBytes)}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                    <div
                      className="h-full bg-sky-400 rounded-full"
                      style={{
                        width: `${Math.min(100, (quota.usageBytes / quota.limitBytes) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="text-[11px] text-slate-500">
                Folder: <code className="text-slate-300">{settings?.cloud.gdriveApi.folderName}</code> • Retention:{' '}
                {settings?.cloud.remoteRetentionCount}
              </div>
            </div>
          ) : (
            <div className="space-y-1 text-xs">
              <div className="text-emerald-300 font-medium">
                {cloudProvider === 'gdrive-folder' ? 'Google Drive Desktop Mirror' : 'rclone Remote'}
              </div>
              <div className="text-[11px] font-mono text-slate-400 truncate">
                {cloudProvider === 'gdrive-folder'
                  ? settings?.cloud.gdriveFolder.mirrorPath
                  : settings?.cloud.rclone.remotePath}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Optional Per-Server Backup Settings Drawer */}
      {showSettings && (
        <div className="bg-[#0f1623] border border-white/15 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Per-Server Backup Settings ({server.name})</h3>
            <button onClick={() => guardNavigation(() => setShowSettings(false))} className="text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {!isRemote && (
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  Custom Backup Root (leave empty to use global: {settings?.backupRootDir})
                </label>
                <div className="flex gap-2">
                  <input
                    value={customDir}
                    onChange={(e) => setCustomDir(e.target.value)}
                    placeholder={settings?.backupRootDir || 'C:\\MinecraftBackups'}
                    className="flex-1 bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100"
                  />
                  {window.msmDesktop && (
                    <button
                      onClick={() => void pickCustomBackupDir()}
                      className="px-3 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/10 text-slate-200 border border-white/10"
                    >
                      Browse...
                    </button>
                  )}
                </div>
              </div>
            )}
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Local Retention Count (never prunes last backup or pre-restore snapshots)
              </label>
              <input
                type="number"
                min={1}
                max={200}
                value={retentionCount}
                onChange={(e) => setRetentionCount(parseInt(e.target.value, 10) || 10)}
                className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Excluded Glob Patterns (one per line — always skips session.lock)
            </label>
            <textarea
              value={excludesText}
              onChange={(e) => setExcludesText(e.target.value)}
              rows={4}
              className="w-full bg-[#090d16] border border-white/10 rounded-xl p-3 text-xs font-mono text-slate-200"
            />
          </div>

          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={autoCloud}
                onChange={(e) => setAutoCloud(e.target.checked)}
              />
              Auto-upload this server&apos;s backups to Google Drive
            </label>
            <button
              onClick={() => void handleSaveServerBackupSettings()}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950"
              style={{ backgroundColor: accent }}
            >
              Save Settings
            </button>
          </div>
        </div>
      )}

      {/* Live Progress Bar */}
      {activeProgress && (
        <div className="bg-sky-500/10 border border-sky-500/30 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-sky-200 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
              {activeProgress.message}
            </span>
            <span className="font-mono text-sky-300">{activeProgress.percent}%</span>
          </div>
          <div className="h-2 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-sky-400 rounded-full transition-all duration-300"
              style={{ width: `${activeProgress.percent}%` }}
            />
          </div>
        </div>
      )}

      {/* Backups List */}
      <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl overflow-hidden divide-y divide-white/[0.05]">
        {backups.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-500 space-y-2">
            <HardDrive className="w-8 h-8 text-slate-600 mx-auto" />
            <p>No backups created yet for {server.name}.</p>
          </div>
        ) : (
          backups.map((b) => {
            const existsOnDisk = b.existsOnDisk !== false;
            const isCloudOnly = !existsOnDisk && b.cloudSync.status === 'synced';
            const isMissingOnDisk = !existsOnDisk && b.cloudSync.status !== 'synced';
            const warningCount = (b.warnings?.length ?? 0) + (b.skippedFiles?.length ?? 0);
            const warningTooltip = [
              ...(b.warnings ?? []),
              ...(b.skippedFiles?.length
                ? [`Skipped locked non-world files: ${b.skippedFiles.join(', ')}`]
                : []),
            ].join('\n');

            return (
              <div
                key={b.id}
                className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-white/[0.02]"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-mono font-semibold text-white">{b.fileName}</span>
                    <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded bg-white/[0.07] text-slate-300">
                      {b.profile === 'full' ? 'Full Server' : 'Worlds + Configs'}
                    </span>
                    {b.trigger === 'pre-restore' && (
                      <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                        Safety Snapshot
                      </span>
                    )}
                    {b.verified && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-500/12 text-emerald-300 border border-emerald-500/25 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" /> Verified
                      </span>
                    )}
                    {isCloudOnly && (
                      <span
                        title="Local copy was pruned to save disk space; verified archive is stored in Google Drive."
                        className="text-[10px] font-semibold px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 flex items-center gap-1"
                      >
                        <Cloud className="w-3 h-3" /> Cloud Only {b.cloudSync.md5Verified ? '• MD5 OK' : ''}
                      </span>
                    )}
                    {existsOnDisk && b.cloudSync.status === 'synced' && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 flex items-center gap-1">
                        <Cloud className="w-3 h-3" /> Drive Synced {b.cloudSync.md5Verified ? '• MD5 OK' : ''}
                      </span>
                    )}
                    {isMissingOnDisk && (
                      <span
                        title="The .zip file was moved or deleted outside the app and is not synced to cloud."
                        className="text-[10px] font-semibold px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30"
                      >
                        Missing on Disk
                      </span>
                    )}
                    {b.cloudSync.status === 'failed' && (
                      <span
                        title={b.cloudSync.error}
                        className="text-[10px] font-semibold px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30"
                      >
                        Drive Sync Failed
                      </span>
                    )}
                    {warningCount > 0 && (
                      <span
                        title={warningTooltip}
                        className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-500/12 text-amber-300 border border-amber-500/25 flex items-center gap-1 cursor-help"
                      >
                        <AlertTriangle className="w-3 h-3" />
                        {b.skippedFiles?.length
                          ? `${b.skippedFiles.length} non-world skipped`
                          : `${b.warnings?.length} warning`}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {new Date(b.createdAt).toLocaleString()} • {formatBytes(b.sizeBytes)} • {b.fileCount} files • SHA-256:{' '}
                    <code className="text-slate-500">{b.sha256.slice(0, 12)}…</code>
                  </div>
                  {b.note && <div className="text-[11px] text-slate-300 italic">{b.note}</div>}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isCloudOnly && (
                    <button
                      disabled={Boolean(activeProgress) || downloadingId === b.id}
                      onClick={() => void handleDownloadCloud(b)}
                      className="px-2.5 py-1.5 rounded-lg text-xs bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-200 flex items-center gap-1 disabled:opacity-40"
                      title="Download verified archive from Google Drive to local backup folder"
                    >
                      {downloadingId === b.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      Download
                    </button>
                  )}
                  {existsOnDisk && (
                    <button
                      disabled={Boolean(activeProgress)}
                      onClick={() => void handleVerify(b)}
                      className="px-2.5 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-40"
                      title="Re-verify SHA-256 & deep ZIP CRC-32 stream integrity"
                    >
                      Verify
                    </button>
                  )}
                  {existsOnDisk && cloudProvider !== 'none' && b.cloudSync.status !== 'synced' && (
                    <button
                      disabled={Boolean(activeProgress)}
                      onClick={() => void handleUploadCloud(b)}
                      className="px-2.5 py-1.5 rounded-lg text-xs bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 flex items-center gap-1 disabled:opacity-40"
                    >
                      <CloudUpload className="w-3.5 h-3.5" />
                      Drive
                    </button>
                  )}
                  <button
                    disabled={!isStopped || isMissingOnDisk || Boolean(activeProgress)}
                    onClick={() => {
                      setRestoreTarget(b);
                      setRestoreConfirm('');
                    }}
                    title={
                      !isStopped
                        ? 'Stop server first to restore'
                        : isMissingOnDisk
                          ? 'Archive is missing on disk and not synced to cloud'
                          : isCloudOnly
                            ? 'Safe Restore (downloads & verifies from Google Drive first)'
                            : 'Safe Restore (creates automatic safety backup first)'
                    }
                    className="px-2.5 py-1.5 rounded-lg text-xs bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 flex items-center gap-1 disabled:opacity-35"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restore
                  </button>
                  <button
                    onClick={() => void handleDelete(b)}
                    title={
                      existsOnDisk && b.cloudSync.status === 'synced'
                        ? 'Delete local file (keeps Cloud-Only record)'
                        : isCloudOnly
                          ? 'Remove Cloud-Only entry from list'
                          : 'Delete local backup'
                    }
                    className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-300"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Maximum-Caution Restore Confirmation Modal */}
      {restoreTarget && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0f1623] border border-amber-500/40 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">Safe Backup Restore</h3>
                <p className="text-xs text-slate-300 mt-1">
                  You are restoring <code className="text-amber-300">{restoreTarget.fileName}</code> into{' '}
                  <strong>{server.name}</strong>.
                </p>
              </div>
            </div>

            <div className="bg-[#090d16] border border-emerald-500/25 rounded-xl p-3 text-xs text-slate-300 space-y-1">
              <div className="font-semibold text-emerald-300 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4" />
                Built-in Safeguards Active:
              </div>
              <ul className="list-disc pl-5 text-[11px] text-slate-400 space-y-0.5">
                {restoreTarget.existsOnDisk === false && restoreTarget.cloudSync.status === 'synced' && (
                  <li className="text-indigo-300">
                    This is a <strong>Cloud-Only backup</strong> — it will be downloaded from Google Drive and verified before restoring.
                  </li>
                )}
                <li>SHA-256 checksum &amp; deep ZIP stream CRC-32 are re-verified before touching your files.</li>
                <li>An automatic <strong>pre-restore safety snapshot</strong> of your current world/configs is taken first.</li>
                <li>Existing world folders are swapped atomically with automatic rollback if any copy error occurs.</li>
              </ul>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1.5">
                Type <strong className="text-white font-mono">{server.name}</strong> to confirm restore:
              </label>
              <input
                value={restoreConfirm}
                onChange={(e) => setRestoreConfirm(e.target.value)}
                placeholder={server.name}
                className="w-full bg-[#090d16] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setRestoreTarget(null)}
                className="px-4 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/10 text-slate-200"
              >
                Cancel
              </button>
              <button
                disabled={restoring || restoreConfirm.trim() !== server.name.trim()}
                onClick={() => void handleRestore()}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-40 flex items-center gap-1.5"
              >
                {restoring ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                {restoring ? 'Restoring...' : 'Confirm Safe Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      <UnsavedChangesBar
        dirty={isBackupSettingsDirty}
        saving={savingSettings}
        saved={backupSettingsPulse.completed}
        accentColor={accent}
        saveLabel="Save Backup Settings"
        onSave={handleSaveServerBackupSettings}
        onRevert={handleRevertBackupSettings}
      />
    </div>
  );
}
