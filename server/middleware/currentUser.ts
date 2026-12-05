import { Request, Response, NextFunction } from 'express';
import { resolveUser, resolveDefaultUser } from '../auth/resolveUser';
import { config } from '../config';
import { HttpError } from '../utils/httpError';
import type { User } from '../../shared/types';

/**
 * Phase 6 (request → user middleware) + Phase 9 (dev-default gating).
 *
 * Resolution order:
 *   1. `tc_uid` cookie → resolveUser(req)
 *   2. Fallback to resolveDefaultUser() ONLY when `TRUSTCAL_ENABLE_DEV_AUTH`
 *      is true (single-user dev mode keeps working with no cookie).
 *
 * If the cookie references a user that no longer exists and dev-auth is
 * on, we still fall back to the default user so the dev server doesn't
 * 500 — the /api/auth/whoami handler clears the stale cookie. In
 * production-style runs the request becomes anonymous and the auth
 * routes return 401 cleanly.
 */
export async function currentUserMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const resolved = await resolveUser(req);
    const user =
      resolved ??
      ((config as { enableDevAuth?: boolean }).enableDevAuth
        ? await resolveDefaultUser()
        : null);
    if (user) {
      (req as Request & { user?: User }).user = user;
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * The caller's user id.
 *
 * F3-T11 — raises the **unauthorized** error its sibling raises.
 *
 * This used to throw a bare `Error`, which the error handler maps to
 * a 500 — a server fault. But the caller has no session: that is a
 * client fault, and it is the same client fault `requireUser` below
 * reports. The difference was invisible in the response body (both
 * answers are a generic failure after F3-T4) and very visible in the
 * status code, in the logs, and in every metric that counts 5xx:
 * fifty-two call sites across eight route files answered *server
 * fault* to a caller who simply had not signed in.
 *
 * That is not merely untidy. A 500 on a request that carries no
 * session is a signal that something is broken with the server, and
 * it is what a monitoring system's error budget is measured against.
 * The two forms of the guard have to refuse the same way.
 */
export function requireUserId(req: Request): string {
  const u = (req as Request & { user?: User }).user;
  if (!u) throw HttpError.unauthorized('authentication required');
  return u.id;
}

/** Returns the user injected by currentUserMiddleware. Throws 401 if missing. */
export function requireUser(req: Request): User {
  const u = (req as Request & { user?: User }).user;
  if (!u) throw HttpError.unauthorized('authentication required');
  return u;
}
