/**
 * Phase 6 — hand-rolled RFC 4180 CSV writer.
 *
 * Per PUKU.md: no `papaparse` dep. The quoting rule is contract-pinned by
 * `tests/reports.csv.test.ts`.
 *
 * Rules implemented (RFC 4180 §2):
 *  - Fields containing commas, quotes, or newlines are wrapped in `"`.
 *  - Inner `"` is doubled (`"` -> `""`).
 *  - Records are separated by CRLF (Excel-friendly).
 *  - Empty fields render as the empty string (no quoting).
 *
 * F2-T9 — a value that begins with a character a spreadsheet reads as a
 * formula is written as text.
 */

/**
 * The characters a spreadsheet reads as the start of a formula.
 *
 * `=` is the obvious one. `+` and `-` are formulas too — a cell
 * reading `+1+1` is evaluated as the number 2, and `-1+1` is
 * evaluated as 0. `@` is the start of a formula in several
 * spreadsheet applications.
 *
 * A leading tab or carriage return is also treated as the start of a
 * formula, because it is a common way of slipping past a check that
 * only looks at the first character.
 */
const FORMULA_LEADERS = /^[=+\-@\t\r]/;

/**
 * The prefix that makes a formula-leading value read as text.
 *
 * A single quote is the spreadsheet's own convention for "the rest of
 * this cell is text, not a formula". Excel, LibreOffice and Google
 * Sheets all honour it, and it is what the CSV injection literature
 * settles on.
 *
 * The value is not lost: the cell displays the value without the
 * quote, and the quote is not part of the value.
 */
const TEXT_PREFIX = "'";

/**
 * Whether a value would be read as a formula.
 *
 * Exported through `_internal` for the tests, and used by the writer
 * itself.
 */
export function isFormulaLeading(value: string): boolean {
  return FORMULA_LEADERS.test(value);
}

/**
 * Prefixes a formula-leading value so a spreadsheet reads it as text.
 *
 * A value that does not lead with a formula character is returned
 * unchanged — the neutralisation must not alter the ordinary case.
 */
export function neutralizeFormula(value: string): string {
  if (!isFormulaLeading(value)) return value;
  return TEXT_PREFIX + value;
}

function quoteField(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s: string;
  if (typeof value === 'string') s = value;
  else if (typeof value === 'number' || typeof value === 'boolean') s = String(value);
  // A `timestamptz` column comes back from `pg` as a `Date`, and a
  // `Date` is not a string. Left to the `JSON.stringify` branch below
  // it would be written as `"2025-12-08T12:00:00.000Z"` — a cell with
  // the quote characters *inside* it, which a spreadsheet reads as one
  // literal value including the quotes. Normalising to the ISO form
  // first keeps the cell the same as the string form of the same
  // timestamp.
  else if (value instanceof Date) s = isoTimestamp(value);
  else s = JSON.stringify(value);
  // F2-T8 — the neutralisation comes *before* the quoting, so a value
  // that needs quoting is quoted after it has been prefixed. The order
  // matters: quoting first and prefixing later would put the prefix
  // outside the quotes, where the spreadsheet reads it as text but the
  // value has already been terminated.
  s = neutralizeFormula(s);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Serializes an array of row objects to CSV. `columns` is the explicit
 * header order — never derived from `Object.keys(row)` so a future
 * schema change can't silently reorder columns.
 */
export function toCsv(
  rows: Array<Record<string, unknown>>,
  columns: string[]
): string {
  const header = columns.map(quoteField).join(',');
  const body = rows.map((r) => columns.map((c) => quoteField(r[c])).join(','));
  return [header, ...body].join('\r\n') + '\r\n';
}

import type { AtRiskAlert, CohortMember } from '../../shared/types';
import { isoTimestamp } from '../utils/timestamps';

/**
 * At-risk CSV columns mirror the dashboard table exactly. The teacher
 * expects them in the same order they're rendered in the UI.
 */
export function atRiskCsv(alerts: AtRiskAlert[]): string {
  const columns = [
    'student_id',
    'cohort_id',
    'reason',
    'metric_value',
    'threshold',
    'computed_at',
    'resolved_at',
  ];
  return toCsv(
    alerts.map((a) => ({
      student_id: a.student_id,
      cohort_id: a.cohort_id,
      reason: a.reason,
      metric_value: a.metric_value,
      threshold: a.threshold,
      computed_at: a.computed_at,
      resolved_at: a.resolved_at,
    })),
    columns
  );
}

/**
 * Roster CSV — one row per cohort member, regardless of role. Joining the
 * user's name/email happens in the route via the users repository; this
 * helper just takes the pre-joined rows.
 */
export interface RosterRow {
  user_id: string;
  email: string;
  name: string;
  role: string;
  joined_at: string;
}

export function rosterCsv(members: RosterRow[]): string {
  return toCsv(
    members.map((m) => ({
      user_id: m.user_id,
      email: m.email,
      name: m.name,
      role: m.role,
      joined_at: m.joined_at,
    })),
    ['user_id', 'email', 'name', 'role', 'joined_at']
  );
}

/** Exported for testing the quoting rule directly. */
export const _internal = { quoteField, neutralizeFormula, isFormulaLeading };
