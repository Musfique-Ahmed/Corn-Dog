import { CSSProperties } from 'react';

export interface SkeletonProps {
  /** Width in px (number) or CSS string. Default 'auto'. */
  w?: number | string;
  /** Height in px (number) or CSS string. Default 14. */
  h?: number | string;
  /** Radius token. Defaults to radius-sm. */
  radius?: string;
  className?: string;
  /** Optional inline style override (use sparingly). */
  style?: CSSProperties;
}

/**
 * Tokenized loading shimmer. Replace ad-hoc loading spinners + custom
 * "skeleton" classes throughout the app with this single primitive.
 */
export function Skeleton({ w = 'auto', h = 14, radius = 'var(--radius-sm)', className, style }: SkeletonProps) {
  const widthVal = typeof w === 'number' ? `${w}px` : w;
  const heightVal = typeof h === 'number' ? `${h}px` : h;
  return (
    <div
      aria-hidden="true"
      className={['skeleton', className ?? ''].filter(Boolean).join(' ')}
      style={{ width: widthVal, height: heightVal, borderRadius: radius, ...style }}
    />
  );
}