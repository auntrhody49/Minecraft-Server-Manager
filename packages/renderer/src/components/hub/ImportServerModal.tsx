import { useState } from 'react';
import type { DetectedServerInfo } from '@msm/shared';
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Globe,
  KeyRound,
  Loader2,
  Plus,
  Radar,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { loaderLabel } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';

type ModalMode = 'local' | 'remote';

export function ImportServerModal() {
  const open = useAppStore((s) => s.showImportModal);
  const setOpen = useAppStore((s) => s.setShowImportModal);
  const existingServers = useAppStore((s) => s.servers);
  const settings = useAppStore((s) => s.settings);
  const refreshServers = useAppStore((s) => s.refreshServers);
  const selectServer = useAppStore((s) => s.selectServer);
  const pushToast = useAppStore((s) => s.pushToast);

  const [mode, setMode] = useState<ModalMode>('local');

  // Local folder detection
  const [scanDir, setScanDir] = useState('C:\\');
  const [manualPath, setManualPath] = useState('');
  const [scanning, setScanning] = useState(false);
  const [detectedList, setDetectedList] = useState<DetectedServerInfo[]>([]);
  const [importingPath, setImportingPath] = useState<string | null>(null);

  // Remote shared invite redemption
  const [inviteCode, setInviteCode] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [redeeming, setRedeeming] = useState(false);

  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const existingPaths = new Set(existingServers.filter((s) => !s.remote).map((s) => s.path.toLowerCase()));

  const handleScan = async (dirToScan = scanDir) => {
    setScanning(true);
    setError(null);
    try {
      const res = await api.scanServers(dirToScan);
      setDetectedList(res.servers);
      if (res.servers.length === 0) {
        setError(`No Minecraft server folders (with server.properties or eula.txt) found directly inside ${dirToScan}.`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setScanning(false);
    }
  };

  const handleDetectSingle = async (folder: string) => {
    if (!folder.trim()) return;
    setScanning(true);
    setError(null);
    try {
      const info = await api.detectServer(folder.trim());
      setDetectedList((prev) => {
        const filtered = prev.filter((p) => p.path.toLowerCase() !== info.path.toLowerCase());
        return [info, ...filtered];
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setScanning(false);
    }
  };

  const handleBrowseFolder = async () => {
    if (!window.msmDesktop) return;
    const picked = await window.msmDesktop.pickFolder(manualPath || 'C:\\');
    if (picked) {
      setManualPath(picked);
      await handleDetectSingle(picked);
    }
  };

  const handleImport = async (info: DetectedServerInfo) => {
    setImportingPath(info.path);
    setError(null);
    try {
      const host = settings?.defaultDisplayHost?.trim();
      const displayAddress = host
        ? info.port === 25565
          ? host
          : `${host}:${info.port}`
        : undefined;

      const { profile } = await api.createServer({
        name: info.suggestedName,
        path: info.path,
        loader: info.loader,
        mcVersion: info.mcVersion,
        launch: info.launch,
        displayAddress,
      });
      await refreshServers();
      pushToast({
        level: 'success',
        title: `Imported ${profile.name}`,
        message: `${loaderLabel(profile.loader)} server added without modifying folder layout.`,
      });
      if (detectedList.length === 1) {
        setOpen(false);
        selectServer(profile.id);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setImportingPath(null);
    }
  };

  const handleRedeemInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteCode.trim()) return;
    setRedeeming(true);
    setError(null);
    try {
      const conn = await api.redeemRemoteInvite(inviteCode.trim(), deviceLabel.trim() || undefined);
      await refreshServers();
      setInviteCode('');
      setDeviceLabel('');
      setOpen(false);
      pushToast({
        level: 'success',
        title: `Connected to ${conn.hostLabel}`,
        message: `TLS certificate verified. ${conn.serverCount} shared server(s) added to your Hub.`,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRedeeming(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-[#0f1623] border border-white/10 rounded-2xl w-full max-w-2xl max-h-[86vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-white">Add Minecraft Server</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Import an existing local server folder or connect to a remote server shared with an invite code.
            </p>
          </div>
          <button
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="px-6 pt-4 flex gap-2">
          <button
            onClick={() => {
              setMode('local');
              setError(null);
            }}
            className={`flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold border flex items-center justify-center gap-2 transition-colors ${
              mode === 'local'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                : 'bg-[#090d16] border-white/[0.08] text-slate-400 hover:text-white'
            }`}
          >
            <FolderOpen className="w-4 h-4" />
            Local Server Folder
          </button>
          <button
            onClick={() => {
              setMode('remote');
              setError(null);
            }}
            className={`flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold border flex items-center justify-center gap-2 transition-colors ${
              mode === 'remote'
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-200'
                : 'bg-[#090d16] border-white/[0.08] text-slate-400 hover:text-white'
            }`}
          >
            <Globe className="w-4 h-4" />
            Connect Shared Server (Invite Code)
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/30 text-xs text-rose-200">
              {error}
            </div>
          )}

          {mode === 'remote' ? (
            <form onSubmit={(e) => void handleRedeemInvite(e)} className="space-y-4">
              <div className="bg-[#090d16] border border-sky-500/25 rounded-xl p-4 space-y-1.5 text-xs">
                <div className="font-semibold text-sky-300 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" />
                  End-to-End Encrypted with Pinned TLS
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Paste the one-time <code className="text-slate-300">MSM1-...</code> invite code generated by the server host.
                  For direct port-forwarded hosts, the app cryptographically verifies the host&apos;s exact SHA-256 TLS certificate fingerprint before exchanging credentials.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  One-Time Invite Code
                </label>
                <textarea
                  required
                  rows={4}
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  placeholder="MSM1-eyJ2IjoxLCJtb2RlIjoiZGlyZWN0IiwiZW5kcG9pbnQiOiJodHRwczovLy4uLiJ9"
                  className="w-full bg-[#090d16] border border-white/15 rounded-xl p-3 font-mono text-xs text-slate-100 focus:outline-none focus:border-sky-500/60"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Device Name (Optional)
                </label>
                <input
                  value={deviceLabel}
                  onChange={(e) => setDeviceLabel(e.target.value)}
                  placeholder="e.g. Desktop PC"
                  className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-sky-500/60"
                />
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={redeeming || !inviteCode.trim()}
                  className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 flex items-center gap-2 disabled:opacity-40"
                >
                  {redeeming ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <KeyRound className="w-4 h-4" />
                  )}
                  {redeeming ? 'Verifying TLS & Linking...' : 'Redeem Invite & Connect'}
                </button>
              </div>
            </form>
          ) : (
            <>
              {/* Quick Folder Scanner */}
              <div className="bg-[#090d16] border border-white/[0.07] rounded-xl p-4 space-y-3">
                <div className="text-xs font-semibold text-slate-200 flex items-center gap-2">
                  <Radar className="w-4 h-4 text-emerald-400" />
                  Auto-Scan Directory for Servers
                </div>
                <div className="flex gap-2">
                  <input
                    value={scanDir}
                    onChange={(e) => setScanDir(e.target.value)}
                    placeholder="C:\"
                    className="flex-1 bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-emerald-500/60"
                  />
                  <button
                    disabled={scanning}
                    onClick={() => void handleScan()}
                    className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radar className="w-3.5 h-3.5" />}
                    Scan Folder
                  </button>
                </div>
              </div>

              {/* Direct Folder Path */}
              <div className="bg-[#090d16] border border-white/[0.07] rounded-xl p-4 space-y-3">
                <div className="text-xs font-semibold text-slate-200 flex items-center gap-2">
                  <FolderOpen className="w-4 h-4 text-sky-400" />
                  Or Inspect a Specific Server Folder
                </div>
                <div className="flex gap-2">
                  <input
                    value={manualPath}
                    onChange={(e) => setManualPath(e.target.value)}
                    placeholder="C:\MinecraftServer"
                    className="flex-1 bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-sky-500/60"
                  />
                  {window.msmDesktop && (
                    <button
                      onClick={() => void handleBrowseFolder()}
                      className="px-3 py-2 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/10"
                    >
                      Browse...
                    </button>
                  )}
                  <button
                    disabled={scanning || !manualPath.trim()}
                    onClick={() => void handleDetectSingle(manualPath)}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/35 disabled:opacity-40"
                  >
                    Inspect
                  </button>
                </div>
              </div>

              {/* Detected Results */}
              {detectedList.length > 0 && (
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Detected Servers ({detectedList.length})
                  </div>
                  {detectedList.map((info) => {
                    const alreadyAdded = existingPaths.has(info.path.toLowerCase());
                    return (
                      <div
                        key={info.path}
                        className="bg-[#111827] border border-white/10 rounded-xl p-4 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-bold text-white">{info.suggestedName}</span>
                              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                {loaderLabel(info.loader)}
                                {info.mcVersion ? ` ${info.mcVersion}` : ''}
                              </span>
                              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/[0.06] text-slate-300">
                                Port {info.port}
                              </span>
                            </div>
                            <div className="text-xs font-mono text-slate-400 mt-1 truncate">{info.path}</div>
                          </div>

                          {alreadyAdded ? (
                            <span className="text-xs text-emerald-400 flex items-center gap-1 shrink-0">
                              <CheckCircle2 className="w-4 h-4" /> Imported
                            </span>
                          ) : (
                            <button
                              disabled={importingPath === info.path}
                              onClick={() => void handleImport(info)}
                              className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                            >
                              {importingPath === info.path ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Plus className="w-3.5 h-3.5" />
                              )}
                              Import Server
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-400 bg-[#090d16] rounded-lg p-2.5 border border-white/[0.05]">
                          <div className="truncate">
                            <span className="text-slate-500">Java: </span>
                            <span className="font-mono text-slate-300">{info.launch.javaPath}</span>
                          </div>
                          <div className="truncate">
                            <span className="text-slate-500">RAM: </span>
                            <span className="font-mono text-slate-300">
                              {info.launch.maxRamMb ? `${(info.launch.maxRamMb / 1024).toFixed(1)} GB max` : 'From user_jvm_args.txt'}
                            </span>
                          </div>
                          <div className="truncate col-span-2">
                            <span className="text-slate-500">Launch Target: </span>
                            <span className="font-mono text-slate-300">
                              {info.launch.forgeArgsFile
                                ? `@${info.launch.forgeArgsFile}`
                                : info.launch.serverJar || info.launch.scriptPath || 'Custom'}
                            </span>
                          </div>
                        </div>

                        {info.warnings.length > 0 && (
                          <div className="space-y-1">
                            {info.warnings.map((w, idx) => (
                              <div key={idx} className="flex items-start gap-2 text-[11px] text-amber-300/90">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                                <span>{w}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
