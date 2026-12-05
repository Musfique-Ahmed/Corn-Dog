import React, { type CSSProperties } from 'react';

export type StackGap = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type StackDirection = 'column' | 'column-reverse';
export type StackAlign = 'start' | 'center' | 'end' | 'stretch';
export type StackJustify = 'start' | 'center' | 'end' | 'between';

export interface StackProps {
  as?: keyof React.JSX.IntrinsicElements;
  gap?: StackGap;
  direction?: StackDirection;
  align?: StackAlign;
  justify?: StackJustify;
  wrap?: boolean;
  className?: string;
  style?: CSSProperties;
  children: React.ReactNode;
}

const gapMap: Record<StackGap, string> = {
  xs: 'var(--sp-1)',
  sm: 'var(--sp-2)',
  md: 'var(--sp-3)',
  lg: 'var(--sp-4)',
  xl: 'var(--sp-5)',
};

const alignMap: Record<StackAlign, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch',
};

const justifyMap: Record<StackJustify, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  between: 'space-between',
};

/**
 * Vertical layout primitive. Replaces inline `style={{ display: 'flex',
 * flexDirection: 'column', gap: N }}`. Token-driven; reads from --sp-*.
 *
 * Default gap is `md` (--sp-3, 12px) — the most common rhythm in the app.
 */
export function Stack({
  as: Tag = 'div',
  gap = 'md',
  direction = 'column',
  align,
  justify,
  wrap = false,
  className,
  style,
  children,
}: StackProps) {
  const composedStyle: CSSProperties = {
    display: 'flex',
    flexDirection: direction,
    gap: gapMap[gap],
    ...(align ? { alignItems: alignMap[align] } : {}),
    ...(justify ? { justifyContent: justifyMap[justify] } : {}),
    ...(wrap ? { flexWrap: 'wrap' } : {}),
    ...style,
  };

  return React.createElement(
    Tag,
    { className, style: composedStyle },
    children,
  );
}
