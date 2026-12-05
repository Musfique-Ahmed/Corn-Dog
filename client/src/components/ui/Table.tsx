import { ReactNode } from 'react';

export interface TableColumn<T> {
  /** Key into the row data. */
  key: keyof T & string;
  /** Header label. */
  header: ReactNode;
  /** Cell renderer (defaults to row[key]). */
  render?: (row: T) => ReactNode;
  /** Optional className for the td/th. */
  className?: string;
  /** Optional responsive label — used by mobile stacked-card view. */
  responsiveLabel?: string;
}

export interface TableProps<T> {
  columns: TableColumn<T>[];
  rows: T[];
  /** Stable key per row (e.g. `row.id`). */
  rowKey: (row: T) => string;
  /** Empty state — rendered when rows is empty. */
  empty?: ReactNode;
  /** Sticky header on desktop. */
  stickyHeader?: boolean;
  /** Collapse to stacked cards at ≤ 759px (uses `responsiveLabel` per column). */
  responsive?: boolean;
  /** Optional aria-label. */
  'aria-label'?: string;
  className?: string;
}

/**
 * Real `<table>` for a11y. Wraps the table in an `overflow-x: auto` container
 * so wide tables never escape their parent. With `responsive`, mobile viewports
 * collapse to stacked cards driven by `responsiveLabel` per column.
 */
export function Table<T>({
  columns,
  rows,
  rowKey,
  empty,
  stickyHeader = false,
  responsive = false,
  'aria-label': ariaLabel,
  className,
}: TableProps<T>) {
  const tableClasses = [
    'table',
    stickyHeader ? 'table--sticky' : '',
    responsive ? 'table--responsive' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (rows.length === 0 && empty !== undefined) {
    return <div className={className}>{empty}</div>;
  }

  return (
    <div className={['table-wrap', className ?? ''].filter(Boolean).join(' ')}>
      <table className={tableClasses} aria-label={ariaLabel}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.className} scope="col">
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={c.className}
                  data-label={c.responsiveLabel ?? (typeof c.header === 'string' ? c.header : c.key)}
                >
                  {c.render ? c.render(row) : (row[c.key] as ReactNode)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}