import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { log } from '../logger';

/**
 * F3-T6 — a request can be traced.
 *
 * The server wrote no access log at all. When a user reported that
 * something had failed, there was nothing to match the report against:
 * the only record was the error the browser happened to display, which
 * carried no timestamp, no address, and no way to find the request in
 * the server's own output.
 *
 * This module gives every request an identifier and writes one access
 * log line for it.
 *
 *   - The identifier is read from the request when the client supplies
 *     one, and generated when it does not. A client that reports a
 *     failure with its own identifier can be matched to the server's
 *     record; a client that supplies none still gets one.
 *   - The identifier is returned in a response header, so a caller can
 *     quote it in a report.
 *   - The access log carries the identifier, the method, the path, the
 *     status, the duration, and the resolved caller.
 *
 * **Why the supplied identifier is sanitized.** The identifier ends up
 * in the log, inside a JSON object. A client that supplies a value
 * carrying JSON punctuation could therefore close the field and write a
 * record of its own. The accepted shape is therefore conservative: a
 * bounded length and a conservative character set. An identifier that
 * does not fit is replaced rather than repaired, because a repaired
 * identifier is one the client will not recognise.
 *
 * The character set excludes the newline, which is the one character
 * that can split a line outright. Node's HTTP parser rejects a request
 * whose header value contains a carriage return or a line feed before
 * any application code runs, so a newline cannot reach this module
 * over HTTP; the rule is defence in depth for a future transport, and
 * the reachable threat — JSON punctuation — is what the character set
 * actually excludes.
 */

/**
 * The header the identifier travels in.
 */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * The longest accepted client-supplied identifier.
 *
 * Long enough for the identifiers the common tracing tools use — a
 * W3C `traceparent` is 55 characters, a UUID is 36 — and short enough
 * that the log cannot be used to write a novel.
 */
export const MAX_REQUEST_ID_LENGTH = 128;

/**
 * The characters a client-supplied identifier may contain.
 *
 * Letters, digits, and the punctuation the tracing tools use. A space
 * is allowed because a human-readable identifier is legitimate, but the
 * JSON punctuation is not — those are the characters that could close
 * the log record and write one of the client's own.
 *
 * The length is *not* bounded here. `MAX_REQUEST_ID_LENGTH` is the one
 * place the length is decided, so that there is a single rule to read
 * and a single rule to test; a second bound inside the pattern would
 * silently enforce the same limit twice.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:@/+ -]+$/;

/**
 * Whether a client-supplied identifier is acceptable.
 *
 * Exported so a test can assert against the same rule the middleware
 * applies rather than a copy of it.
 */
export function isAcceptableRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH &&
    SAFE_REQUEST_ID.test(value)
  );
}

/**
 * The request's identifier, once the middleware has run.
 */
export interface RequestContext {
  /** The identifier for this request. */
  requestId: string;
}

/**
 * Reads the request's identifier, generating one when the client did
 * not supply an acceptable one.
 *
 * @param req the request.
 * @returns the identifier.
 */
export function requestIdFor(req: Request): string {
  const supplied = req.headers[REQUEST_ID_HEADER];
  // A repeated header arrives as an array; the first entry is the one
  // the client meant.
  const candidate = Array.isArray(supplied) ? supplied[0] : supplied;
  if (isAcceptableRequestId(candidate)) return candidate;
  return randomUUID();
}

/**
 * The caller the request resolved to, if any.
 */
function callerId(req: Request): string | null {
  const user = (req as Request & { user?: { id?: unknown } }).user;
  if (user && typeof user.id === 'string' && user.id.length > 0) return user.id;
  return null;
}

/**
 * The path, with the query string removed.
 *
 * The query string can carry a search term, a filter, or a token; the
 * access log does not need it, and it is not the place to put
 * user-supplied content.
 *
 * The path is read *when the middleware runs*, not when the response
 * finishes. Express rewrites `req.url` and `req.baseUrl` as it
 * dispatches into a mounted router and restores them afterwards, so a
 * path read at the `finish` event is the path the router happened to
 * leave behind — for a request to `/api/health/live` that is `/live`,
 * a path the operator cannot act on because no such route exists.
 *
 * At the moment this middleware runs, the request has not yet entered a
 * router, so `req.path` is the full path and the query string has not
 * been split off it.
 */
function loggedPath(req: Request): string {
  return req.path || '/';
}

/**
 * The middleware.
 *
 * It is mounted before every router, so every request — including the
 * ones the routers refuse — carries an identifier.
 *
 * The access line is written when the response finishes rather than
 * when the request arrives, because the status and the duration are
 * only known then, and the caller is resolved by the middleware that
 * runs after this one.
 */
export function requestContext(): RequestHandler {
  return (req: Request, res: Response, next: (err?: unknown) => void) => {
    const requestId = requestIdFor(req);

    (req as Request & { requestId?: string }).requestId = requestId;
    // The header is set before the response starts, so a handler that
    // answers immediately still carries it.
    res.setHeader(REQUEST_ID_HEADER, requestId);

    const startedAt = process.hrtime.bigint();
    // The path is captured now, while the request is still the one the
    // client sent. See `loggedPath` for why it cannot be read later.
    const path = loggedPath(req);

    // The line is written exactly once. `finish` fires when the
    // response completes; `close` fires when the connection goes away.
    // A request that is answered normally fires `finish` and then
    // `close`, so the guard is what keeps one request from producing
    // two lines.
    //
    // `close` without `finish` is a request that was abandoned — the
    // client disconnected, or the process is shutting the connection
    // down. Those are exactly the requests an operator cannot see
    // otherwise, because the response never completed and so the
    // request never appeared anywhere else either.
    let written = false;
    const record = (completed: boolean) => {
      if (written) return;
      written = true;
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      log.info('request', {
        request_id: requestId,
        method: req.method,
        path,
        status: res.statusCode,
        duration_ms: Math.round(durationMs * 100) / 100,
        user_id: callerId(req),
        ip: req.ip ?? null,
        completed,
      });
    };

    res.on('finish', () => record(true));
    res.on('close', () => record(false));

    next();
  };
}
