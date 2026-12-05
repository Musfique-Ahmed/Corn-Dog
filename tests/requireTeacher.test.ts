import test from 'node:test';
import assertStrict from 'node:assert/strict';
import type { Request } from 'express';
import { HttpError } from '../server/utils/httpError';
import {
  requireRole,
  requireTeacher,
  requireAdmin,
} from '../server/middleware/auth';
import type { User } from '../shared/types';

/**
 * Phase 6 — requireTeacher / requireRole contract pins.
 *
 * These call the shipped middleware in `server/middleware/auth.ts` directly.
 * An earlier version of this file re-implemented the role check in the test
 * ("requireRoleLike"), which meant the suite passed whatever the shipped
 * middleware did — including a middleware that let students through. The
 * copy is gone: the assertions below are about the code that runs.
 *
 * `requireRole` and its two specialisations are synchronous and read only
 * `req.user`, so no database is involved.
 */

/** A request carrying a session user, as the middleware sees it. */
function reqWith(user: User | undefined): Request {
  return { user } as unknown as Request;
}

function mkUser(role: 'student' | 'teacher' | 'admin'): User {
  return {
    id: `id-${role}`,
    email: `${role}@trustcal.local`,
    name: role,
    role,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

test('requireRole: teacher passes teacher-or-admin check', () => {
  const u = mkUser('teacher');
  const got = requireRole(reqWith(u), 'teacher', 'admin');
  assertStrict.equal(got.id, u.id);
});

test('requireRole: admin passes teacher-or-admin check', () => {
  const u = mkUser('admin');
  const got = requireRole(reqWith(u), 'teacher', 'admin');
  assertStrict.equal(got.id, u.id);
});

test('requireRole: student is rejected with 403', () => {
  const u = mkUser('student');
  assertStrict.throws(
    () => requireRole(reqWith(u), 'teacher', 'admin'),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireRole: missing user is rejected with 401', () => {
  assertStrict.throws(
    () => requireRole(reqWith(undefined), 'teacher', 'admin'),
    (err: unknown) => err instanceof HttpError && err.status === 401
  );
});

test('requireRole: legacy user without role field defaults to student', () => {
  const legacy: User = {
    id: 'legacy',
    email: 'legacy@trustcal.local',
    name: 'Legacy',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    // role: undefined — should be treated as student
  };
  assertStrict.throws(
    () => requireRole(reqWith(legacy), 'teacher', 'admin'),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireRole: exact-match allowed list (admin-only) rejects teacher', () => {
  const u = mkUser('teacher');
  assertStrict.throws(
    () => requireRole(reqWith(u), 'admin'),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireTeacher: admits a teacher', () => {
  const u = mkUser('teacher');
  assertStrict.equal(requireTeacher(reqWith(u)).id, u.id);
});

test('requireTeacher: admits an admin', () => {
  const u = mkUser('admin');
  assertStrict.equal(requireTeacher(reqWith(u)).id, u.id);
});

test('requireTeacher: rejects a student with 403', () => {
  assertStrict.throws(
    () => requireTeacher(reqWith(mkUser('student'))),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireTeacher: rejects an anonymous request with 401', () => {
  assertStrict.throws(
    () => requireTeacher(reqWith(undefined)),
    (err: unknown) => err instanceof HttpError && err.status === 401
  );
});

test('requireAdmin: admits an admin', () => {
  const u = mkUser('admin');
  assertStrict.equal(requireAdmin(reqWith(u)).id, u.id);
});

test('requireAdmin: rejects a teacher with 403', () => {
  assertStrict.throws(
    () => requireAdmin(reqWith(mkUser('teacher'))),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireAdmin: rejects a student with 403', () => {
  assertStrict.throws(
    () => requireAdmin(reqWith(mkUser('student'))),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireAdmin: rejects an anonymous request with 401', () => {
  assertStrict.throws(
    () => requireAdmin(reqWith(undefined)),
    (err: unknown) => err instanceof HttpError && err.status === 401
  );
});
