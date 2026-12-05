import React, { type CSSProperties } from 'react';

export type GridGap = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type GridColumns = number | { base?: number; sm?: number; md?: number; lg?: number };

export interface GridProps {
  as?: keyof React.JSX.IntrinsicElements;
  columns?: GridColumns;
  gap?: GridGap;
  minItemWidth?: string;
  className?: string;
  style?: CSSProperties;
  children: React.ReactNode;
}

const gapMap: Record<GridGap, string> = {
  xs: 'var(--sp-1)',
  sm: 'var(--sp-2)',
  md: 'var(--sp-3)',
  lg: 'var(--sp-4)',
  xl: 'var(--sp-5)',
};

/**
 * Responsive grid primitive. Two modes:
 *  - `columns={N}` or `columns={{ base, sm, md, lg }}` — explicit track count
 *  - `minItemWidth="240px"` — auto-fit with a floor width
 *
 * Token-driven gap (defaults to `md` / --sp-3). Replaces inline
 * `style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: N }}`.
 */
export function Grid({
  as: Tag = 'div',
  columns = 1,
  gap = 'md',
  minItemWidth,
  className,
  style,
  children,
}: GridProps) {
  let gridTemplateColumns: string;
  if (minItemWidth) {
    gridTemplateColumns = `repeat(auto-fit, minmax(${minItemWidth}, 1fr))`;
  } else if (typeof columns === 'number') {
    gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
  } else {
    // Build mobile-first responsive template using the base value as the
    // floor; we generate a single CSS string with media queries baked in.
    const { base = 1, sm, md, lg } = columns;
    gridTemplateColumns = `repeat(${base}, minmax(0, 1fr))`;
    // Apply higher breakpoints via inline @media isn't possible here; instead
    // we set a CSS custom property that the stylesheet in styles.css reads.
    style = {
      ...style,
      // expose the breakpoint values to the stylesheet
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      ['--grid-cols-sm' as string]: sm,
      ['--grid-cols-md' as string]: md,
      ['--grid-cols-lg' as string]: lg,
    } as CSSProperties;
  }

  const composedStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns,
    gap: gapMap[gap],
    minWidth: 0,
    ...style,
  };

  return React.createElement(
    Tag,
    { className, style: composedStyle, 'data-grid': '' },
    children,
  );
}
