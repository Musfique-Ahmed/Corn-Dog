import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { config } from '../config';
import { isAllowedOrigin } from './origins';

/**
 * F2-T5 — cross-site request rejection.
 *
 * A request that arrives with a foreign origin must not be able to
 * change the user's account. The browser will happily attach the
 * session cookie to a cross-site form post; the server is the only
 * place that can notice and refuse.
 *
 * **Why the origin and referrer, and not a token.** The notification
 * stream is opened by the browser's event-source API, which cannot
 * carry a custom header, so a header-based token would break it. The
 * check therefore reads the two headers the browser always sends.
 *
 * **Only state-changing methods.** A safe request changes nothing, so
 * refusing it buys no protection and would break the event stream and
 * every report download.
 *
 * **The rules**, in order:
 *
 *   1. A safe method passes untouched.
 *   2. An `Origin` header that is on the allowlist passes.
 *   3. An `Origin` header that matches the request's own host passes —
 *      the request came from this very site.
 *   4. No `Origin` header: the `Referer` is consulted. A referrer on
 *      the same host passes.
 *   5. Neither header: the request is refused — but only outside
 *      development, where a script calling the API directly is a
 *      legitimate client. A browser always sends at least one of the
 *      two on a state-changing request, so in production this branch
 *      means the request did not come from a browser.
 *   6. Anything else is refused.
 *
 * The refusal is a 403 with a body that names the reason.
 */

/** The methods that change state. */
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The origin the request appears to come from, reconstructed from the
 * headers the browser sends.
 *
 * The `Host` header is what the browser addressed, so the request's
 * own origin is the scheme it used plus that host. The scheme itself
 * is not in the request — the proxy terminated TLS — so both schemes
 * are accepted for the same host, and the host alone is what is
 * compared.
 */
function requestHost(req: Request): string | null {
  const host = req.headers.host;
  if (!host || typeof host !== 'string') return null;
  return host.trim().toLowerCase();
}

/**
 * The host part of an origin — the authority, without the scheme.
 *
 * `https://app.example.com:8443` → `app.example.com:8443`.
 */
function originHost(origin: string): string | null {
  try {
    const url = new URL(origin);
    return url.host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Whether the request comes from this very site.
 *
 * The origin's host is compared with the host the request was
 * addressed to. The scheme is not compared: the browser's `Origin`
 * header carries the scheme it used, and a proxy may terminate TLS
 * and forward plain HTTP, so the scheme on the wire is not
 * necessarily the one the client used.
 */
function isSameSite(req: Request, origin: string): boolean {
  const own = requestHost(req);
  if (!own) return false;
  const theirs = originHost(origin);
  if (!theirs) return false;
  return theirs === own;
}

/**
 * The origin check, as a middleware.
 */
export function requireSameOrigin(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
    return next();
  }

  const origin = req.headers.origin;

  if (origin && typeof origin === 'string') {
    if (isAllowedOrigin(origin) || isSameSite(req, origin)) {
      return next();
    }
    return refuse(res, 'cross-origin request refused');
  }

  // No origin header. The referrer is the browser's fallback.
  const referer = req.headers.referer;
  if (referer && typeof referer === 'string') {
    if (isSameSite(req, referer)) {
      return next();
    }
    // A referrer on the allowlist is also acceptable — a client that
    // strips the origin header but keeps the referrer.
    if (isAllowedOrigin(referer)) {
      return next();
    }
    return refuse(res, 'cross-origin request refused');
  }

  // Neither header. Outside development this is not a browser request,
  // and a browser always sends at least one of the two on a
  // state-changing request.
  const env = (config as { env?: string }).env ?? 'development';
  if (env === 'development' || env === 'test') {
    return next();
  }
  return refuse(res, 'cross-origin request refused');
}

/**
 * The refusal.
 */
function refuse(res: Response, message: string): void {
  if (!res.headersSent) {
    res.status(403).json({ ok: false, error: message });
  }
}

/**
 * The middleware, ready to mount.
 *
 * Exported as a handler so it can be mounted once, in front of every
 * router, rather than per route.
 */
export const sameOriginGuard: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  requireSameOrigin(req, res, next);
};
