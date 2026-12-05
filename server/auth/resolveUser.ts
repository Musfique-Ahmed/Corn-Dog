import type { Request } from 'express';
import { verifySession, SESSION_COOKIE_NAME } from '../auth/cookie';
import { ensureDefaultUser, getUserById } from '../users/repository';
import type { User } from '../../shared/types';

/**
 * Phase 6 — request → user resolver.
 *
 * Replaces the memoized `getCachedUser()` from currentUser.ts. The cache
 * pinned the first user for the process lifetime — incompatible with
 * persona switching.
 *
 * Resolution order:
 *   1. `tc_uid` cookie → verifySession → users.id lookup.
 *   2. Fallback to ensureDefaultUser() so single-user dev mode keeps
 *      working with no cookie.
 *
 * Returns `null` only if the cookie references a user that no longer
 * exists; in that case the route should treat the request as anonymous
 * and the cookie middleware should clear the stale cookie.
 */
export async function resolveUser(req: Request): Promise<User | null> {
  const raw = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE_NAME];
  if (!raw) return null;
  const userId = verifySession(raw);
  if (!userId) return null;
  try {
    const user = await getUserById(userId);
    return user ?? null;
  } catch {
    return null;
  }
}

/**
 * Returns the default user with no cookie ceremony — used by routes that
 * already know they want single-user fallback (the existing
 * `currentUserMiddleware`).
 */
export async function resolveDefaultUser(): Promise<User> {
  return ensureDefaultUser();
}
