import crypto from 'node:crypto';
import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireUser } from '../middleware/currentUser';
import { listPersonas } from '../auth/personas';
import {
  createUserWithPassword,
  verifyPasswordForUser,
  getUserByEmail,
  getPreferences,
  DuplicateEmailError,
  isValidEmail,
} from '../users/repository';
import { listCohortsWithRolesForUser } from '../cohorts/repository';
import { buildSetCookie, buildClearCookie } from '../auth/cookie';
import { HttpError } from '../utils/httpError';
import { config } from '../config';
import { log } from '../logger';
import type { Role } from '../../shared/types';

const router = asyncRouter();

function devAuthEnabled(): boolean {
  return (config as { enableDevAuth?: boolean }).enableDevAuth === true;
}

function isRole(value: unknown): value is Role {
  return value === 'student' || value === 'teacher' || value === 'admin';
}

/**
 * Strip the password columns from a `users` row before returning it to
 * the client. The DB returns * so `RETURNING *` carries every column;
 * we never want to leak hashes, salts, or the algo tag.
 */
function stripPasswordColumns<T extends Record<string, unknown>>(user: T): Omit<
  T,
  'password_hash' | 'password_salt' | 'password_algo'
> {
  const { password_hash: _h, password_salt: _s, password_algo: _a, ...rest } = user;
  void _h;
  void _s;
  void _a;
  return rest;
}

/**
 * GET /api/auth/personas — DEV ONLY. Returns every user so the persona
 * picker on /sign-in can render cards. When `TRUSTCAL_ENABLE_DEV_AUTH` is
 * not set, this route returns 404 so production surfaces never expose
 * the full user list.
 */
router.get(
  '/personas',
  wrap(async (req, res) => {
    if (!devAuthEnabled()) {
      throw HttpError.notFound('not available');
    }
    const personas = await listPersonas();
    return ok(res, personas);
  })
);

/**
 * POST /api/auth/sign-in — DEV ONLY. Body {email}. Signs the cookie.
 * Gated on the same env flag as `/personas`.
 */
router.post(
  '/sign-in',
  wrap(async (req, res) => {
    if (!devAuthEnabled()) {
      throw HttpError.notFound('not available');
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email) return fail(res, 'email is required', 400);
    const user = await getUserByEmail(email);
    if (!user) return fail(res, 'no user with that email', 404);
    const role = (user.role ?? 'student') as Role;
    // F4-T11 — one query for the cohorts and their roles. The dev
    // persona route used to fetch the cohorts and then look up each
    // membership separately.
    const cohortRoles = await listCohortsWithRolesForUser(user.id);
    res.setHeader('Set-Cookie', buildSetCookie(user.id));
    return ok(res, {
      user: { ...stripPasswordColumns(user as unknown as Record<string, unknown>), role },
      role,
      cohorts: cohortRoles,
    });
  })
);

/**
 * POST /api/auth/login — body {email, password}. Always available.
 * Returns the AuthSession envelope + sets the tc_uid cookie.
 *
 * Returns 401 with a generic "invalid credentials" message for any failure
 * (unknown email, wrong password, legacy persona). The route never reveals
 * which one — that's an anti-enumeration measure.
 */
router.post(
  '/login',
  wrap(async (req, res) => {
    const email =
      typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) {
      throw HttpError.badRequest('email and password are required');
    }
    if (!isValidEmail(email)) {
      // Same shape as a wrong-password 401 — anti-enumeration.
      throw HttpError.unauthorized('invalid credentials');
    }
    const user = await verifyPasswordForUser(email, password);
    if (!user) {
      // Equal-length delay so timing doesn't leak which branch fired.
      await new Promise((r) => setTimeout(r, 50));
      throw HttpError.unauthorized('invalid credentials');
    }
    const role = (user.role ?? 'student') as Role;
    // F4-T11 — one query for the cohorts and their roles. The query
    // count no longer grows with the number of cohorts the user is in.
    const cohortRoles = await listCohortsWithRolesForUser(user.id);
    res.setHeader('Set-Cookie', buildSetCookie(user.id));
    log.info('login', { user_id: user.id, role });
    return ok(res, {
      user: { ...stripPasswordColumns(user as unknown as Record<string, unknown>), role },
      role,
      cohorts: cohortRoles,
    });
  })
);

/**
 * The role a sign-up code gives. No code is a student.
 *
 * A teacher or an admin proves it with a code the site's owner gave them
 * (`TRUSTCAL_TEACHER_CODE`, `TRUSTCAL_ADMIN_CODE`). Without this a fresh
 * deployment could never have a teacher: only an admin can promote someone,
 * and nothing could create the first admin.
 */
function roleForCode(raw: unknown): Role {
  const code = typeof raw === 'string' ? raw.trim() : '';
  if (!code) return 'student';
  // Hashed first, so the comparison takes the same time whatever was typed.
  const digest = (s: string) => crypto.createHash('sha256').update(s).digest();
  const matches = (expected: string) =>
    expected !== '' && crypto.timingSafeEqual(digest(code), digest(expected));
  if (matches(config.adminCode)) return 'admin';
  if (matches(config.teacherCode)) return 'teacher';
  throw HttpError.badRequest('That code is not right. Check it, or leave it empty to sign up as a student.');
}

/**
 * POST /api/auth/sign-up — body {name, email, password, code?}. Creates a
 * student, or a teacher or admin when `code` is the matching sign-up code.
 * The `role` field in the body is accepted and ignored: a role is never
 * taken on the caller's word.
 */
router.post(
  '/sign-up',
  wrap(async (req, res) => {
    const email =
      typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const requestedRole = req.body?.role;

    if (!name || !email || !password) {
      throw HttpError.badRequest('name, email, and password are required');
    }
    if (requestedRole !== undefined && !isRole(requestedRole)) {
      throw HttpError.badRequest('role must be student|teacher|admin');
    }
    try {
      const user = await createUserWithPassword({
        email,
        name,
        password,
        role: roleForCode(req.body?.code),
      });
      const role = (user.role ?? 'student') as Role;
      // F4-T11 — one query for the cohorts and their roles.
      const cohortRoles = await listCohortsWithRolesForUser(user.id);
      res.setHeader('Set-Cookie', buildSetCookie(user.id));
      log.info('sign-up', { user_id: user.id, role });
      return ok(res, {
        user: { ...stripPasswordColumns(user as unknown as Record<string, unknown>), role },
        role,
        cohorts: cohortRoles,
      });
    } catch (err) {
      if (err instanceof DuplicateEmailError) {
        throw HttpError.conflict('email already registered');
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg.includes('password must be') ||
        msg.includes('name must be') ||
        msg.includes('invalid email format')
      ) {
        throw HttpError.badRequest(msg);
      }
      log.warn('sign-up failed', { err: msg });
      throw err;
    }
  })
);

/**
 * POST /api/auth/sign-out — clears the cookie. Always returns 200.
 */
router.post(
  '/sign-out',
  wrap(async (_req, res) => {
    res.setHeader('Set-Cookie', buildClearCookie());
    return ok(res, { signed_out: true });
  })
);

/**
 * GET /api/auth/whoami — current session. Unchanged from Phase 6.
 */
router.get(
  '/whoami',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const role = (user.role ?? 'student') as Role;
    // F4-T11 — one query for the cohorts and their roles. This is the
    // route the client calls on every page load, so it is the one whose
    // query count matters most.
    const cohortRoles = await listCohortsWithRolesForUser(user.id);
    return ok(res, {
      user: { ...stripPasswordColumns(user as unknown as Record<string, unknown>), role },
      role,
      cohorts: cohortRoles,
    });
  })
);

/**
 * GET /api/auth/bootstrap — everything the client needs for the first
 * paint, in one response.
 *
 * ## Why this exists
 *
 * The client used to start with `/api/auth/whoami`, wait for it, and only
 * then ask for `/api/profile` and `/api/preferences`. That is two
 * round trips in series, on the critical path of the first paint, before
 * a single pixel of the application could be shown — and the second pair
 * could not even be *requested* until the first had answered.
 *
 * The measurements that motivated this: on a throttled mobile connection
 * the session lookup landed at 4.4s and the profile pair at 5.0s, and the
 * page's largest contentful paint could not happen before that.
 *
 * ## What it returns
 *
 * The same three things the client was assembling from three requests:
 * the session (user, role, cohorts), the profile, and the preferences.
 *
 * The profile is the user row, which `whoami` already returns — so this
 * is one query fewer as well as one round trip fewer.
 */
router.get(
  '/bootstrap',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const role = (user.role ?? 'student') as Role;
    const userId = user.id;

    const [cohortRoles, prefs] = await Promise.all([
      listCohortsWithRolesForUser(userId),
      getPreferences(userId),
    ]);

    return ok(res, {
      user: { ...stripPasswordColumns(user as unknown as Record<string, unknown>), role },
      role,
      cohorts: cohortRoles,
      profile: { ...stripPasswordColumns(user as unknown as Record<string, unknown>), role },
      preferences: prefs,
    });
  })
);

/**
 * GET /api/auth/dev-enabled — tells the client whether the dev persona
 * picker should render. Always available; just reads the config flag.
 */
router.get(
  '/dev-enabled',
  wrap(async (_req, res) => {
    return ok(res, { dev_enabled: devAuthEnabled() });
  })
);

export default router;