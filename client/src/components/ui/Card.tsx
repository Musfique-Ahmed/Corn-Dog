import { forwardRef, HTMLAttributes, ReactNode } from 'react';

export type CardPadded = 'sm' | 'md' | 'lg' | 'none';
export type CardAs = 'section' | 'article' | 'div' | 'aside';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: CardAs;
  padded?: CardPadded;
  interactive?: boolean;
  children?: ReactNode;
}

/**
 * One rounded surface, one border token, one shadow. The only card primitive.
 *
 * Use `interactive` when the entire card is clickable (the link-style
 * "Open chat" cards in StudentHome, the resource tile).
 */
export const Card = forwardRef<HTMLElement, CardProps>(function Card(
  { as: As = 'section', padded = 'md', interactive = false, className, children, ...rest },
  ref,
) {
  const classes = [
    'card',
    padded !== 'none' ? `card--${padded}` : '',
    interactive ? 'card--interactive' : '',
    interactive ? 'focus-ring' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    // @ts-expect-error — As is narrowed to a tag-name union; forwardRef typing is fine at runtime
    <As ref={ref} className={classes} {...rest}>
      {children}
    </As>
  );
});
