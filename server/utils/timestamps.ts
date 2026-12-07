/**
 * Timestamp helpers for values read out of Postgres.
 *
 * **Why this exists.** `pg` parses a `timestamptz` column into a
 * JavaScript `Date`, not a string — even though the shared wire types
 * declare those columns as `string`. A `Date` is not a string: it has no
 * `.slice()`, no `.localeCompare()`, and `String(date)` renders a
 * human-readable form rather than an ISO-8601 one. So code that treats a
 * timestamp column as the string its type says it is throws at runtime,
 * and the endpoint answers 500 for a request that is otherwise perfectly
 * valid.
 *
 * Two helpers are enough for every call site:
 *
 *   - `isoTimestamp` — the value as an ISO-8601 string, so it can be
 *     compared, sliced or sorted like any other timestamp.
 *   - `datePart` — the `YYYY-MM-DD` prefix, for a report that prints a
 *     day and not a time.
 *
 * Both accept a `Date`, a string, or nothing, so a caller does not have
 * to know which one the driver handed back.
 */

/** A value that may stand in for a timestamp column. */
export type TimestampLike = string | Date | null | undefined;

/**
 * The timestamp as an ISO-8601 string.
 *
 * A `Date` is converted with `toISOString()`, a string is returned
 * unchanged, and a missing value becomes an empty string — which sorts
 * before every real timestamp, so a row with no timestamp leads neither
 * a "most recent" list nor a report that expects one.
 */
export function isoTimestamp(value: TimestampLike): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/**
 * The calendar day of the timestamp, as `YYYY-MM-DD`.
 *
 * The day is taken from the ISO form rather than from the local
 * calendar, so a report printed in one timezone and a report printed in
 * another name the same day for the same row.
 */
export function datePart(value: TimestampLike): string {
  const iso = isoTimestamp(value);
  return iso.length >= 10 ? iso.slice(0, 10) : iso;
}
