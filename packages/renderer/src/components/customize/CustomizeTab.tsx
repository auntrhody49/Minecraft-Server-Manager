import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ACCENT_PRESETS,
  BANNER_GRADIENTS,
  ICON_PRESETS,
  type BannerHeightPreset,
  type QuickCommand,
  type ServerIconBackdrop,
  type ServerIconFit,
  type ServerIconShape,
  type ServerProfile,
  type ServerTabId,
  type ServerUiConfig,
} from '@msm/shared';
import {
  Image as ImageIcon,
  Palette,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { api, getAssetUrl } from '../../api/client';
import { getPresetIcon, hexToRgba } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { ServerAvatar } from '../layout/ServerAvatar';
import { AnimatedCheckmark, useCompletedPulse } from '../ui/AnimatedCheckmark';
import { UnsavedChangesBar } from '../ui/UnsavedChangesBar';

interface CustomizeTabProps {
  server: ServerProfile;
}

const ALL_TABS: Array<{ id: ServerTabId; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'console', label: 'Console' },
  { id: 'config', label: 'Config' },
  { id: 'players', label: 'Players' },
  { id: 'mods', label: 'Mods / Plugins' },
  { id: 'files', label: 'Files' },
  { id: 'backups', label: 'Backups' },
  { id: 'schedules', label: 'Schedules' },
];

type NormalizedUiDraft = ServerUiConfig & {
  bannerHeight: BannerHeightPreset;
  bannerPositionY: number;
  ambientBackground: boolean;
  ambientBlurPx: number;
  ambientIntensity: number;
  surfaceOpacity: number;
  group: string;
  iconShape: ServerIconShape;
  iconFit: ServerIconFit;
  iconZoom: number;
  iconPositionX: number;
  iconPositionY: number;
  iconBackdrop: ServerIconBackdrop;
};

function normalizeUiDraft(raw: ServerUiConfig): NormalizedUiDraft {
  return {
    ...raw,
    bannerHeight: raw.bannerHeight ?? 'medium',
    bannerPositionY: raw.bannerPositionY ?? 50,
    ambientBackground: raw.ambientBackground ?? true,
    ambientBlurPx: raw.ambientBlurPx ?? 24,
    ambientIntensity: raw.ambientIntensity ?? 0.38,
    surfaceOpacity: raw.surfaceOpacity ?? 0.78,
    group: raw.group ?? '',
    iconShape: raw.iconShape ?? 'rounded',
    iconFit: raw.iconFit ?? 'cover',
    iconZoom: raw.iconZoom ?? 1,
    iconPositionX: raw.iconPositionX ?? 50,
    iconPositionY: raw.iconPositionY ?? 50,
    iconBackdrop: raw.iconBackdrop ?? 'dark',
  };
}

export function CustomizeTab({ server }: CustomizeTabProps) {
  const refreshServers = useAppStore((s) => s.refreshServers);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const pushToast = useAppStore((s) => s.pushToast);

  const [name, setName] = useState(server.name);
  const [description, setDescription] = useState(server.description || '');
  const [ui, setUi] = useState<NormalizedUiDraft>(() => normalizeUiDraft(server.ui));
  const [baseline, setBaseline] = useState(() => ({
    name: server.name,
    description: server.description || '',
    ui: normalizeUiDraft(server.ui),
  }));
  const [saving, setSaving] = useState(false);
  const savePulse = useCompletedPulse(1800);

  // Quick command builder
  const [cmdLabel, setCmdLabel] = useState('');
  const [cmdText, setCmdText] = useState('');
  const [cmdColor, setCmdColor] = useState(server.ui.accentColor);
  const [cmdConfirm, setCmdConfirm] = useState(false);

  const iconFileRef = useRef<HTMLInputElement>(null);
  const bannerFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const normalized = normalizeUiDraft(server.ui);
    setName(server.name);
    setDescription(server.description || '');
    setUi(normalized);
    setBaseline({
      name: server.name,
      description: server.description || '',
      ui: normalized,
    });
  }, [server.id]);

  const isRemote = Boolean(server.remote?.isRemote);
  const canEditServerIdentity =
    !isRemote || (server.remote?.permissions.includes('server.config') ?? false);
  const bannerImgUrl = ui.bannerType === 'image' ? getAssetUrl(ui.bannerImage) : undefined;
  const modsTabLabel =
    server.loader === 'paper' || server.loader === 'purpur' || server.loader === 'spigot'
      ? 'Plugins'
      : 'Mods';

  const isDirty = useMemo(() => {
    return (
      name !== baseline.name ||
      description !== baseline.description ||
      JSON.stringify(ui) !== JSON.stringify(baseline.ui)
    );
  }, [name, description, ui, baseline]);

  const revertChanges = () => {
    setName(baseline.name);
    setDescription(baseline.description);
    setUi({ ...baseline.ui });
  };

  const saveChanges = async () => {
    setSaving(true);
    try {
      const nextUi = {
        ...ui,
        group: ui.group?.trim() || undefined,
      };
      const savedName = name.trim() || server.name;
      if (canEditServerIdentity) {
        await api.updateServer(server.id, {
          name: savedName,
          description,
          ui: nextUi,
        });
      } else {
        await api.updateServerUi(server.id, nextUi);
      }
      const nextNormalized = normalizeUiDraft(nextUi);
      setName(savedName);
      setUi(nextNormalized);
      setBaseline({
        name: savedName,
        description,
        ui: nextNormalized,
      });
      await refreshServers();
      savePulse.trigger();
      pushToast({ level: 'success', title: `Custom UI saved for ${savedName}` });
    } catch (err) {
      pushToast({ level: 'error', title: 'Save failed', message: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleUploadAsset = async (kind: 'icon' | 'banner', file?: File) => {
    if (!file) return;
    try {
      const res = await api.uploadUiAsset(server.id, kind, file);
      const patchedUi = { ...res.ui };
      if (server.remote) {
        const prefix = `remote__${server.remote.connectionId}__`;
        if (patchedUi.iconImage && !patchedUi.iconImage.startsWith('remote__')) {
          patchedUi.iconImage = `${prefix}${patchedUi.iconImage}`;
        }
        if (patchedUi.bannerImage && !patchedUi.bannerImage.startsWith('remote__')) {
          patchedUi.bannerImage = `${prefix}${patchedUi.bannerImage}`;
        }
      }
      const assetPatch =
        kind === 'icon'
          ? { iconType: 'image' as const, iconImage: patchedUi.iconImage }
          : { bannerType: 'image' as const, bannerImage: patchedUi.bannerImage };
      setUi((prev) => ({ ...prev, ...assetPatch }));
      setBaseline((prev) => ({ ...prev, ui: { ...prev.ui, ...assetPatch } }));
      await refreshServers();
      pushToast({
        level: 'success',
        title: kind === 'banner' ? 'Banner Image Uploaded' : 'Server Icon Uploaded',
        message:
          kind === 'banner'
            ? 'Adjust blur, focal point, and glass blend below.'
            : 'Adjust icon shape, fit, or zoom below so it frames cleanly.',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Upload failed', message: (err as Error).message });
    }
  };

  const toggleTab = (tabId: ServerTabId) => {
    const has = ui.visibleTabs.includes(tabId);
    const next = has
      ? ui.visibleTabs.filter((t) => t !== tabId)
      : [...ui.visibleTabs.filter((t) => t !== 'customize'), tabId, 'customize' as ServerTabId];
    if (next.filter((t) => t !== 'customize').length === 0) return;
    setUi({ ...ui, visibleTabs: next });
  };

  const addQuickCommand = () => {
    if (!cmdLabel.trim() || !cmdText.trim()) return;
    const item: QuickCommand = {
      id: `qcmd-${Date.now()}`,
      label: cmdLabel.trim(),
      command: cmdText.trim(),
      color: cmdColor,
      confirm: cmdConfirm,
    };
    setUi({ ...ui, quickCommands: [...ui.quickCommands, item] });
    setCmdLabel('');
    setCmdText('');
    setCmdConfirm(false);
  };

  const handleUnregister = async () => {
    if (server.remote) {
      const ok = window.confirm(
        `Disconnect from shared host "${server.remote.hostLabel}"?\n\nYou can reconnect later only if the host sends a new invite code.`,
      );
      if (!ok) return;
      try {
        await api.removeRemoteConnection(server.remote.connectionId);
        await refreshServers();
        setActiveView({ kind: 'hub' }, true);
        pushToast({ level: 'info', title: `Disconnected from ${server.remote.hostLabel}` });
      } catch (err) {
        pushToast({ level: 'error', title: 'Disconnect failed', message: (err as Error).message });
      }
      return;
    }

    const ok = window.confirm(
      `Remove "${server.name}" from Minecraft Server Manager?\n\nYour files in ${server.path} will NOT be modified or deleted.`,
    );
    if (!ok) return;
    try {
      await api.deleteServer(server.id);
      await refreshServers();
      setActiveView({ kind: 'hub' }, true);
      pushToast({ level: 'info', title: `Unregistered ${server.name}` });
    } catch (err) {
      pushToast({ level: 'error', title: 'Cannot remove server', message: (err as Error).message });
    }
  };

  return (
    <div className="space-y-6 max-w-4xl pb-20">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Palette className="w-4 h-4" style={{ color: ui.accentColor }} />
            Customize Panel for {server.name}
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Personalize this server&apos;s banner, full-workspace ambient blur, frosted glass opacity, accent color, icon, tabs, and quick commands.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isDirty && (
            <button
              disabled={saving}
              onClick={revertChanges}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-600/55 hover:bg-slate-500/75 border border-white/10 text-slate-100 flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Revert
            </button>
          )}
          <button
            disabled={saving}
            onClick={() => void saveChanges()}
            className="px-5 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-1.5 shadow-lg transition-all"
            style={{ backgroundColor: ui.accentColor }}
          >
            {savePulse.completed ? (
              <>
                <AnimatedCheckmark size={15} color="#020617" />
                Saved!
              </>
            ) : (
              <>
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Customization'}
              </>
            )}
          </button>
        </div>
      </div>

      {/* Hero Banner & Full-UI Ambient Background Blend */}
      <div className="msm-card border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" style={{ color: ui.accentColor }} />
              Banner Image &amp; Full-UI Ambient Background Blend
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Your banner appears full-bleed at the top and softly blurs down behind the entire server workspace.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={bannerFileRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.gif"
              className="hidden"
              onChange={(e) => {
                void handleUploadAsset('banner', e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            {ui.bannerType === 'image' && (
              <button
                onClick={() => setUi({ ...ui, bannerType: 'gradient' })}
                className="px-2.5 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-300 flex items-center gap-1"
              >
                <X className="w-3.5 h-3.5" /> Use Gradient
              </button>
            )}
            <button
              onClick={() => bannerFileRef.current?.click()}
              className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-950 flex items-center gap-1.5"
              style={{ backgroundColor: ui.accentColor }}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              Upload Banner Image
            </button>
          </div>
        </div>

        {/* Live Miniature Preview of Banner + Blended Workspace */}
        <div className="relative rounded-2xl overflow-hidden border border-white/10 h-44 bg-[#090d16]">
          {/* Ambient blurred background layer */}
          {ui.ambientBackground && (
            <div
              className="absolute -inset-6 bg-cover bg-no-repeat"
              style={
                bannerImgUrl
                  ? {
                      backgroundImage: `url(${bannerImgUrl})`,
                      backgroundPosition: `50% ${ui.bannerPositionY}%`,
                      filter: `blur(${ui.ambientBlurPx}px) saturate(1.25)`,
                      opacity: ui.ambientIntensity,
                    }
                  : {
                      background: ui.bannerGradient,
                      filter: `blur(${Math.max(12, ui.ambientBlurPx)}px)`,
                      opacity: ui.ambientIntensity + 0.12,
                    }
              }
            />
          )}
          {/* Crisp top hero strip */}
          <div className="relative h-24 w-full overflow-hidden">
            <div
              className="absolute inset-0 bg-cover bg-no-repeat"
              style={
                bannerImgUrl
                  ? {
                      backgroundImage: `url(${bannerImgUrl})`,
                      backgroundPosition: `50% ${ui.bannerPositionY}%`,
                    }
                  : { background: ui.bannerGradient }
              }
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(180deg, rgba(9,13,22,0.12) 0%, rgba(9,13,22,0.88) 100%)',
              }}
            />
            <div className="relative z-10 h-full flex items-end p-3">
              <span className="text-sm font-bold text-white drop-shadow">{name || server.name}</span>
            </div>
          </div>
          {/* Mock frosted glass card preview below hero */}
          <div className="relative z-10 px-3 pt-2 flex gap-2">
            <div
              className="flex-1 h-14 rounded-xl border border-white/10 p-2 text-[10px] text-slate-300 backdrop-blur-md"
              style={{ backgroundColor: `rgba(15, 22, 35, ${ui.surfaceOpacity})` }}
            >
              Frosted card surface ({Math.round(ui.surfaceOpacity * 100)}% opacity)
            </div>
            <div
              className="w-28 h-14 rounded-xl border border-white/10 p-2 text-[10px] text-slate-300 backdrop-blur-md"
              style={{ backgroundColor: `rgba(15, 22, 35, ${ui.surfaceOpacity})` }}
            >
              Blur: {ui.ambientBlurPx}px
            </div>
          </div>
        </div>

        {/* Sliders & Banner Controls */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div>
            <label className="block text-xs text-slate-300 mb-1.5">Hero Banner Height</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(['compact', 'medium', 'tall'] as BannerHeightPreset[]).map((h) => (
                <button
                  key={h}
                  onClick={() => setUi({ ...ui, bannerHeight: h })}
                  className={`py-1.5 rounded-lg text-xs capitalize border transition-colors ${
                    ui.bannerHeight === h
                      ? 'bg-white/15 border-white/30 text-white font-semibold'
                      : 'bg-[#090d16]/70 border-white/10 text-slate-400 hover:text-white'
                  }`}
                >
                  {h}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 bg-[#090d16]/60 border border-white/[0.07] rounded-xl px-3.5 py-2.5 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-slate-200">Blend Banner Into Full UI</div>
              <div className="text-[11px] text-slate-500">Ambient blurred glow behind all tabs &amp; cards</div>
            </div>
            <input
              type="checkbox"
              checked={ui.ambientBackground}
              onChange={(e) => setUi({ ...ui, ambientBackground: e.target.checked })}
              className="w-4 h-4 accent-emerald-500"
            />
          </label>

          <div>
            <div className="flex justify-between text-xs text-slate-300 mb-1">
              <span>Banner Focal Point (Vertical)</span>
              <span className="font-mono text-slate-400">{ui.bannerPositionY}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={ui.bannerPositionY}
              onChange={(e) => setUi({ ...ui, bannerPositionY: Number(e.target.value) })}
              className="w-full accent-emerald-500"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-slate-300 mb-1">
              <span>Background Blur Strength</span>
              <span className="font-mono text-slate-400">{ui.ambientBlurPx}px</span>
            </div>
            <input
              type="range"
              min={0}
              max={48}
              value={ui.ambientBlurPx}
              onChange={(e) => setUi({ ...ui, ambientBlurPx: Number(e.target.value) })}
              className="w-full accent-emerald-500"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-slate-300 mb-1">
              <span>Background Blend Intensity</span>
              <span className="font-mono text-slate-400">{Math.round(ui.ambientIntensity * 100)}%</span>
            </div>
            <input
              type="range"
              min={5}
              max={85}
              value={Math.round(ui.ambientIntensity * 100)}
              onChange={(e) => setUi({ ...ui, ambientIntensity: Number(e.target.value) / 100 })}
              className="w-full accent-emerald-500"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-slate-300 mb-1">
              <span>Frosted Card Opacity</span>
              <span className="font-mono text-slate-400">{Math.round(ui.surfaceOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min={45}
              max={96}
              value={Math.round(ui.surfaceOpacity * 100)}
              onChange={(e) => setUi({ ...ui, surfaceOpacity: Number(e.target.value) / 100 })}
              className="w-full accent-emerald-500"
            />
          </div>
        </div>

        {/* Gradient Presets */}
        <div>
          <label className="block text-xs text-slate-400 mb-2">Or Pick a Gradient Banner Preset</label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {BANNER_GRADIENTS.map((g) => {
              const selected = ui.bannerType === 'gradient' && ui.bannerGradient === g.css;
              return (
                <button
                  key={g.id}
                  onClick={() => setUi({ ...ui, bannerType: 'gradient', bannerGradient: g.css })}
                  className={`h-12 rounded-xl p-2 flex items-end text-[11px] font-semibold text-white border-2 transition-all ${
                    selected ? 'border-white scale-[1.02]' : 'border-white/10 opacity-85 hover:opacity-100'
                  }`}
                  style={{ background: g.css }}
                >
                  {g.name}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Identity, Accent & Icon */}
      <div className="msm-card border border-white/[0.08] p-5 space-y-4">
        <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Server Identity &amp; Organization</div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs text-slate-300 mb-1">Display Name</label>
            <input
              disabled={!canEditServerIdentity}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">Group / Folder Tag (Optional)</label>
            <input
              value={ui.group || ''}
              onChange={(e) => setUi({ ...ui, group: e.target.value })}
              placeholder="e.g. Modpacks, Survival, Testing"
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">Short Tagline</label>
            <input
              disabled={!canEditServerIdentity}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Forge 1.20.1 Modpack"
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
            />
          </div>
        </div>

        {/* Accent Color */}
        <div>
          <label className="block text-xs text-slate-300 mb-2">Accent Color</label>
          <div className="flex flex-wrap items-center gap-2">
            {ACCENT_PRESETS.map((p) => (
              <button
                key={p.hex}
                onClick={() => setUi({ ...ui, accentColor: p.hex })}
                title={p.name}
                className={`w-8 h-8 rounded-xl border-2 transition-transform ${
                  ui.accentColor.toLowerCase() === p.hex.toLowerCase()
                    ? 'scale-110 border-white'
                    : 'border-transparent opacity-80 hover:opacity-100'
                }`}
                style={{ backgroundColor: p.hex }}
              />
            ))}
            <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#090d16]/80 border border-white/10 text-xs text-slate-300 cursor-pointer ml-1">
              <span>Custom</span>
              <input
                type="color"
                value={ui.accentColor}
                onChange={(e) => setUi({ ...ui, accentColor: e.target.value })}
                className="w-5 h-5 bg-transparent border-0 cursor-pointer"
              />
            </label>
          </div>
        </div>

        {/* Icon Picker & Image Framing */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs text-slate-300">Server Icon (Sidebar, Hub &amp; Header)</label>
            <div className="flex items-center gap-2">
              <input
                ref={iconFileRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.gif"
                className="hidden"
                onChange={(e) => {
                  void handleUploadAsset('icon', e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              {ui.iconType === 'image' && (
                <button
                  onClick={() => setUi({ ...ui, iconType: 'preset' })}
                  className="px-2.5 py-1 rounded-lg text-xs bg-white/[0.04] hover:bg-white/10 border border-white/10 text-slate-300 flex items-center gap-1"
                >
                  <X className="w-3 h-3" /> Use Preset Icon
                </button>
              )}
              <button
                onClick={() => iconFileRef.current?.click()}
                className="px-3 py-1 rounded-lg text-xs bg-white/[0.06] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload Custom Icon
              </button>
            </div>
          </div>

          {/* Live Image Icon Framing Studio */}
          {ui.iconType === 'image' && ui.iconImage && (
            <div className="bg-[#090d16]/75 border border-white/10 rounded-2xl p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="flex items-end gap-3">
                    <div className="flex flex-col items-center gap-1">
                      <ServerAvatar ui={ui} name={name || server.name} size="xl" className="shadow-xl" />
                      <span className="text-[10px] text-slate-500">Header</span>
                    </div>
                    <div className="flex flex-col items-center gap-1">
                      <ServerAvatar ui={ui} name={name || server.name} size="md" />
                      <span className="text-[10px] text-slate-500">Sidebar</span>
                    </div>
                    <div className="flex flex-col items-center gap-1">
                      <ServerAvatar ui={ui} name={name || server.name} size="sm" />
                      <span className="text-[10px] text-slate-500">Small</span>
                    </div>
                  </div>
                  <div className="text-xs text-slate-400 max-w-xs leading-relaxed">
                    <div className="font-semibold text-slate-200 mb-0.5">Custom Image Framing</div>
                    Choose <strong>Circle</strong> for round emblems, increase <strong>Zoom</strong> to trim white corners, or pick <strong>Fit Whole</strong> for wide/transparent logos.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setUi({
                      ...ui,
                      iconShape: 'rounded',
                      iconFit: 'cover',
                      iconZoom: 1,
                      iconPositionX: 50,
                      iconPositionY: 50,
                      iconBackdrop: 'dark',
                    })
                  }
                  className="px-2.5 py-1.5 rounded-lg text-[11px] bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-300 flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" /> Reset Framing
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1.5">Frame Shape</label>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'rounded', label: 'Rounded' },
                        { id: 'circle', label: 'Circle' },
                        { id: 'square', label: 'Square' },
                      ] as Array<{ id: ServerIconShape; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setUi({ ...ui, iconShape: opt.id })}
                        className={`py-1.5 rounded-lg text-[11px] border transition-colors ${
                          ui.iconShape === opt.id
                            ? 'bg-white/15 border-white/35 text-white font-semibold'
                            : 'bg-[#0f1623] border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1.5">Image Fit</label>
                  <div className="grid grid-cols-2 gap-1">
                    {(
                      [
                        { id: 'cover', label: 'Fill (Crop)' },
                        { id: 'contain', label: 'Fit Whole' },
                      ] as Array<{ id: ServerIconFit; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setUi({ ...ui, iconFit: opt.id })}
                        className={`py-1.5 rounded-lg text-[11px] border transition-colors ${
                          ui.iconFit === opt.id
                            ? 'bg-white/15 border-white/35 text-white font-semibold'
                            : 'bg-[#0f1623] border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1.5">Icon Backdrop</label>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'dark', label: 'Dark' },
                        { id: 'transparent', label: 'Clear' },
                        { id: 'accent', label: 'Accent' },
                      ] as Array<{ id: ServerIconBackdrop; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setUi({ ...ui, iconBackdrop: opt.id })}
                        className={`py-1.5 rounded-lg text-[11px] border transition-colors ${
                          ui.iconBackdrop === opt.id
                            ? 'bg-white/15 border-white/35 text-white font-semibold'
                            : 'bg-[#0f1623] border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                <div>
                  <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                    <span>Zoom</span>
                    <span className="font-mono text-slate-400">{Math.round(ui.iconZoom * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={180}
                    step={2}
                    value={Math.round(ui.iconZoom * 100)}
                    onChange={(e) => setUi({ ...ui, iconZoom: Number(e.target.value) / 100 })}
                    className="w-full accent-emerald-500"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                    <span>Horizontal Position</span>
                    <span className="font-mono text-slate-400">{ui.iconPositionX}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={ui.iconPositionX}
                    onChange={(e) => setUi({ ...ui, iconPositionX: Number(e.target.value) })}
                    className="w-full accent-emerald-500"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                    <span>Vertical Position</span>
                    <span className="font-mono text-slate-400">{ui.iconPositionY}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={ui.iconPositionY}
                    onChange={(e) => setUi({ ...ui, iconPositionY: Number(e.target.value) })}
                    className="w-full accent-emerald-500"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-6 sm:grid-cols-12 gap-2">
            {ICON_PRESETS.map((preset) => {
              const Icon = getPresetIcon(preset);
              const selected = ui.iconType === 'preset' && ui.iconPreset === preset;
              return (
                <button
                  key={preset}
                  onClick={() => setUi({ ...ui, iconType: 'preset', iconPreset: preset })}
                  className={`h-10 rounded-xl border flex items-center justify-center transition-all ${
                    selected ? 'scale-105' : 'bg-[#090d16]/70 border-white/[0.07] text-slate-400 hover:text-white'
                  }`}
                  style={
                    selected
                      ? {
                          backgroundColor: hexToRgba(ui.accentColor, 0.2),
                          borderColor: ui.accentColor,
                          color: ui.accentColor,
                        }
                      : undefined
                  }
                  title={preset}
                >
                  <Icon className="w-4 h-4" />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Visible Tabs Per Server */}
      <div className="msm-card border border-white/[0.08] p-5 space-y-3">
        <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
          Visible Navigation Tabs for This Server
        </div>
        <div className="flex flex-wrap gap-2">
          {ALL_TABS.map((t) => {
            const active = ui.visibleTabs.includes(t.id);
            return (
              <button
                key={t.id}
                onClick={() => toggleTab(t.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                  active
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
                    : 'bg-[#090d16]/70 border-white/[0.08] text-slate-500 hover:text-slate-300'
                }`}
              >
                {active ? '✓ ' : '+ '}
                {t.id === 'mods' ? modsTabLabel : t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Quick Command Buttons */}
      <div className="msm-card border border-white/[0.08] p-5 space-y-4">
        <div className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
          <Zap className="w-3.5 h-3.5" style={{ color: ui.accentColor }} />
          Custom Dashboard Command Buttons
        </div>

        <div className="space-y-2">
          {ui.quickCommands.map((cmd) => (
            <div
              key={cmd.id}
              className="flex items-center justify-between gap-3 bg-[#090d16]/70 border border-white/[0.06] rounded-xl px-3.5 py-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-3 h-3 rounded-full shrink-0"
                  style={{ backgroundColor: cmd.color || ui.accentColor }}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">{cmd.label}</div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">{cmd.command}</div>
                </div>
                {cmd.confirm && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                    Confirm
                  </span>
                )}
              </div>
              <button
                onClick={() =>
                  setUi({
                    ...ui,
                    quickCommands: ui.quickCommands.filter((c) => c.id !== cmd.id),
                  })
                }
                className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-300"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-2 border-t border-white/[0.06]">
          <input
            value={cmdLabel}
            onChange={(e) => setCmdLabel(e.target.value)}
            placeholder="Button label (e.g. Peaceful Mode)"
            className="sm:col-span-4 bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
          />
          <input
            value={cmdText}
            onChange={(e) => setCmdText(e.target.value)}
            placeholder="Command (e.g. difficulty peaceful)"
            className="sm:col-span-5 bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
          />
          <div className="sm:col-span-3 flex items-center gap-2">
            <input
              type="color"
              value={cmdColor}
              onChange={(e) => setCmdColor(e.target.value)}
              className="w-8 h-8 rounded bg-transparent border-0 cursor-pointer"
            />
            <button
              onClick={addQuickCommand}
              className="flex-1 py-2 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/20 text-white flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>
          <label className="sm:col-span-12 flex items-center gap-2 text-xs text-slate-400">
            <input
              type="checkbox"
              checked={cmdConfirm}
              onChange={(e) => setCmdConfirm(e.target.checked)}
            />
            Ask for confirmation before running this command
          </label>
        </div>
      </div>

      {/* Safe Unregister / Disconnect Shared Host */}
      <div className="bg-rose-500/10 backdrop-blur-md border border-rose-500/25 rounded-2xl p-5 flex items-center justify-between gap-4">
        <div>
          <div className="text-xs font-bold text-rose-300">
            {server.remote ? `Disconnect Shared Host (${server.remote.hostLabel})` : 'Remove Server from Manager'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {server.remote ? (
              <>Removes this remote connection from your desktop app without affecting the host server.</>
            ) : (
              <>
                Only removes this server profile from Minecraft Server Manager. Your folder at{' '}
                <code className="text-slate-300">{server.path}</code> is never touched or deleted.
              </>
            )}
          </div>
        </div>
        <button
          onClick={() => void handleUnregister()}
          className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 shrink-0"
        >
          {server.remote ? 'Disconnect Host' : 'Remove Profile'}
        </button>
      </div>

      <UnsavedChangesBar
        dirty={isDirty}
        saving={saving}
        saved={savePulse.completed}
        accentColor={ui.accentColor}
        saveLabel="Save Customization"
        onSave={saveChanges}
        onRevert={revertChanges}
      />
    </div>
  );
}
