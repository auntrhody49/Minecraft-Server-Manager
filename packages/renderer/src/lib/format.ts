import type { ServerLoader, ServerStatus } from '@msm/shared';
import {
  Anvil,
  Box,
  Compass,
  Crown,
  Flame,
  Ghost,
  Leaf,
  Shield,
  Skull,
  Sparkles,
  Sword,
  Terminal,
  type LucideIcon,
} from 'lucide-react';

export const PRESET_ICON_MAP: Record<string, LucideIcon> = {
  cube: Box,
  flame: Flame,
  skull: Skull,
  leaf: Leaf,
  sword: Sword,
  compass: Compass,
  sparkles: Sparkles,
  shield: Shield,
  anvil: Anvil,
  terminal: Terminal,
  ghost: Ghost,
  crown: Crown,
};

export function getPresetIcon(name?: string): LucideIcon {
  return (name && PRESET_ICON_MAP[name]) || Box;
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return `rgba(16, 185, 129, ${alpha})`;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[exp]}`;
}

export function formatUptime(seconds: number): string {
  if (seconds <= 0) return 'Offline';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function loaderLabel(loader: ServerLoader): string {
  const labels: Record<ServerLoader, string> = {
    fabric: 'Fabric',
    forge: 'Forge',
    neoforge: 'NeoForge',
    paper: 'Paper',
    purpur: 'Purpur',
    spigot: 'Spigot',
    vanilla: 'Vanilla',
    unknown: 'Custom',
  };
  return labels[loader] || loader;
}

export function statusColorClasses(status: ServerStatus): {
  dot: string;
  badge: string;
  label: string;
} {
  switch (status) {
    case 'running':
      return {
        dot: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]',
        badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        label: 'Online',
      };
    case 'starting':
      return {
        dot: 'bg-amber-400 animate-pulse',
        badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        label: 'Starting',
      };
    case 'stopping':
      return {
        dot: 'bg-orange-400 animate-pulse',
        badge: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
        label: 'Stopping',
      };
    case 'crashed':
      return {
        dot: 'bg-rose-500',
        badge: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
        label: 'Crashed',
      };
    default:
      return {
        dot: 'bg-slate-500',
        badge: 'bg-slate-500/15 text-slate-400 border-slate-600/30',
        label: 'Offline',
      };
  }
}

export async function openPathInNotepadPlusPlus(filePath: string, customExe?: string): Promise<string | null> {
  if (window.msmDesktop) {
    const res = await window.msmDesktop.openInNotepadPlusPlus(filePath, customExe);
    return res.ok ? null : res.error || 'Failed to launch Notepad++';
  }
  return 'Notepad++ launch requires running in the Windows desktop app.';
}

export async function openPathInExplorer(targetPath: string, highlightFile = false): Promise<string | null> {
  if (window.msmDesktop) {
    const res = await window.msmDesktop.openInExplorer(targetPath, highlightFile);
    return res.ok ? null : res.error || 'Failed to open File Explorer';
  }
  return 'File Explorer requires running in the Windows desktop app.';
}
