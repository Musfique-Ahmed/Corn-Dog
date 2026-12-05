import { forwardRef, ButtonHTMLAttributes } from 'react';

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Required for icon-only toggles. Should describe what the switch turns. */
  'aria-label': string;
}

/**
 * Real `<button role="switch">`. Fixes BUG-2 once and for all by replacing
 * every div-as-toggle and the clipped `.toggle` class.
 *
 * 44×24px on desktop, ≥ 36px hit target. Thumb animates between on/off.
 */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { checked, onChange, disabled, className, ...rest },
  ref,
) {
  const classes = ['switch', 'focus-ring', className ?? ''].filter(Boolean).join(' ');
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      className={classes}
      onClick={() => onChange(!checked)}
      {...rest}
    >
      <span className="switch__thumb" aria-hidden="true" />
    </button>
  );
});