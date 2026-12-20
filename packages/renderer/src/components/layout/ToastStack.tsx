import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
import { useAppStore, type ToastItem } from '../../stores/useAppStore';
import { AnimatedCheckmark } from '../ui/AnimatedCheckmark';

function ToastCard({
  toast,
  isLeft,
  animated,
  showProgressBar,
  onClose,
}: {
  toast: ToastItem;
  isLeft: boolean;
  animated: boolean;
  showProgressBar: boolean;
  onClose: (id: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef(toast.durationMs);
  const startRef = useRef(Date.now());

  useEffect(() => {
    if (toast.closing || paused) return;
    startRef.current = Date.now();
    const timer = setTimeout(() => {
      onClose(toast.id);
    }, Math.max(200, remainingRef.current));

    return () => {
      clearTimeout(timer);
      remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startRef.current));
    };
  }, [toast.id, toast.closing, paused, onClose]);

  const icon =
    toast.level === 'success' ? (
      <div className="mt-0.5 text-emerald-400">
        <AnimatedCheckmark size={18} color="#34d399" />
      </div>
    ) : toast.level === 'error' ? (
      <XCircle className="w-4.5 h-4.5 text-rose-400 shrink-0 mt-0.5" />
    ) : toast.level === 'warning' ? (
      <AlertTriangle className="w-4.5 h-4.5 text-amber-400 shrink-0 mt-0.5" />
    ) : (
      <Info className="w-4.5 h-4.5 text-sky-400 shrink-0 mt-0.5" />
    );

  const border =
    toast.level === 'success'
      ? 'border-emerald-500/40'
      : toast.level === 'error'
        ? 'border-rose-500/45'
        : toast.level === 'warning'
          ? 'border-amber-500/40'
          : 'border-sky-500/40';

  const barColor =
    toast.level === 'success'
      ? 'bg-emerald-400'
      : toast.level === 'error'
        ? 'bg-rose-400'
        : toast.level === 'warning'
          ? 'bg-amber-400'
          : 'bg-sky-400';

  const animClass = animated
    ? toast.closing
      ? isLeft
        ? 'msm-toast-exit-left'
        : 'msm-toast-exit-right'
      : isLeft
        ? 'msm-toast-enter-left'
        : 'msm-toast-enter-right'
    : '';

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`relative overflow-hidden bg-[#111827]/95 backdrop-blur-xl border ${border} rounded-xl p-3.5 shadow-[0_16px_38px_-10px_rgba(0,0,0,0.75)] flex items-start gap-2.5 ${animClass}`}
    >
      {icon}
      <div className="flex-1 min-w-0">
        <div className="text-xs font-semibold text-slate-100">{toast.title}</div>
        {toast.message && (
          <div className="text-xs text-slate-400 mt-0.5 break-words leading-snug">{toast.message}</div>
        )}
      </div>
      <button
        onClick={() => onClose(toast.id)}
        className="text-slate-500 hover:text-slate-100 hover:bg-white/10 rounded-md p-1 transition-colors shrink-0"
        title="Dismiss notification"
      >
        <X className="w-3.5 h-3.5" />
      </button>

      {showProgressBar && !toast.closing && (
        <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-white/[0.06]">
          <div
            className={`h-full origin-left ${barColor} opacity-80`}
            style={{
              animation: `msm-toast-progress ${toast.durationMs}ms linear forwards`,
              animationPlayState: paused ? 'paused' : 'running',
            }}
          />
        </div>
      )}
    </div>
  );
}

export function ToastStack() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  const toastCfg = useAppStore((s) => s.settings?.appearance?.toasts);
  const animIntensity = useAppStore((s) => s.settings?.appearance?.animations?.intensity);

  if (toasts.length === 0) return null;

  const position = toastCfg?.position ?? 'bottom-right';
  const animated = (toastCfg?.animatedOpenClose ?? true) && animIntensity !== 'reduced';
  const showProgressBar = toastCfg?.showProgressBar ?? true;
  const isLeft = position === 'bottom-left';

  const posClass =
    position === 'top-right'
      ? 'top-14 right-4 flex-col'
      : position === 'bottom-left'
        ? 'bottom-4 left-24 flex-col'
        : 'bottom-4 right-4 flex-col';

  return (
    <div className={`fixed ${posClass} z-50 flex gap-2.5 w-92 max-w-[calc(100vw-2rem)] pointer-events-none`}>
      {toasts.map((t) => (
        <div key={t.id} className="pointer-events-auto">
          <ToastCard
            toast={t}
            isLeft={isLeft}
            animated={animated}
            showProgressBar={showProgressBar}
            onClose={dismiss}
          />
        </div>
      ))}
    </div>
  );
}
