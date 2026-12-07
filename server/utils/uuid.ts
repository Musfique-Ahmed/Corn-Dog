/**
 * UUID validation for route path parameters.
 *
 * **Why this exists.** Every table in this schema uses a `uuid` primary
 * key, and Postgres refuses to compare a `uuid` column with anything that
 * is not a well-formed UUID:
 *
 * ```
 * ERROR: invalid input syntax for type uuid: "undefined"
 * ```
 *
 * That error is a *query* error, not a lookup miss, so it reached the
 * global error handler as an unhandled exception and the endpoint
 * answered **500**. A client that asked for a resource that does not
 * exist — or sent `undefined` because it had no id yet — got
 * "Something went wrong on our side" instead of a 404.
 *
 * The route layer is the right place to reject the value, because that is
 * where the parameter's contract is known. A parameter that is not a
 * UUID cannot name a row in this database, so it is a 404 ("no such
 * row"), never a 500.
 */

import { HttpError } from './httpError';

/**
 * The canonical 8-4-4-4-12 hex form Postgres accepts for a `uuid`.
 *
 * Anchored and length-checked, so `1-1-1-1-1`, a 32-character hex
 * string without dashes, and any string with trailing characters are all
 * rejected. Postgres itself is lenient about the dashless form, but the
 * ids this application generates always carry dashes, so accepting only
 * the canonical form keeps the check strict and predictable.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when the value is a well-formed UUID. */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * The value as a UUID, or `null` when it is not one.
 *
 * Use this when the caller wants to handle a bad id without an
 * exception — for example to skip a lookup instead of failing the whole
 * batch.
 */
export function asUuid(value: unknown): string | null {
  return isUuid(value) ? value : null;
}

/**
 * The path parameter as a UUID, or a 404.
 *
 * A parameter that is not a UUID cannot name a row in this schema, so
 * the honest answer is "not found" rather than a 500.
 */
export function requireUuidParam(value: unknown, what = 'resource'): string {
  if (isUuid(value)) return value;
  throw HttpError.notFound(`${what} not found`);
}
