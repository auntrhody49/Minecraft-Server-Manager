import { useEffect, useRef, useState } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import { hexToRgba } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { AnimatedCheckmark } from './AnimatedCheckmark';

export interface UnsavedChangesBarProps {
  dirty: boolean;
  saving?: boolean;
  saved?: boolean;
  accentColor?: string;
  label?: string;
  saveLabel?: string;
  revertLabel?: string;
  onSave: () => void | Promise<void>;
  onRevert: () => void;
  /** Center across the full viewport (useful inside full-screen modals) instead of offsetting for the sidebar */
  fullViewport?: boolean;
  zIndexClass?: string;
  /** Set false if the parent manages Ctrl+S or dirty sync itself */
  syncStoreDirty?: boolean;
}

export function UnsavedChangesBar({
  dirty,
  saving = false,
  saved = false,
  accentColor,
  label = 'Unsaved changes',
  saveLabel = 'Save Changes',
  revertLabel = 'Revert',
  onSave,
  onRevert,
  fullViewport = false,
  zIndexClass = 'z-40',
  syncStoreDirty = true,
}: UnsavedChangesBarProps) {
  const sidebarMode = useAppStore((s) => s.settings?.appearance?.sidebarMode);
  const globalAccent = useAppStore((s) => s.settings?.appearance?.globalAccent ?? '#10b981');
  const unsavedShakeSeq = useAppStore((s) => s.unsavedShakeSeq);
  const setHasUnsavedChanges = useAppStore((s) => s.setHasUnsavedChanges);

  const effectiveAccent = accentColor || globalAccent;

  // Keep latest callbacks in refs so the Ctrl+S listener stays stable
  const onSaveRef = useRef(onSave);
  const dirtyRef = useRef(dirty);
  const savingRef = useRef(saving);
  onSaveRef.current = onSave;
  dirtyRef.current = dirty;
  savingRef.current = saving;

  // Track shake pulses triggered when the user tries to navigate away while dirty
  const initialSeqRef = useRef(unsavedShakeSeq);
  const [shakeParity, setShakeParity] = useState<'none' | 'a' | 'b'>('none');
  const [warningPrompt, setWarningPrompt] = useState(false);

  // Sync dirty flag to global navigation guard and always clean up on unmount
  useEffect(() => {
    if (!syncStoreDirty) return;
    setHasUnsavedChanges(dirty);
  }, [dirty, syncStoreDirty, setHasUnsavedChanges]);

  useEffect(() => {
    if (!syncStoreDirty) return;
    return () => {
      setHasUnsavedChanges(false);
    };
  }, [syncStoreDirty, setHasUnsavedChanges]);

  // Global Ctrl+S / Cmd+S shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirtyRef.current && !savingRef.current) {
          void onSaveRef.current();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Respond to blocked-navigation shake triggers smoothly without remounting DOM nodes
  useEffect(() => {
    if (unsavedShakeSeq === initialSeqRef.current) return;
    initialSeqRef.current = unsavedShakeSeq;
    if (!dirtyRef.current) return;

    setShakeParity(unsavedShakeSeq % 2 === 0 ? 'a' : 'b');
    setWarningPrompt(true);

    const clearShake = setTimeout(() => setShakeParity('none'), 520);
    const clearPrompt = setTimeout(() => setWarningPrompt(false), 2400);
    return () => {
      clearTimeout(clearShake);
      clearTimeout(clearPrompt);
    };
  }, [unsavedShakeSeq]);

  // Reset warning prompt once changes are saved or reverted
  useEffect(() => {
    if (!dirty) {
      setWarningPrompt(false);
      setShakeParity('none');
    }
  }, [dirty]);

  if (!dirty && !saved) {
    return null;
  }

  const leftOffsetClass = fullViewport
    ? 'left-0'
    : sidebarMode === 'expanded'
      ? 'left-56'
      : 'left-[74px]';

  const shakeClass =
    shakeParity === 'a'
      ? 'msm-unsaved-shake-a'
      : shakeParity === 'b'
        ? 'msm-unsaved-shake-b'
        : '';

  return (
    <div
      className={`fixed bottom-5 right-0 ${leftOffsetClass} ${zIndexClass} pointer-events-none flex justify-center px-4 transition-[left] duration-200`}
      role="status"
      aria-live="polite"
    >
      <div className="msm-unsaved-bar-enter pointer-events-auto max-w-full">
        <div
          className={`${shakeClass} flex flex-wrap items-center justify-between gap-3 sm:gap-5 px-4 py-2.5 rounded-2xl bg-[#0c1322]/95 backdrop-blur-xl border transition-[border-color,box-shadow] duration-200 ${
            warningPrompt
              ? 'border-amber-400/75 shadow-[0_18px_48px_-8px_rgba(0,0,0,0.9),0_0_24px_rgba(245,158,11,0.28)]'
              : 'border-white/15 shadow-[0_18px_48px_-10px_rgba(0,0,0,0.88)]'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {saved && !dirty ? (
              <>
                <AnimatedCheckmark size={16} color={effectiveAccent} />
                <span className="text-xs font-semibold text-emerald-300 whitespace-nowrap">
                  Changes saved
                </span>
              </>
            ) : (
              <>
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    warningPrompt ? 'bg-amber-400 animate-pulse' : 'bg-amber-400/90'
                  }`}
                />
                <span
                  className={`text-xs font-medium truncate ${
                    warningPrompt ? 'text-amber-200 font-semibold' : 'text-slate-200'
                  }`}
                >
                  {warningPrompt ? 'Save or revert your changes first' : label}
                </span>
                <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/10 text-[10px] font-mono text-slate-400">
                  Ctrl+S
                </kbd>
              </>
            )}
          </div>

          {dirty && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={saving}
                onClick={onRevert}
                className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-slate-600/55 hover:bg-slate-500/75 text-slate-100 border border-white/12 flex items-center gap-1.5 transition-colors disabled:opacity-45"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {revertLabel}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void onSave()}
                className="px-4 py-1.5 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-1.5 transition-all hover:brightness-110 disabled:opacity-50"
                style={{
                  backgroundColor: effectiveAccent,
                  boxShadow: `0 0 20px ${hexToRgba(effectiveAccent, 0.3)}`,
                }}
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : saveLabel}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
