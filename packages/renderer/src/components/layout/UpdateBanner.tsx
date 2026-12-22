import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { UpdateStatusPayload } from '../../types/desktop';

export function UpdateBanner() {
  const [status, setStatus] = useState<UpdateStatusPayload | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState(false);
  const [showNotes, setShowNotes] = useState(false);

  useEffect(() => {
    const bridge = window.msmDesktop;
    if (!bridge) return;

    void bridge.getUpdateStatus().then((st) => {
      if (st) setStatus(st);
    });
    const unsubscribe = bridge.onUpdateStatus((next) => {
      setStatus(next);
      if (next.state === 'error') {
        setDismissedError(false);
      }
    });
    return unsubscribe;
  }, []);

  if (!status) return null;

  const isError = status.state === 'error' && Boolean(status.error) && !dismissedError;
  const visible =
    (status.state === 'available' && status.latestVersion !== dismissedVersion) ||
    status.state === 'downloading' ||
    status.state === 'verifying' ||
    status.state === 'installing' ||
    isError;

  if (!visible) return null;

  const pct = status.downloadPercent ?? 0;

  return (
    <div
      className={`shrink-0 z-20 border-b backdrop-blur-md ${
        isError
          ? 'border-rose-500/35 bg-gradient-to-r from-rose-950/90 via-[#1f1016]/95 to-amber-950/85'
          : 'border-emerald-500/30 bg-gradient-to-r from-emerald-950/90 via-[#0d1f21]/95 to-sky-950/90'
      }`}
    >
      <div className="px-4 py-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${
              isError
                ? 'bg-rose-500/20 border-rose-400/35 text-rose-300'
                : 'bg-emerald-500/20 border-emerald-400/35 text-emerald-300'
            }`}
          >
            {isError ? (
              <AlertTriangle className="w-3.5 h-3.5" />
            ) : status.state === 'downloading' ||
              status.state === 'verifying' ||
              status.state === 'installing' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
          </div>

          <div className="min-w-0">
            <div className="text-xs font-semibold text-white flex items-center gap-2 flex-wrap">
              {status.state === 'available' && (
                <span className="flex items-center gap-1.5 flex-wrap">
                  <span>
                    Update Available:{' '}
                    <span className="text-emerald-300 font-mono">v{status.latestVersion}</span>
                  </span>
                  {status.isPrerelease && (
                    <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/35 text-amber-200">
                      Pre-release
                    </span>
                  )}
                </span>
              )}
              {status.state === 'downloading' && (
                <span>
                  Downloading update v{status.latestVersion}… {pct}%
                </span>
              )}
              {status.state === 'verifying' && (
                <span className="flex items-center gap-1.5 text-emerald-200">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Verifying SHA-256 checksum…
                </span>
              )}
              {status.state === 'installing' && (
                <span>Installing update and restarting…</span>
              )}
              {isError && (
                <span className="text-rose-200 truncate">
                  Update failed: <span className="font-normal">{status.error}</span>
                </span>
              )}
              {!isError && (
                <span className="text-[11px] font-normal text-slate-400">
                  (Current: v{status.currentVersion})
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {status.state === 'available' && (
            <>
              {status.releaseNotes && (
                <button
                  onClick={() => setShowNotes((v) => !v)}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/[0.06] hover:bg-white/12 text-slate-200 border border-white/10"
                >
                  {showNotes ? 'Hide Notes' : "What's New"}
                </button>
              )}
              {status.releaseUrl && (
                <button
                  onClick={() => void window.msmDesktop?.openExternal(status.releaseUrl!)}
                  className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/12 text-slate-300 border border-white/10"
                  title="Open release on GitHub"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={() => void window.msmDesktop?.downloadAndInstallUpdate()}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Update Now
              </button>
              <button
                onClick={() => setDismissedVersion(status.latestVersion ?? null)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white"
                title="Remind me later"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {isError && (
            <>
              <button
                onClick={() => {
                  if (status.latestVersion && status.latestVersion !== status.currentVersion) {
                    void window.msmDesktop?.downloadAndInstallUpdate();
                  } else {
                    void window.msmDesktop?.checkForUpdates();
                  }
                }}
                className="px-3 py-1 rounded-lg text-xs font-semibold bg-rose-500/25 hover:bg-rose-500/35 text-rose-100 border border-rose-400/35 flex items-center gap-1.5"
              >
                <RefreshCw className="w-3 h-3" />
                Retry
              </button>
              <button
                onClick={() => setDismissedError(true)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white"
                title="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {status.state === 'downloading' && (
            <div className="w-36 h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-emerald-400 rounded-full transition-all duration-150"
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
        </div>
      </div>

      {showNotes && status.releaseNotes && status.state === 'available' && (
        <div className="px-4 pb-3 pt-1">
          <div className="bg-black/35 border border-white/10 rounded-xl p-3 text-[11px] text-slate-200 whitespace-pre-wrap max-h-36 overflow-y-auto font-mono">
            {status.releaseNotes}
          </div>
        </div>
      )}
    </div>
  );
}
