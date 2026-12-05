import { ReactNode } from 'react';

export type EmptyStateVariant = 'default' | 'prompts' | 'dot-grid';

export interface EmptyStatePrompt {
  icon?: ReactNode;
  title: string;
  body: string;
  onClick?: () => void;
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title?: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
  /** Free-form content; rendered after the body and before the action. */
  children?: ReactNode;
  /** Shrink padding for use inside dense list rows / panels. */
  compact?: boolean;
  /**
   * Visual variant:
   *  - `default`  — spacious, for full-page empty states (existing behavior)
   *  - `prompts`  — 3-card grid of clickable prompt cards. Requires `prompts` prop.
   *  - `dot-grid` — wraps the existing centered content in a Linear-style dot-grid backdrop.
   */
  variant?: EmptyStateVariant;
  /** Up to 3 prompt cards; used when `variant="prompts"`. */
  prompts?: EmptyStatePrompt[];
  className?: string;
}

/**
 * Canonical empty-state primitive. Replaces 13 hand-rolled
 * `.empty-state` divs across the app.
 *
 * Variants:
 *  - default: spacious, for full-page empty states
 *  - compact: tightened padding for in-panel use
 *  - prompts: 3-card clickable prompt grid (V.C — Journal direction)
 *  - dot-grid: backdrop of cream-on-cream dots behind centered content (V.C)
 *
 * Renders `role="status"` so screen readers announce the empty condition.
 */
export function EmptyState({
  icon,
  title,
  body,
  action,
  children,
  compact = false,
  variant = 'default',
  prompts,
  className,
}: EmptyStateProps) {
  if (variant === 'prompts' && prompts && prompts.length > 0) {
    return (
      <div
        role="status"
        className={[
          'empty-state',
          'empty-state--prompts',
          compact ? 'empty-state--compact' : '',
          className ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {icon && <div className="empty-state__icon">{icon}</div>}
        {title && <h3 className="empty-state__title">{title}</h3>}
        {body && <p className="empty-state__body">{body}</p>}
        <div className="empty-state__prompts-grid" role="list">
          {prompts.slice(0, 3).map((p, i) => (
            <button
              key={i}
              type="button"
              className="empty-state__prompt-card"
              onClick={p.onClick}
              role="listitem"
            >
              {p.icon && <span className="empty-state__prompt-icon">{p.icon}</span>}
              <span className="empty-state__prompt-title">{p.title}</span>
              <span className="empty-state__prompt-body">{p.body}</span>
            </button>
          ))}
        </div>
        {action && <div className="empty-state__action">{action}</div>}
        {children}
      </div>
    );
  }

  return (
    <div
      role="status"
      className={[
        'empty-state',
        variant === 'dot-grid' ? 'empty-state--dot-grid' : '',
        compact ? 'empty-state--compact' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {variant === 'dot-grid' && (
        <div className="empty-state__dot-grid" aria-hidden="true" />
      )}
      {icon && <div className="empty-state__icon">{icon}</div>}
      {title && <h3 className="empty-state__title">{title}</h3>}
      {body && <p className="empty-state__body">{body}</p>}
      {children}
      {action && <div className="empty-state__action">{action}</div>}
    </div>
  );
}
