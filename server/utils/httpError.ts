/**
 * Phase 6 — typed HTTP errors.
 *
 * Routes throw `HttpError` from `require*` helpers and the global error
 * middleware in server/index.ts switches on `instanceof HttpError` to map
 * the status code + message straight into a 4xx response. Anything else
 * is treated as a 500.
 *
 * The shape mirrors the existing `fail()` helper payload: `{ok:false, error}`.
 */
export class HttpError extends Error {
  status: number;
  extra?: Record<string, unknown>;

  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }

  static notFound(message = 'Not found', extra?: Record<string, unknown>): HttpError {
    return new HttpError(404, message, extra);
  }
  static forbidden(message = 'Forbidden', extra?: Record<string, unknown>): HttpError {
    return new HttpError(403, message, extra);
  }
  static badRequest(message = 'Bad request', extra?: Record<string, unknown>): HttpError {
    return new HttpError(400, message, extra);
  }
  static unauthorized(message = 'Unauthorized', extra?: Record<string, unknown>): HttpError {
    return new HttpError(401, message, extra);
  }
  static conflict(message = 'Conflict', extra?: Record<string, unknown>): HttpError {
    return new HttpError(409, message, extra);
  }
}
