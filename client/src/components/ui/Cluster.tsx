import React, { type CSSProperties } from 'react';

export type ClusterGap = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type ClusterAlign = 'start' | 'center' | 'end' | 'baseline';
export type ClusterJustify = 'start' | 'center' | 'end' | 'between';
export type ClusterBreakpoint = 'sm' | 'md' | 'lg';

export interface ClusterProps {
  as?: keyof React.JSX.IntrinsicElements;
  gap?: ClusterGap;
  align?: ClusterAlign;
  justify?: ClusterJustify;
  wrap?: boolean;
  collapseBelow?: ClusterBreakpoint;
  className?: string;
  style?: CSSProperties;
  children: React.ReactNode;
}

const gapMap: Record<ClusterGap, string> = {
  xs: 'var(--sp-1)',
  sm: 'var(--sp-2)',
  md: 'var(--sp-3)',
  lg: 'var(--sp-4)',
  xl: 'var(--sp-5)',
};

const alignMap: Record<ClusterAlign, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  baseline: 'baseline',
};

const justifyMap: Record<ClusterJustify, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  between: 'space-between',
};

/**
 * Horizontal layout primitive with wrap. Replaces inline `style={{
 * display: 'flex', alignItems: 'center', gap: N }}`.
 *
 * Default gap is `sm` (--sp-2, 8px); wrap is true by default so clusters
 * degrade gracefully on narrow viewports.
 */
export function Cluster({
  as: Tag = 'div',
  gap = 'sm',
  align,
  justify,
  wrap = true,
  collapseBelow,
  className,
  style,
  children,
}: ClusterProps) {
  const composedStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'row',
    flexWrap: wrap ? 'wrap' : 'nowrap',
    gap: gapMap[gap],
    ...(align ? { alignItems: alignMap[align] } : {}),
    ...(justify ? { justifyContent: justifyMap[justify] } : {}),
    ...(collapseBelow ? { minWidth: 0 } : {}),
    ...style,
  };

  return React.createElement(
    Tag,
    {
      className,
      style: composedStyle,
      'data-collapse-below': collapseBelow,
    },
    children,
  );
}
