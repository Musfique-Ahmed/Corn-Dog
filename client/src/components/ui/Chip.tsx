import React, { type ReactNode } from 'react';

export type ChipVariant =
  | 'inactive'
  | 'active'
  | 'accent'
  | 'danger'
  | 'accent-ai'
  | 'accent-ai-subtle'
  | 'evidence-direct'
  | 'evidence-paraphrase'
  | 'evidence-synthesis'
  | 'evidence-secondary'
  /**
   * A source locator — *where* in a resource the cited material came
   * from ("Page 412", "4:31"). Deliberately distinct from the
   * evidence chips: the evidence chips answer "what kind of material
   * is this?", the locator answers "where is it?".
   */
  | 'locator';
export type ChipSize = 'sm' | 'md';

export interface ChipProps {
  variant?: ChipVariant;
  size?: ChipSize;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  /** When set, renders as a `<button>` with click semantics. */
  onClick?: () => void;
  /** When set, renders an `×` dismiss button (still a button overall). */
  onDismiss?: () => void;
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
}

/**
 * Compact token-driven chip. Used in cohort pickers, filter strips,
 * resource metadata strips, anywhere a small pill-shaped badge needs
 * a click or dismiss affordance.
 *
 * Renders as:
 *  - `<button>` if onClick is set
 *  - `<button>` with trailing × if onDismiss is set
 *  - `<span>` otherwise
 *
 * Evidence variants (V.D) carry a leading 6px dot and a text label,
 * so color is never the only signal (a11y).
 */
export function Chip({
  variant = 'inactive',
  size = 'md',
  leadingIcon,
  trailingIcon,
  onClick,
  onDismiss,
  children,
  className,
  ariaLabel,
}: ChipProps) {
  const isEvidence = variant.startsWith('evidence-');
  const classes = [
    'chip',
    `chip--${variant}`,
    `chip--${size}`,
    isEvidence ? 'chip--evidence' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      {leadingIcon && <span className="chip__icon">{leadingIcon}</span>}
      <span className="chip__label">{children}</span>
      {trailingIcon && !onDismiss && <span className="chip__icon">{trailingIcon}</span>}
      {onDismiss && (
        <button
          type="button"
          className="chip__dismiss"
          aria-label="Remove"
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
        >
          ×
        </button>
      )}
    </>
  );

  if (onClick || onDismiss) {
    return (
      <button
        type="button"
        className={classes}
        onClick={onClick}
        aria-label={ariaLabel}
        aria-pressed={variant === 'active' ? true : undefined}
      >
        {content}
      </button>
    );
  }

  return <span className={classes}>{content}</span>;
}