import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../stores/useAppStore';

interface AnimatedCheckmarkProps {
  size?: number;
  color?: string;
  withCircle?: boolean;
  className?: string;
}

/**
 * Clean SVG stroke-dashoffset checkmark draw animation for completed actions
 * and success toasts. Respects user's animation preferences automatically.
 */
export function AnimatedCheckmark({
  size = 16,
  color = 'currentColor',
  withCircle = true,
  className = '',
}: AnimatedCheckmarkProps) {
  const animConfig = useAppStore((s) => s.settings?.appearance?.animations);
  const animate = (animConfig?.checkmarkDraw ?? true) && animConfig?.intensity !== 'reduced';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      {withCircle && (
        <circle
          cx="12"
          cy="12"
          r="10"
          stroke={color}
          strokeWidth="2"
          strokeLinecap="round"
          className={animate ? 'msm-check-circle' : undefined}
        />
      )}
      <path
        d="M7.5 12.5L10.6 15.6L16.8 9.2"
        stroke={color}
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={animate ? 'msm-check-path' : undefined}
      />
    </svg>
  );
}

/**
 * Helper hook for action buttons (Save, Copy, Verify) that pulses an animated
 * checkmark for `durationMs` when an action completes cleanly.
 */
export function useCompletedPulse(durationMs = 1800) {
  const [completed, setCompleted] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const trigger = useCallback(() => {
    setCompleted(false);
    // Double RAF ensures the SVG draw keyframes replay cleanly on repeated clicks
    requestAnimationFrame(() => {
      setCompleted(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCompleted(false), durationMs);
    });
  }, [durationMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return { completed, trigger };
}
