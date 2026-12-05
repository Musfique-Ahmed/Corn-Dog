import { ReactNode } from 'react';

export type BannerTone = 'info' | 'warning' | 'danger' | 'success';

export interface BannerProps {
  tone?: BannerTone;
  icon?: ReactNode;
  children: ReactNode;
  /** Optional dismiss / action button on the right. */
  action?: ReactNode;
  className?: string;
}

/**
 * Inline banner — replaces one-off status boxes for the audiobook
 * "switch to that chat" prompt and similar context-notifications.
 */
export function Banner({ tone = 'info', icon, children, action, className }: BannerProps) {
  const classes = ['banner', `banner--${tone}`, className ?? ''].filter(Boolean).join(' ');
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={classes}>
      {icon}
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
      {action}
    </div>
  );
}