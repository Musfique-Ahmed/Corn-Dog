import { ReactNode } from 'react';

export interface PageHeaderProps {
  eyebrow?: ReactNode;
  title: ReactNode;
  /** Optional right-aligned action area (Buttons). */
  actions?: ReactNode;
  /**
   * Optional secondary row rendered under the title (e.g. cohort picker).
   * Reserved for content that should live close to the heading but is
   * not a primary action.
   */
  right?: ReactNode;
  /** Optional breadcrumb / back row rendered above the title. */
  breadcrumbs?: ReactNode;
  className?: string;
}

export function PageHeader({ eyebrow, title, actions, right, breadcrumbs, className }: PageHeaderProps) {
  return (
    <header className={['page-header', className ?? ''].filter(Boolean).join(' ')}>
      <div className="page-header__main">
        {breadcrumbs}
        {eyebrow !== undefined && <p className="page-header__eyebrow">{eyebrow}</p>}
        <h1 className="page-header__title">{title}</h1>
        {right !== undefined && <div className="page-header__right">{right}</div>}
      </div>
      {actions !== undefined && <div className="page-header__actions">{actions}</div>}
    </header>
  );
}

export type PageBodyWidth = 'narrow' | 'normal' | 'wide' | 'full';

export interface PageBodyProps {
  width?: PageBodyWidth;
  children: ReactNode;
  className?: string;
}

export function PageBody({ width = 'normal', children, className }: PageBodyProps) {
  const cls = [
    'page-body',
    width === 'narrow' ? 'page-body--narrow' : '',
    width === 'wide' ? 'page-body--wide' : '',
    width === 'full' ? 'page-body--full' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  return <div className={cls}>{children}</div>;
}