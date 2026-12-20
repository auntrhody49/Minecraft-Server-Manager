import type { ServerUiConfig } from '@msm/shared';
import { getAssetUrl } from '../../api/client';
import { getPresetIcon, hexToRgba } from '../../lib/format';

interface ServerAvatarProps {
  ui: ServerUiConfig;
  name: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES = {
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-11 h-11 rounded-xl',
  lg: 'w-14 h-14 rounded-2xl',
  xl: 'w-16 h-16 rounded-2xl',
};

const ICON_SIZES = {
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-7 h-7',
  xl: 'w-8 h-8',
};

export function ServerAvatar({ ui, name, size = 'md', className = '' }: ServerAvatarProps) {
  const imgUrl = ui.iconType === 'image' ? getAssetUrl(ui.iconImage) : undefined;
  const Icon = getPresetIcon(ui.iconPreset);

  if (imgUrl) {
    return (
      <img
        src={imgUrl}
        alt={name}
        className={`${SIZE_CLASSES[size]} object-cover border border-white/10 shrink-0 ${className}`}
      />
    );
  }

  return (
    <div
      className={`${SIZE_CLASSES[size]} flex items-center justify-center shrink-0 border transition-colors ${className}`}
      style={{
        backgroundColor: hexToRgba(ui.accentColor, 0.16),
        borderColor: hexToRgba(ui.accentColor, 0.38),
        color: ui.accentColor,
      }}
    >
      <Icon className={ICON_SIZES[size]} />
    </div>
  );
}
