import { useEffect, useMemo, useState } from 'react';
import {
  ACCENT_PRESETS,
  createDefaultAppearance,
  THEME_PRESETS,
  type AnimationIntensity,
  type AppCustomizationConfig,
  type AppSettings,
  type CloudProviderType,
  type CornerRadiusPreset,
  type GoogleDriveQuota,
  type ToastPosition,
} from '@msm/shared';
import {
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  Loader2,
  Palette,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { api } from '../../api/client';
import { formatBytes, hexToRgba } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import type { UpdateStatusPayload } from '../../types/desktop';
import { AnimatedCheckmark, useCompletedPulse } from '../ui/AnimatedCheckmark';
import { UnsavedChangesBar } from '../ui/UnsavedChangesBar';
import { RemoteSettingsPanel } from './RemoteSettingsPanel';

type SettingsCategory =
  | 'appearance'
  | 'layout'
  | 'animations'
  | 'system'
  | 'backups'
  | 'cloud'
  | 'tools'
  | 'security'
  | 'updates';

const CATEGORIES: Array<{
  id: SettingsCategory;
  label: string;
  subtitle: string;
  icon: typeof Palette;
}> = [
  { id: 'appearance', label: 'Appearance & Theme', subtitle: 'Colors, glass, typography', icon: Palette },
  { id: 'layout', label: 'Layout & Organizing', subtitle: 'Sidebar, hub grid, drag', icon: LayoutGrid },
  { id: 'animations', label: 'Animations & Toasts', subtitle: 'Motion, checkmarks, alerts', icon: Sparkles },
  { id: 'system', label: 'System & WoL Boot', subtitle: 'Pre-login daemon & tray', icon: Power },
  { id: 'backups', label: 'Backups & Storage', subtitle: 'Separate local backup dir', icon: HardDrive },
  { id: 'cloud', label: 'Google Drive Cloud', subtitle: 'Drive API, Mirror, rclone', icon: Cloud },
  { id: 'tools', label: 'Editor & Runtimes', subtitle: 'Notepad++, DDNS, Java', icon: FileText },
  { id: 'security', label: 'Remote Sharing & Security', subtitle: 'Port forwarding, TLS, audit', icon: Shield },
  { id: 'updates', label: 'Updates', subtitle: 'GitHub Releases auto-update', icon: Download },
];

export function AppSettingsView() {
  const settings = useAppStore((s) => s.settings);
  const systemInfo = useAppStore((s) => s.systemInfo);
  const refreshSettings = useAppStore((s) => s.refreshSettings);
  const refreshSystemInfo = useAppStore((s) => s.refreshSystemInfo);
  const applyAppearanceLocal = useAppStore((s) => s.applyAppearanceLocal);
  const pushToast = useAppStore((s) => s.pushToast);

  const [activeCat, setActiveCat] = useState<SettingsCategory>('appearance');
  const [draft, setDraft] = useState<AppSettings | null>(settings);
  const [savedSnapshot, setSavedSnapshot] = useState<AppSettings | null>(settings);
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [cfTokenInput, setCfTokenInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [bootBusy, setBootBusy] = useState(false);
  const [quota, setQuota] = useState<GoogleDriveQuota | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusPayload | null>(null);
  const savePulse = useCompletedPulse(1800);
  const previewCheckPulse = useCompletedPulse(1800);

  useEffect(() => {
    const bridge = window.msmDesktop;
    if (!bridge) return;
    void bridge.getUpdateStatus().then((st) => {
      if (st) setUpdateStatus(st);
    });
    return bridge.onUpdateStatus((st) => setUpdateStatus(st));
  }, []);

  useEffect(() => {
    if (settings && !savedSnapshot) {
      setDraft(settings);
      setSavedSnapshot(settings);
    }
  }, [settings, savedSnapshot]);

  const isDirty = useMemo(() => {
    if (!draft || !savedSnapshot) return false;
    if (clientSecretInput.trim() !== '' || cfTokenInput.trim() !== '') return true;
    return JSON.stringify(draft) !== JSON.stringify(savedSnapshot);
  }, [draft, savedSnapshot, clientSecretInput, cfTokenInput]);

  useEffect(() => {
    if (settings?.cloud.provider === 'gdrive-api' && settings.cloud.gdriveApi.connected) {
      void api.getGdriveQuota().then(setQuota).catch(() => setQuota(null));
    }
  }, [settings?.cloud.provider, settings?.cloud.gdriveApi.connected]);

  if (!draft) {
    return <div className="p-8 text-xs text-slate-400">Loading settings...</div>;
  }

  const appearance = draft.appearance;
  const globalAccent = appearance.globalAccent || '#10b981';
  const redirectUri = `http://127.0.0.1:${draft.daemonPort}/api/cloud/gdrive/callback`;

  const updateAppearance = (patch: Partial<AppCustomizationConfig>) => {
    const next: AppCustomizationConfig = {
      ...draft.appearance,
      ...patch,
      animations: patch.animations
        ? { ...draft.appearance.animations, ...patch.animations }
        : draft.appearance.animations,
      toasts: patch.toasts
        ? { ...draft.appearance.toasts, ...patch.toasts }
        : draft.appearance.toasts,
    };
    setDraft({ ...draft, appearance: next });
    applyAppearanceLocal(next);
  };

  const handleRevert = () => {
    if (!savedSnapshot) return;
    setDraft(savedSnapshot);
    setClientSecretInput('');
    setCfTokenInput('');
    applyAppearanceLocal(savedSnapshot.appearance);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.updateSettings({
        ...draft,
        ...(clientSecretInput.trim() ? { gdriveClientSecret: clientSecretInput.trim() } : {}),
        ...(cfTokenInput.trim() ? { cloudflareTunnelToken: cfTokenInput.trim() } : {}),
      });
      setClientSecretInput('');
      setCfTokenInput('');
      if (window.msmDesktop) {
        await window.msmDesktop.setMinimizeToTray(draft.minimizeToTray);
        await window.msmDesktop.setLaunchOnLogin(draft.launchOnWindowsLogin);
        if (typeof draft.includePrereleases === 'boolean') {
          await window.msmDesktop.setIncludePrereleases(draft.includePrereleases);
        }
      }
      setDraft(updated);
      setSavedSnapshot(updated);
      await refreshSettings();
      savePulse.trigger();
      pushToast({ level: 'success', title: 'App Settings Saved' });
    } catch (err) {
      pushToast({ level: 'error', title: 'Save failed', message: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleInstallBootService = async () => {
    setBootBusy(true);
    try {
      await api.installBootService();
      await refreshSystemInfo();
      pushToast({
        level: 'success',
        title: 'Pre-Login WoL Boot Service Installed',
        message: 'Minecraft Server Manager Daemon will now start automatically before Windows login.',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Install failed', message: (err as Error).message });
    } finally {
      setBootBusy(false);
    }
  };

  const handleUninstallBootService = async () => {
    setBootBusy(true);
    try {
      await api.uninstallBootService();
      await refreshSystemInfo();
      pushToast({ level: 'info', title: 'Pre-Login Boot Service Removed' });
    } catch (err) {
      pushToast({ level: 'error', title: 'Uninstall failed', message: (err as Error).message });
    } finally {
      setBootBusy(false);
    }
  };

  const handleConnectGdrive = async () => {
    try {
      const updated = await api.updateSettings({
        cloud: draft.cloud,
        ...(clientSecretInput.trim() ? { gdriveClientSecret: clientSecretInput.trim() } : {}),
      });
      setClientSecretInput('');
      setSavedSnapshot((prev) => (prev ? { ...prev, cloud: updated.cloud } : updated));
      setDraft((prev) => (prev ? { ...prev, cloud: updated.cloud } : updated));
      const { authUrl } = await api.beginGdriveAuth();
      if (window.msmDesktop) {
        await window.msmDesktop.openExternal(authUrl);
      } else {
        window.open(authUrl, '_blank', 'noopener');
      }
      pushToast({
        level: 'info',
        title: 'Complete Google Sign-In in Browser',
        message: 'Authorize access, then click Refresh once redirected.',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Google OAuth failed', message: (err as Error).message });
    }
  };

  const handleDisconnectGdrive = async () => {
    const res = await api.disconnectGdrive();
    setQuota(null);
    if (res.settings) {
      setSavedSnapshot((prev) => (prev ? { ...prev, cloud: res.settings.cloud } : res.settings));
      setDraft((prev) => (prev ? { ...prev, cloud: res.settings.cloud } : res.settings));
    }
    await refreshSettings();
    pushToast({ level: 'info', title: 'Google Drive Disconnected' });
  };

  const pickFolderInto = async (current: string, apply: (picked: string) => void) => {
    if (!window.msmDesktop) return;
    const picked = await window.msmDesktop.pickFolder(current || undefined);
    if (picked) apply(picked);
  };

  const pickNppExe = async () => {
    if (!window.msmDesktop) return;
    const picked = await window.msmDesktop.pickFile({
      title: 'Select notepad++.exe',
      defaultPath: draft.notepadPlusPlusPath,
      filters: [{ name: 'Executable', extensions: ['exe'] }],
    });
    if (picked) setDraft({ ...draft, notepadPlusPlusPath: picked });
  };

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left Settings Categories Rail */}
      <aside className="w-64 shrink-0 border-r border-white/[0.07] bg-black/15 p-4 flex flex-col gap-1.5 overflow-y-auto">
        <div className="px-2 pb-3">
          <h1 className="text-base font-bold text-white">Settings</h1>
          <p className="text-[11px] text-slate-400 mt-0.5">Customize UI, boot, backups &amp; cloud</p>
        </div>

        {CATEGORIES.map((cat) => {
          const active = activeCat === cat.id;
          return (
            <button
              key={cat.id}
              onClick={() => setActiveCat(cat.id)}
              className={`w-full text-left px-3 py-2.5 rounded-xl border transition-all flex items-center gap-3 ${
                active
                  ? 'text-white'
                  : 'bg-transparent border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
              }`}
              style={
                active
                  ? {
                      backgroundColor: hexToRgba(globalAccent, 0.14),
                      borderColor: hexToRgba(globalAccent, 0.38),
                    }
                  : undefined
              }
            >
              <cat.icon
                className="w-4 h-4 shrink-0"
                style={active ? { color: globalAccent } : undefined}
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold truncate">{cat.label}</div>
                <div className="text-[10px] text-slate-500 truncate">{cat.subtitle}</div>
              </div>
            </button>
          );
        })}

        <div className="mt-auto pt-4 px-2 border-t border-white/[0.06] text-[10px] text-slate-500 space-y-0.5">
          <div className="font-semibold text-slate-400">Minecraft Server Manager v0.1.0</div>
          <div>Licensed under MIT License</div>
        </div>
      </aside>

      {/* Right Content Pane */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Sticky Top Save Header */}
        <div className="px-8 py-4 border-b border-white/[0.06] flex items-center justify-between gap-4 shrink-0 bg-black/10 backdrop-blur-md">
          <div>
            <h2 className="text-lg font-bold text-white">
              {CATEGORIES.find((c) => c.id === activeCat)?.label}
            </h2>
            <p className="text-xs text-slate-400">
              {CATEGORIES.find((c) => c.id === activeCat)?.subtitle}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {isDirty && (
              <button
                disabled={saving}
                onClick={handleRevert}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-600/55 hover:bg-slate-500/75 border border-white/10 text-slate-100 flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Revert
              </button>
            )}
            <button
              disabled={saving}
              onClick={() => void handleSave()}
              className="px-5 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-2 transition-all hover:brightness-110"
              style={{
                backgroundColor: globalAccent,
                boxShadow: `0 0 22px ${hexToRgba(globalAccent, 0.28)}`,
              }}
            >
              {savePulse.completed ? (
                <>
                  <AnimatedCheckmark size={15} color="#020617" />
                  Saved!
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  {saving ? 'Saving...' : 'Save Settings'}
                </>
              )}
            </button>
          </div>
        </div>

        {/* Category Content */}
        <div className="flex-1 overflow-y-auto p-8">
          <div className="max-w-3xl space-y-6 pb-24">
            {/* 1. APPEARANCE & THEME */}
            {activeCat === 'appearance' && (
              <>
                <section className="msm-card border border-white/[0.08] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-bold text-white">Base Theme Palette</h3>
                      <p className="text-xs text-slate-400">Changes update live immediately across the entire app.</p>
                    </div>
                    <button
                      onClick={() => updateAppearance(createDefaultAppearance())}
                      className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-300 flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> Reset Defaults
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {THEME_PRESETS.map((t) => {
                      const selected = appearance.themePreset === t.id;
                      return (
                        <button
                          key={t.id}
                          onClick={() => updateAppearance({ themePreset: t.id })}
                          className={`p-3 rounded-xl border text-left transition-all ${
                            selected
                              ? 'border-white/50 bg-white/[0.08] scale-[1.01]'
                              : 'border-white/[0.08] bg-[#090d16]/50 hover:border-white/20'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 mb-2">
                            {t.previewSwatches.map((hex, i) => (
                              <span
                                key={i}
                                className="w-5 h-5 rounded-md border border-white/15"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                          <div className="text-xs font-semibold text-white">{t.name}</div>
                          <div className="text-[10px] text-slate-400 mt-0.5">{t.description}</div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="msm-card border border-white/[0.08] p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-bold text-white">Global Accent Color</h3>
                    <p className="text-xs text-slate-400">
                      Used in the Server Hub, Sidebar, and Settings (each server can still override its own accent color).
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {ACCENT_PRESETS.map((p) => (
                      <button
                        key={p.hex}
                        onClick={() => updateAppearance({ globalAccent: p.hex })}
                        title={p.name}
                        className={`w-8 h-8 rounded-xl border-2 transition-transform ${
                          globalAccent.toLowerCase() === p.hex.toLowerCase()
                            ? 'scale-110 border-white'
                            : 'border-transparent opacity-80 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: p.hex }}
                      />
                    ))}
                    <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#090d16]/70 border border-white/10 text-xs text-slate-300 cursor-pointer ml-1">
                      <span>Custom</span>
                      <input
                        type="color"
                        value={globalAccent}
                        onChange={(e) => updateAppearance({ globalAccent: e.target.value })}
                        className="w-5 h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                  </div>
                </section>

                <section className="msm-card border border-white/[0.08] p-5 space-y-5">
                  <h3 className="text-sm font-bold text-white">Surfaces, Corners &amp; Typography</h3>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs text-slate-300 mb-1.5">Card Corner Roundness</label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(['sharp', 'rounded', 'soft'] as CornerRadiusPreset[]).map((r) => (
                          <button
                            key={r}
                            onClick={() => updateAppearance({ cornerRadius: r })}
                            className={`py-2 rounded-xl text-xs capitalize border ${
                              appearance.cornerRadius === r
                                ? 'bg-white/15 border-white/35 text-white font-semibold'
                                : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {r}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-slate-300 mb-1.5">UI Font Scale</label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { val: 0.92, label: 'Compact (92%)' },
                          { val: 1, label: 'Standard' },
                          { val: 1.08, label: 'Large (108%)' },
                        ].map((opt) => (
                          <button
                            key={opt.val}
                            onClick={() => updateAppearance({ fontScale: opt.val })}
                            className={`py-2 rounded-xl text-xs border ${
                              appearance.fontScale === opt.val
                                ? 'bg-white/15 border-white/35 text-white font-semibold'
                                : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between text-xs text-slate-300 mb-1">
                        <span>Frosted Glass Card Blur</span>
                        <span className="font-mono text-slate-400">{appearance.glassBlurPx}px</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={28}
                        value={appearance.glassBlurPx}
                        onChange={(e) => updateAppearance({ glassBlurPx: Number(e.target.value) })}
                        className="w-full accent-emerald-500"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-xs text-slate-300 mb-1">
                        <span>Console Font Size</span>
                        <span className="font-mono text-slate-400">{appearance.consoleFontSize}px</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={16}
                        value={appearance.consoleFontSize}
                        onChange={(e) => updateAppearance({ consoleFontSize: Number(e.target.value) })}
                        className="w-full accent-emerald-500"
                      />
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* 2. LAYOUT & ORGANIZING */}
            {activeCat === 'layout' && (
              <section className="msm-card border border-white/[0.08] p-5 space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1.5">Sidebar Style</label>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          { id: 'compact', label: 'Compact Icon Rail' },
                          { id: 'expanded', label: 'Expanded Labels' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => updateAppearance({ sidebarMode: opt.id })}
                          className={`py-2.5 px-3 rounded-xl text-xs border ${
                            appearance.sidebarMode === opt.id
                              ? 'bg-white/15 border-white/35 text-white font-semibold'
                              : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-300 mb-1.5">Server Hub Columns</label>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'auto', label: 'Auto' },
                          { id: '2', label: '2 Cols' },
                          { id: '3', label: '3 Cols' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => updateAppearance({ hubColumns: opt.id })}
                          className={`py-2.5 rounded-xl text-xs border ${
                            appearance.hubColumns === opt.id
                              ? 'bg-white/15 border-white/35 text-white font-semibold'
                              : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-300 mb-1.5">Default Startup Page</label>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          { id: 'hub', label: 'Server Hub' },
                          { id: 'last-server', label: 'Last Opened Server' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => updateAppearance({ startupView: opt.id })}
                          className={`py-2.5 px-3 rounded-xl text-xs border ${
                            appearance.startupView === opt.id
                              ? 'bg-white/15 border-white/35 text-white font-semibold'
                              : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <label className="flex items-center justify-between gap-4 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-slate-100">
                      Enable Drag-and-Lift Server Reordering
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Drag server cards in the Hub or icons in the Sidebar to reorder them. Uncheck to lock your server order.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={appearance.dragReorderEnabled}
                    onChange={(e) => updateAppearance({ dragReorderEnabled: e.target.checked })}
                    className="w-4 h-4 accent-emerald-500"
                  />
                </label>
              </section>
            )}

            {/* 3. ANIMATIONS & TOASTS */}
            {activeCat === 'animations' && (
              <>
                <section className="msm-card border border-white/[0.08] p-5 space-y-4">
                  <h3 className="text-sm font-bold text-white">Motion &amp; Micro-Interactions</h3>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs text-slate-300 mb-1.5">Animation Intensity</label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(['full', 'subtle', 'reduced'] as AnimationIntensity[]).map((mode) => (
                          <button
                            key={mode}
                            onClick={() =>
                              updateAppearance({
                                animations: { ...appearance.animations, intensity: mode },
                              })
                            }
                            className={`py-2 rounded-xl text-xs capitalize border ${
                              appearance.animations.intensity === mode
                                ? 'bg-white/15 border-white/35 text-white font-semibold'
                                : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {mode}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-slate-300 mb-1.5">Animation Speed</label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { val: 0.7, label: 'Snappy' },
                          { val: 1, label: 'Normal' },
                          { val: 1.4, label: 'Relaxed' },
                        ].map((s) => (
                          <button
                            key={s.val}
                            onClick={() =>
                              updateAppearance({
                                animations: { ...appearance.animations, speed: s.val },
                              })
                            }
                            className={`py-2 rounded-xl text-xs border ${
                              appearance.animations.speed === s.val
                                ? 'bg-white/15 border-white/35 text-white font-semibold'
                                : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5 pt-1">
                    <label className="flex items-center justify-between gap-4 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3 cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-slate-200">Checkmark Draw on Completed Actions</div>
                        <div className="text-[11px] text-slate-500">Draws an animated SVG checkmark on save, copy, and success toasts.</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={appearance.animations.checkmarkDraw}
                        onChange={(e) =>
                          updateAppearance({
                            animations: { ...appearance.animations, checkmarkDraw: e.target.checked },
                          })
                        }
                        className="w-4 h-4 accent-emerald-500"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3 cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-slate-200">Drag-Lift Elevation Effect</div>
                        <div className="text-[11px] text-slate-500">Gently lifts and shadows server cards and widgets while dragging.</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={appearance.animations.dragLift}
                        onChange={(e) =>
                          updateAppearance({
                            animations: { ...appearance.animations, dragLift: e.target.checked },
                          })
                        }
                        className="w-4 h-4 accent-emerald-500"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3 cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-slate-200">Hover Lift on Server Cards</div>
                        <div className="text-[11px] text-slate-500">Subtle upward float when hovering cards in the Server Hub.</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={appearance.animations.cardHoverLift}
                        onChange={(e) =>
                          updateAppearance({
                            animations: { ...appearance.animations, cardHoverLift: e.target.checked },
                          })
                        }
                        className="w-4 h-4 accent-emerald-500"
                      />
                    </label>
                  </div>
                </section>

                <section className="msm-card border border-white/[0.08] p-5 space-y-4">
                  <h3 className="text-sm font-bold text-white">Toast Notifications</h3>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs text-slate-300 mb-1.5">Toast Corner Position</label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'bottom-right', label: 'Bottom Right' },
                            { id: 'top-right', label: 'Top Right' },
                            { id: 'bottom-left', label: 'Bottom Left' },
                          ] as Array<{ id: ToastPosition; label: string }>
                        ).map((pos) => (
                          <button
                            key={pos.id}
                            onClick={() =>
                              updateAppearance({ toasts: { ...appearance.toasts, position: pos.id } })
                            }
                            className={`py-2 px-2 rounded-xl text-[11px] border ${
                              appearance.toasts.position === pos.id
                                ? 'bg-white/15 border-white/35 text-white font-semibold'
                                : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {pos.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-slate-300 mb-1.5">Auto-Close Duration</label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { val: 3000, label: '3 sec' },
                          { val: 4500, label: '4.5 sec' },
                          { val: 8000, label: '8 sec' },
                        ].map((d) => (
                          <button
                            key={d.val}
                            onClick={() =>
                              updateAppearance({ toasts: { ...appearance.toasts, durationMs: d.val } })
                            }
                            className={`py-2 rounded-xl text-xs border ${
                              appearance.toasts.durationMs === d.val
                                ? 'bg-white/15 border-white/35 text-white font-semibold'
                                : 'bg-[#090d16]/60 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {d.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <label className="flex items-center justify-between gap-3 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3 cursor-pointer">
                      <span className="text-xs font-medium text-slate-200">Smooth Open / Close Animation</span>
                      <input
                        type="checkbox"
                        checked={appearance.toasts.animatedOpenClose}
                        onChange={(e) =>
                          updateAppearance({
                            toasts: { ...appearance.toasts, animatedOpenClose: e.target.checked },
                          })
                        }
                        className="w-4 h-4 accent-emerald-500"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-3 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3 cursor-pointer">
                      <span className="text-xs font-medium text-slate-200">Countdown Progress Bar</span>
                      <input
                        type="checkbox"
                        checked={appearance.toasts.showProgressBar}
                        onChange={(e) =>
                          updateAppearance({
                            toasts: { ...appearance.toasts, showProgressBar: e.target.checked },
                          })
                        }
                        className="w-4 h-4 accent-emerald-500"
                      />
                    </label>
                  </div>

                  {/* Interactive Test Controls */}
                  <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-white/[0.06]">
                    <button
                      onClick={() => {
                        previewCheckPulse.trigger();
                        pushToast({
                          level: 'success',
                          title: 'Action Completed!',
                          message: 'Hover to pause auto-close, or click X to see smooth exit.',
                        });
                      }}
                      className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 flex items-center gap-2"
                    >
                      {previewCheckPulse.completed ? (
                        <AnimatedCheckmark size={15} color="#34d399" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      Preview Checkmark &amp; Success Toast
                    </button>
                    <button
                      onClick={() =>
                        pushToast({
                          level: 'warning',
                          title: 'Sample Warning Toast',
                          message: 'Check position, progress bar, and close transition.',
                        })
                      }
                      className="px-3.5 py-2 rounded-xl text-xs font-medium bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300"
                    >
                      Preview Warning Toast
                    </button>
                  </div>
                </section>
              </>
            )}

            {/* 4. SYSTEM & WOL BOOT */}
            {activeCat === 'system' && (
              <section className="msm-card border border-white/[0.08] p-5 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                    <Power className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white flex items-center gap-2">
                      Wake-on-LAN / Pre-Login Boot Daemon
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full border ${
                          systemInfo?.bootService.installed
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-slate-500/15 text-slate-400 border-slate-500/30'
                        }`}
                      >
                        {systemInfo?.bootService.installed
                          ? `Installed (${systemInfo.bootService.state || 'Ready'})`
                          : 'Not Installed'}
                      </span>
                    </h3>
                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                      Registers the headless background daemon as a Windows <code className="text-slate-300">AtStartup</code>{' '}
                      SYSTEM task (<code className="text-slate-300">{systemInfo?.bootService.taskName}</code>) so servers
                      marked <strong>Auto-start on PC Boot</strong> launch automatically when you wake your PC via WoL — even before you log into Windows.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    disabled={bootBusy}
                    onClick={() => void handleInstallBootService()}
                    className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 disabled:opacity-50"
                  >
                    {systemInfo?.bootService.installed ? 'Reinstall / Update Boot Service (UAC)' : 'Install Pre-Login Boot Service (UAC)'}
                  </button>
                  {systemInfo?.bootService.installed && (
                    <button
                      disabled={bootBusy}
                      onClick={() => void handleUninstallBootService()}
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 disabled:opacity-50"
                    >
                      Uninstall Boot Service
                    </button>
                  )}
                  <button
                    onClick={() => void refreshSystemInfo()}
                    className="p-2 rounded-xl bg-white/[0.05] hover:bg-white/10 text-slate-300 border border-white/10"
                    title="Refresh service status"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-white/[0.06]">
                  <label className="flex items-center justify-between gap-3 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3.5 cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-slate-200">Close Window to System Tray</div>
                      <div className="text-[11px] text-slate-500">Keeps running servers alive in the background.</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.minimizeToTray}
                      onChange={(e) => setDraft({ ...draft, minimizeToTray: e.target.checked })}
                      className="w-4 h-4 accent-emerald-500"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3.5 cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-slate-200">Launch Tray UI on Windows Login</div>
                      <div className="text-[11px] text-slate-500">Starts desktop app minimized to tray after sign-in.</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.launchOnWindowsLogin}
                      onChange={(e) => setDraft({ ...draft, launchOnWindowsLogin: e.target.checked })}
                      className="w-4 h-4 accent-emerald-500"
                    />
                  </label>
                </div>
              </section>
            )}

            {/* 5. BACKUPS & STORAGE */}
            {activeCat === 'backups' && (
              <section className="msm-card border border-white/[0.08] p-5 space-y-4">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="w-5 h-5 text-amber-400" />
                  <div>
                    <h3 className="text-sm font-bold text-white">Separate Local Backup Root</h3>
                    <p className="text-xs text-slate-400">
                      Each server stores verified archives inside its own subfolder here — never inside your Minecraft server directory.
                    </p>
                  </div>
                </div>

                <div className="flex gap-2">
                  <input
                    value={draft.backupRootDir}
                    onChange={(e) => setDraft({ ...draft, backupRootDir: e.target.value })}
                    placeholder="C:\MinecraftBackups"
                    className="flex-1 bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                  {window.msmDesktop && (
                    <button
                      onClick={() =>
                        void pickFolderInto(draft.backupRootDir, (picked) =>
                          setDraft({ ...draft, backupRootDir: picked }),
                        )
                      }
                      className="px-3.5 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/12 border border-white/10 text-slate-200 flex items-center gap-1.5"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Browse...
                    </button>
                  )}
                </div>

                <div className="bg-[#090d16]/60 border border-emerald-500/20 rounded-xl p-4 space-y-1.5 text-xs">
                  <div className="font-semibold text-emerald-300 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4" />
                    Maximum-Caution Guarantees Active
                  </div>
                  <ul className="list-disc pl-5 text-[11px] text-slate-400 space-y-1">
                    <li>Blocks configuring any backup folder located inside a Minecraft server directory.</li>
                    <li>Running servers automatically flush chunks (<code className="text-slate-300">save-off → save-all flush → archive → save-on</code>).</li>
                    <li>Writes to <code className="text-slate-300">.tmp</code>, checks ZIP structure + SHA-256 &amp; MD5, and commits atomically with unique filenames.</li>
                    <li>Restores require the server stopped, exact name confirmation, and an automatic <code className="text-slate-300">pre-restore</code> safety snapshot first.</li>
                  </ul>
                </div>
              </section>
            )}

            {/* 6. GOOGLE DRIVE CLOUD */}
            {activeCat === 'cloud' && (
              <section className="msm-card border border-white/[0.08] p-5 space-y-4">
                <div className="flex items-center gap-2.5">
                  <Cloud className="w-5 h-5 text-sky-400" />
                  <div>
                    <h3 className="text-sm font-bold text-white">Google Drive Cloud Backup</h3>
                    <p className="text-xs text-slate-400">
                      Multi-GB 8 MB resumable uploads with MD5 verification and minimal <code className="text-slate-300">drive.file</code> scope.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'none', label: 'Disabled' },
                      { id: 'gdrive-api', label: 'Google Drive API' },
                      { id: 'gdrive-folder', label: 'Drive Desktop Folder' },
                      { id: 'rclone', label: 'rclone Remote' },
                    ] as Array<{ id: CloudProviderType; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() =>
                        setDraft({ ...draft, cloud: { ...draft.cloud, provider: opt.id } })
                      }
                      className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                        draft.cloud.provider === opt.id
                          ? 'bg-sky-500/15 border-sky-500/45 text-sky-200'
                          : 'bg-[#090d16]/60 border-white/[0.07] text-slate-400 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {draft.cloud.provider === 'gdrive-api' && (
                  <div className="bg-[#090d16]/75 border border-white/[0.07] rounded-xl p-4 space-y-4">
                    <div className="text-xs text-slate-300 space-y-1">
                      <div className="font-semibold text-sky-300">Direct Google Drive API v3 (8 MB Resumable Chunks + MD5 Check)</div>
                      <p className="text-[11px] text-slate-400">
                        Only accesses backup folders it creates (<code className="text-slate-300">drive.file</code>). Works even during pre-login WoL boot.
                      </p>
                      <div className="flex items-center gap-2 pt-1">
                        <code className="text-[11px] px-2.5 py-1 rounded bg-[#111827] border border-white/10 text-emerald-300 flex-1 truncate">
                          {redirectUri}
                        </code>
                        <button
                          onClick={() => {
                            void navigator.clipboard.writeText(redirectUri);
                            pushToast({ level: 'success', title: 'Redirect URI copied' });
                          }}
                          className="px-2.5 py-1 rounded bg-white/[0.06] hover:bg-white/10 text-xs text-slate-200 flex items-center gap-1"
                        >
                          <Copy className="w-3 h-3" /> Copy
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Google OAuth Client ID</label>
                        <input
                          value={draft.cloud.gdriveApi.clientId}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              cloud: {
                                ...draft.cloud,
                                gdriveApi: { ...draft.cloud.gdriveApi, clientId: e.target.value },
                              },
                            })
                          }
                          placeholder="xxxx.apps.googleusercontent.com"
                          className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          Client Secret {draft.cloud.gdriveApi.hasClientSecret ? '(Saved & encrypted ✓)' : ''}
                        </label>
                        <input
                          type="password"
                          value={clientSecretInput}
                          onChange={(e) => setClientSecretInput(e.target.value)}
                          placeholder={
                            draft.cloud.gdriveApi.hasClientSecret
                              ? '•••••••• (leave blank to keep current)'
                              : 'GOCSPX-...'
                          }
                          className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Google Drive Root Folder Name</label>
                        <input
                          value={draft.cloud.gdriveApi.folderName}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              cloud: {
                                ...draft.cloud,
                                gdriveApi: { ...draft.cloud.gdriveApi, folderName: e.target.value },
                              },
                            })
                          }
                          className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Remote Retention (backups per server)</label>
                        <input
                          type="number"
                          min={1}
                          max={500}
                          value={draft.cloud.remoteRetentionCount}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              cloud: {
                                ...draft.cloud,
                                remoteRetentionCount: parseInt(e.target.value, 10) || 15,
                              },
                            })
                          }
                          className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
                      <div className="text-xs">
                        {draft.cloud.gdriveApi.connected ? (
                          <span className="text-emerald-300 flex items-center gap-1.5 font-medium">
                            <CheckCircle2 className="w-4 h-4" />
                            Connected as {draft.cloud.gdriveApi.accountEmail || 'Google Account'}
                            {quota && quota.limitBytes > 0
                              ? ` (${formatBytes(quota.usageBytes)} / ${formatBytes(quota.limitBytes)})`
                              : ''}
                          </span>
                        ) : (
                          <span className="text-slate-400">Not connected yet</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {draft.cloud.gdriveApi.connected && (
                          <button
                            onClick={() => void handleDisconnectGdrive()}
                            className="px-3 py-1.5 rounded-lg text-xs bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30"
                          >
                            Disconnect
                          </button>
                        )}
                        <button
                          onClick={() => void handleConnectGdrive()}
                          className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 flex items-center gap-1.5"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          {draft.cloud.gdriveApi.connected ? 'Reconnect Google' : 'Sign in with Google'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {draft.cloud.provider === 'gdrive-folder' && (
                  <div className="bg-[#090d16]/75 border border-white/[0.07] rounded-xl p-4 space-y-3">
                    <div className="text-xs text-slate-300">
                      Zero-OAuth mirror into your Google Drive for Desktop synced folder (with MD5 check).
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={draft.cloud.gdriveFolder.mirrorPath}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            cloud: {
                              ...draft.cloud,
                              gdriveFolder: { mirrorPath: e.target.value },
                            },
                          })
                        }
                        placeholder="G:\My Drive\MinecraftBackups"
                        className="flex-1 bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      />
                      {window.msmDesktop && (
                        <button
                          onClick={() =>
                            void pickFolderInto(draft.cloud.gdriveFolder.mirrorPath, (picked) =>
                              setDraft({
                                ...draft,
                                cloud: { ...draft.cloud, gdriveFolder: { mirrorPath: picked } },
                              }),
                            )
                          }
                          className="px-3 py-2 rounded-lg text-xs bg-white/[0.06] hover:bg-white/10 text-slate-200 border border-white/10"
                        >
                          Browse...
                        </button>
                      )}
                    </div>
                    {systemInfo && systemInfo.detectedGdriveFolders.length > 0 && (
                      <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-400">
                        <span>Detected mounts:</span>
                        {systemInfo.detectedGdriveFolders.map((f) => (
                          <button
                            key={f}
                            onClick={() =>
                              setDraft({
                                ...draft,
                                cloud: {
                                  ...draft.cloud,
                                  gdriveFolder: { mirrorPath: `${f}\\MinecraftBackups` },
                                },
                              })
                            }
                            className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 font-mono"
                          >
                            {f}\MinecraftBackups
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {draft.cloud.provider === 'rclone' && (
                  <div className="bg-[#090d16]/75 border border-white/[0.07] rounded-xl p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">rclone Binary Path</label>
                      <input
                        value={draft.cloud.rclone.binaryPath}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            cloud: {
                              ...draft.cloud,
                              rclone: { ...draft.cloud.rclone, binaryPath: e.target.value },
                            },
                          })
                        }
                        className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Remote Destination</label>
                      <input
                        value={draft.cloud.rclone.remotePath}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            cloud: {
                              ...draft.cloud,
                              rclone: { ...draft.cloud.rclone, remotePath: e.target.value },
                            },
                          })
                        }
                        placeholder="gdrive:MinecraftBackups"
                        className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      />
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* 7. EDITOR & RUNTIMES */}
            {activeCat === 'tools' && (
              <section className="msm-card border border-white/[0.08] p-5 space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Notepad++ Executable Path</label>
                    <div className="flex gap-2">
                      <input
                        value={draft.notepadPlusPlusPath}
                        onChange={(e) => setDraft({ ...draft, notepadPlusPlusPath: e.target.value })}
                        className="flex-1 bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
                      />
                      {window.msmDesktop && (
                        <button
                          onClick={() => void pickNppExe()}
                          className="px-3 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/10 text-slate-200 border border-white/10"
                        >
                          Browse
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Default DDNS / Display Hostname</label>
                    <input
                      value={draft.defaultDisplayHost}
                      onChange={(e) => setDraft({ ...draft, defaultDisplayHost: e.target.value })}
                      placeholder="play.example.com"
                      className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
                    />
                  </div>
                </div>

                <div>
                  <div className="text-xs font-semibold text-slate-300 mb-2 flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5 text-amber-400" />
                    Detected Java Installations ({systemInfo?.javaInstallations.length ?? 0})
                  </div>
                  <div className="space-y-1.5">
                    {(systemInfo?.javaInstallations ?? []).map((j) => (
                      <div
                        key={j.path}
                        className="flex items-center justify-between gap-3 bg-[#090d16]/65 border border-white/[0.06] rounded-xl px-3 py-2 text-xs"
                      >
                        <span className="font-mono text-slate-200 truncate">{j.path}</span>
                        <span className="text-[11px] px-2 py-0.5 rounded bg-white/[0.07] text-slate-300 shrink-0">
                          Java {j.majorVersion ?? j.version} {j.vendor ? `• ${j.vendor}` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {/* 8. REMOTE SHARING & SECURITY */}
            {activeCat === 'security' && (
              <RemoteSettingsPanel
                draft={draft}
                setDraft={setDraft}
                cfTokenInput={cfTokenInput}
                setCfTokenInput={setCfTokenInput}
                dataDir={systemInfo?.dataDir}
              />
            )}

            {/* 9. UPDATES */}
            {activeCat === 'updates' && (
              <section className="msm-card border border-white/[0.08] p-5 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                      <Download className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white flex items-center gap-2">
                        Application Updates
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-white/[0.07] text-slate-200">
                          v{updateStatus?.currentVersion || '0.1.0'}
                        </span>
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Checks GitHub Releases automatically every 6 hours and verifies every download against <code className="text-slate-300">SHA256SUMS.txt</code> before installing.
                      </p>
                    </div>
                  </div>

                  {window.msmDesktop && (
                    <button
                      disabled={
                        updateStatus?.state === 'checking' ||
                        updateStatus?.state === 'downloading' ||
                        updateStatus?.state === 'verifying' ||
                        updateStatus?.state === 'installing'
                      }
                      onClick={() => void window.msmDesktop?.checkForUpdates()}
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-white/[0.06] hover:bg-white/12 border border-white/10 text-slate-100 flex items-center gap-2 disabled:opacity-50"
                    >
                      {updateStatus?.state === 'checking' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      Check for Updates
                    </button>
                  )}
                </div>

                <div className="bg-[#090d16]/70 border border-white/[0.07] rounded-xl p-4 space-y-3 text-xs">
                  <div className="flex justify-between items-center">
                    <span className="text-slate-400">Update Source</span>
                    <button
                      type="button"
                      onClick={() =>
                        void window.msmDesktop?.openExternal(
                          `https://github.com/${updateStatus?.repo || 'auntrhody49/Minecraft-Server-Manager'}/releases`,
                        )
                      }
                      className="font-mono text-sky-300 hover:text-sky-200 flex items-center gap-1"
                    >
                      {updateStatus?.repo || 'auntrhody49/Minecraft-Server-Manager'}
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-slate-400">Update Channel</span>
                    <span className="text-slate-200 font-medium">
                      {(draft.includePrereleases ??
                        updateStatus?.includePrereleases ??
                        (updateStatus?.currentVersion || '0.1.0').startsWith('0.'))
                        ? 'Pre-releases & Stable'
                        : 'Stable releases only'}
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-slate-400">Status</span>
                    <span className="font-semibold text-slate-100 capitalize">
                      {!window.msmDesktop
                        ? 'Available in desktop app'
                        : updateStatus?.state === 'up-to-date'
                          ? 'Up to date'
                          : updateStatus?.state === 'available'
                            ? `Update available (v${updateStatus.latestVersion}${updateStatus.isPrerelease ? ' pre-release' : ''})`
                            : updateStatus?.state === 'downloading'
                              ? `Downloading (${updateStatus.downloadPercent ?? 0}%)`
                              : updateStatus?.state || 'Idle'}
                    </span>
                  </div>

                  {updateStatus?.lastCheckedAt && (
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400">Last Checked</span>
                      <span className="text-slate-300">
                        {new Date(updateStatus.lastCheckedAt).toLocaleString()}
                      </span>
                    </div>
                  )}

                  {updateStatus?.error && (
                    <div className="p-2.5 rounded-lg bg-rose-500/12 border border-rose-500/30 text-rose-200">
                      {updateStatus.error}
                    </div>
                  )}

                  {updateStatus?.state === 'available' && (
                    <div className="pt-2 border-t border-white/[0.06] space-y-3">
                      {updateStatus.releaseNotes && (
                        <pre className="bg-[#070a11] border border-white/10 rounded-lg p-3 text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-40 overflow-y-auto">
                          {updateStatus.releaseNotes}
                        </pre>
                      )}
                      <button
                        type="button"
                        onClick={() => void window.msmDesktop?.downloadAndInstallUpdate()}
                        className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-2"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download &amp; Install v{updateStatus.latestVersion}
                      </button>
                    </div>
                  )}
                </div>

                <label className="flex items-center justify-between gap-4 bg-[#090d16]/60 border border-white/[0.06] rounded-xl p-3.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-slate-100">
                      Include Pre-release Updates
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Enabled automatically while on 0.x.y early builds so pre-releases appear in the top update banner. Disable once on v1.0.0+ for stable releases only.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={
                      draft.includePrereleases ??
                      updateStatus?.includePrereleases ??
                      (updateStatus?.currentVersion || '0.1.0').startsWith('0.')
                    }
                    onChange={(e) =>
                      setDraft({ ...draft, includePrereleases: e.target.checked })
                    }
                    className="w-4 h-4 accent-emerald-500"
                  />
                </label>

                <div className="flex items-center gap-2 text-[11px] text-slate-500">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>
                    Updates are pinned strictly to this GitHub repository and preserve all servers, settings, backups, and shared connections in ProgramData.
                  </span>
                </div>
              </section>
            )}
          </div>
        </div>
      </div>

      <UnsavedChangesBar
        dirty={isDirty}
        saving={saving}
        saved={savePulse.completed}
        accentColor={globalAccent}
        saveLabel="Save Settings"
        onSave={handleSave}
        onRevert={handleRevert}
      />
    </div>
  );
}
