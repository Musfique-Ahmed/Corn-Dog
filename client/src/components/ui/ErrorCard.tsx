import { ReactNode } from 'react';

export interface ErrorCardProps {
  title: ReactNode;
  body?: ReactNode;
  /** Optional retry button — renders an inline Button. */
  retry?: ReactNode;
  className?: string;
}

/**
 * Standard error surface. Use for fetch failures, retry-able errors,
 * and the practice AI-feedback failure path.
 */
export function ErrorCard({ title, body, retry, className }: ErrorCardProps) {
  return (
    <div role="alert" className={['error-card', className ?? ''].filter(Boolean).join(' ')}>
      <h3 className="error-card__title">{title}</h3>
      {body && <div style={{ fontSize: 14 }}>{body}</div>}
      {retry}
    </div>
  );
}