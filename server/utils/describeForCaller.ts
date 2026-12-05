import { HttpError } from './httpError';
import { log } from '../logger';

/**
 * F3-T4 — a fault does not describe itself to the caller.
 *
 * The global error handler answered a 500 with `err.message`. That
 * message is whatever the fault happened to say, and a fault's message
 * frequently carries the server's internals: a SQL statement and its
 * parameters, an absolute path on the host, an upstream service's error
 * body. The browser received all of it.
 *
 * The same message was also written into the `error` column of the
 * `resources` table and streamed to the client as a chat failure
 * event — so the internals reached the browser twice and stayed in the
 * database afterwards.
 *
 * The rule this module applies:
 *
 *   - A *deliberate* client error — an `HttpError` raised by the
 *     application on purpose — keeps its own status and its own
 *     message. The application chose that text for the caller.
 *   - Every other fault is a server fault. The caller gets a generic
 *     message and a server-fault status; the internal detail goes to
 *     the log, where it belongs.
 */

/**
 * The generic message a caller receives for an unexpected fault.
 */
export const GENERIC_SERVER_ERROR =
  'Something went wrong on our side. The failure has been recorded.';

/**
 * The status an unexpected fault is reported as.
 *
 * 500 for a fault in the application. A fault that is really an
 * upstream's fault is still the application's fault as far as the
 * caller is concerned — the caller cannot act on it, and reporting it
 * as a 502 would tell the caller to retry something that will fail
 * the same way.
 */
export const GENERIC_SERVER_ERROR_STATUS = 500;

/**
 * What the caller is told about a fault.
 */
export interface CallerDescription {
  /** The status to answer with. */
  status: number;
  /** The message to answer with. */
  message: string;
  /** Whether the fault was deliberate — that is, a client error. */
  deliberate: boolean;
}

/**
 * The shape of the upstream error bodies that must not leak.
 *
 * The module cannot enumerate every way a fault can describe the
 * server's internals, so it takes the belt-and-braces approach: the
 * caller's message is a fixed generic string, and the *original* detail
 * is only ever written to the log. These patterns are used for the
 * places where a fault's own message is unavoidable — the streamed
 * event and the persisted record — where the message has to say
 * something useful, so the internals are stripped from it rather than
 * replaced wholesale.
 */
const INTERNAL_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  // An absolute path on the host.
  { pattern: /(^|[\s'"(])\/[A-Za-z0-9._-]+\/[A-Za-z0-9._\-/]*/g, label: 'a path' },
  // A Windows path.
  { pattern: /[A-Za-z]:\\[^\s'"]{3,}/g, label: 'a path' },
  // A SQL statement.
  { pattern: /\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b[\s\S]{0,400}/gi, label: 'a statement' },
  // A Postgres error — its message carries the statement and the detail.
  { pattern: /\b(pg|postgres|postgresql)\b[\s\S]{0,300}/gi, label: 'a database error' },
  // A stack trace.
  { pattern: /\n\s*at\s+[^\n]+/g, label: 'a stack trace' },
  // A connection string.
  { pattern: /\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s'"]+/gi, label: 'a connection string' },
  // An environment dump.
  { pattern: /\b(process\.env|NODE_ENV|DATABASE_URL|TRUSTCAL_COOKIE_SECRET)\b[^\n]{0,120}/gi, label: 'an environment value' },
  // An upstream service's error body.
  //
  // A JSON object embedded in the message. The body carries whatever
  // the upstream chose to say — a machine identifier, a nested stack,
  // a credential — and none of it is the caller's business. The whole
  // object is removed rather than its fields, because a body can carry
  // any field and the set of field names is not enumerable.
  { pattern: /\{[^{}]*"[^{}]*\}/g, label: 'an error body' },
];

/**
 * Strips the internal detail from a message that must say something.
 *
 * Used where a generic replacement would be unhelpful — the streamed
 * failure event and the persisted ingestion record — and where the
 * caller still needs to know *what* went wrong, just not *how the
 * server broke*.
 *
 * @param message the raw message.
 * @returns a message with the internal detail removed. When nothing
 *   recognisable remains, a generic phrase is returned instead.
 */
export function sanitizeMessage(message: string): string {
  if (!message) return 'The operation failed.';
  let out = message;

  // A stack trace is the most revealing thing in a message and the
  // easiest to strip: everything from the first frame onwards.
  const firstFrame = out.search(/\n\s*at\s+/);
  if (firstFrame >= 0) {
    out = out.slice(0, firstFrame);
  }

  for (const { pattern } of INTERNAL_PATTERNS) {
    out = out.replace(pattern, ' [redacted]');
  }

  // Tidy the result: collapse the runs of whitespace the substitutions
  // leave behind, and trim.
  out = out.replace(/\s+/g, ' ').trim();

  if (!out) return 'The operation failed.';
  if (out.length > 200) {
    out = `${out.slice(0, 197)}...`;
  }
  return out;
}

/**
 * Maps a fault to what the caller is told.
 *
 * A deliberate client error keeps its own status and its own message.
 * Everything else is a server fault: a generic message and a
 * server-fault status.
 *
 * @param err the fault.
 * @returns the status and message for the response.
 */
export function describeForCaller(err: unknown): CallerDescription {
  if (err instanceof HttpError) {
    return {
      status: err.status,
      message: err.message,
      deliberate: true,
    };
  }
  return {
    status: GENERIC_SERVER_ERROR_STATUS,
    message: GENERIC_SERVER_ERROR,
    deliberate: false,
  };
}

/**
 * Records a fault's internal detail in the log.
 *
 * The detail never reaches the caller, so this is the only place it
 * exists — which is what makes the log the right home for it.
 */
export function logFault(err: unknown, context: Record<string, unknown> = {}): void {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  log.error('unhandled error', {
    ...context,
    err: message,
    ...(stack ? { stack } : {}),
  });
}
