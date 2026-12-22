import type { ServerIconShape, ServerUiConfig } from '@msm/shared';
import { getAssetUrl } from '../../api/client';
import { getPresetIcon, hexToRgba } from '../../lib/format';

interface ServerAvatarProps {
  ui: ServerUiConfig;
  name: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const DIM_CLASSES = {
  sm: 'w-8 h-8',
  md: 'w-11 h-11',
  lg: 'w-14 h-14',
  xl: 'w-16 h-16',
};

const RADIUS_BY_SHAPE: Record<ServerIconShape, Record<'sm' | 'md' | 'lg' | 'xl', string>> = {
  rounded: {
    sm: 'rounded-lg',
    md: 'rounded-xl',
    lg: 'rounded-2xl',
    xl: 'rounded-2xl',
  },
  circle: {
    sm: 'rounded-full',
    md: 'rounded-full',
    lg: 'rounded-full',
    xl: 'rounded-full',
  },
  square: {
    sm: 'rounded-md',
    md: 'rounded-lg',
    lg: 'rounded-xl',
    xl: 'rounded-xl',
  },
};

const ICON_SIZES = {
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-7 h-7',
  xl: 'w-8 h-8',
};

export function getAvatarRadiusClass(
  shape: ServerIconShape | undefined,
  size: 'sm' | 'md' | 'lg' | 'xl' = 'md',
): string {
  return RADIUS_BY_SHAPE[shape ?? 'rounded'][size];
}

export function ServerAvatar({ ui, name, size = 'md', className = '' }: ServerAvatarProps) {
  const imgUrl = ui.iconType === 'image' ? getAssetUrl(ui.iconImage) : undefined;
  const Icon = getPresetIcon(ui.iconPreset);
  const shape = ui.iconShape ?? 'rounded';
  const radiusClass = getAvatarRadiusClass(shape, size);
  const frameClasses = `${DIM_CLASSES[size]} ${radiusClass}`;

  if (imgUrl) {
    const fit = ui.iconFit ?? 'cover';
    const zoom = Math.min(1.8, Math.max(1, ui.iconZoom ?? 1));
    const posX = Math.min(100, Math.max(0, ui.iconPositionX ?? 50));
    const posY = Math.min(100, Math.max(0, ui.iconPositionY ?? 50));
    const backdrop = ui.iconBackdrop ?? 'dark';

    const bgStyle =
      backdrop === 'accent'
        ? { backgroundColor: hexToRgba(ui.accentColor, 0.22) }
        : backdrop === 'transparent'
          ? undefined
          : { backgroundColor: 'rgba(9, 13, 22, 0.82)' };

    return (
      <div
        className={`${frameClasses} overflow-hidden relative shrink-0 border border-white/15 flex items-center justify-center ${className}`}
        style={bgStyle}
      >
        <img
          src={imgUrl}
          alt={name}
          draggable={false}
          className={`w-full h-full select-none pointer-events-none ${
            fit === 'contain' ? 'object-contain p-0.5' : 'object-cover'
          }`}
          style={{
            objectPosition: `${posX}% ${posY}%`,
            transform: zoom !== 1 ? `scale(${zoom})` : undefined,
            transformOrigin: `${posX}% ${posY}%`,
          }}
        />
      </div>
    );
  }

  return (
    <div
      className={`${frameClasses} flex items-center justify-center shrink-0 border transition-colors ${className}`}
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
