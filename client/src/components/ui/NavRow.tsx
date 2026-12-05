import { forwardRef, ButtonHTMLAttributes, ReactNode } from 'react';

export type NavRowVariant = 'default' | 'footer';
export type NavRowDensity = 'comfortable' | 'compact';

export interface NavRowProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Icon rendered before the label. */
  leftIcon?: ReactNode;
  /** Visible row label. */
  label: ReactNode;
  /** Optional badge / counter rendered on the right (e.g. unread count). */
  rightSlot?: ReactNode;
  /** Active route — adds the `.row.active` rail and sets `aria-current="page"`. */
  active?: boolean;
  /** Density + color variant. `default` for sidebar sections, `footer` for sidebar footer rows. */
  variant?: NavRowVariant;
  /** Row density. `comfortable` is the default (today's padding);
   *  `compact` shrinks the row by ~30% so the sidebar can show more
   *  navigation without scrolling. Persisted as a user preference in a
   *  follow-up PR — for now it's a prop on the component. */
  density?: NavRowDensity;
  /** Used to announce a per-row status count (e.g. "12 unread"). */
  badgeLabel?: string;
  children?: ReactNode;
}

/**
 * One row in a navigation list (sidebar, footer nav, settings tabs).
 *
 * Wraps `<button>` so it gets keyboard activation, focus ring, and
 * `aria-current="page"` semantics for free. Use everywhere a sidebar /
 * footer "go to X" link is hand-rolled today.
 *
 * - `variant="default"` — sidebar section rows; has the active rail
 *   (the 3 px accent stripe on the left, see `.sidebar-section .row.active::before`).
 * - `variant="footer"` — denser footer rows (account / sign out), no rail.
 * - `density="compact"` — shrinks the row to a tighter padding so the
 *   sidebar can fit more navigation without scrolling.
 */
export const NavRow = forwardRef<HTMLButtonElement, NavRowProps>(function NavRow(
  {
    leftIcon,
    label,
    rightSlot,
    active = false,
    variant = 'default',
    density = 'comfortable',
    badgeLabel,
    className,
    children,
    type = 'button',
    ...rest
  },
  ref,
) {
  const classes = [
    'row',
    variant === 'footer' ? 'row--footer' : 'row--default',
    density === 'compact' ? 'row--compact' : '',
    active ? 'active' : '',
    'focus-ring',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      aria-current={active ? 'page' : undefined}
      data-density={density}
      {...rest}
    >
      {leftIcon}
      <span className="row__label">{label}</span>
      {rightSlot !== undefined && (
        <span className="row__right" aria-label={badgeLabel}>
          {rightSlot}
        </span>
      )}
      {children}
    </button>
  );
});