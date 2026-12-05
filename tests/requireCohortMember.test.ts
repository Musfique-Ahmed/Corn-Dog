import test from 'node:test';
import assertStrict from 'node:assert/strict';
import type { Request } from 'express';
import { HttpError } from '../server/utils/httpError';
import {
  requireCohortMember,
  requireStudentVisibleToTeacher,
} from '../server/middleware/auth';
import { buildTwoUserFixture, IDS } from './fixtures/twoUser';
import { installQueryStub, cohortFixtureQueries } from './helpers/httpHarness';
import type { Cohort, User } from '../shared/types';

/**
 * Phase 6 — requireCohortMember contract pins.
 *
 * These call the shipped `requireCohortMember` in
 * `server/middleware/auth.ts`. An earlier version of this file carried a
 * copy of the predicate ("requireCohortMemberLike") and asserted against
 * the copy, so the suite said nothing about the code that runs: a shipped
 * middleware that admitted every caller would still have passed.
 *
 * The copy is gone. The shipped function is called directly, with only the
 * SQL it issues answered from the two-user fixture.
 */

const fx = buildTwoUserFixture();

function findUser(id: string): User {
  const u = fx.users.find((x) => x.id === id);
  if (!u) throw new Error('fixture user missing');
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

/** A request carrying a session user, as the middleware sees it. */
function reqWith(user: User | undefined): Request {
  return { user } as unknown as Request;
}

/**
 * Installs the fixture-backed SQL stub for the duration of one call, and
 * restores it afterwards.
 */
async function withFixture<T>(fn: () => Promise<T>): Promise<T> {
  const stub = installQueryStub(cohortFixtureQueries(fx));
  try {
    return await fn();
  } finally {
    stub.restore();
  }
}

test('requireCohortMember: alice (teacher in cohort A) → passes', async () => {
  const u = findUser(IDS.aliceId);
  const { cohort } = await withFixture(() =>
    requireCohortMember(reqWith(u), IDS.cohortAId)
  );
  assertStrict.equal(cohort.id, IDS.cohortAId);
});

test('requireCohortMember: bob (student in cohort A) → passes', async () => {
  const u = findUser(IDS.bobId);
  const { cohort } = await withFixture(() =>
    requireCohortMember(reqWith(u), IDS.cohortAId)
  );
  assertStrict.equal(cohort.id, IDS.cohortAId);
});

test('requireCohortMember: dave (NOT in cohort A) → 403', async () => {
  const u = findUser(IDS.daveId);
  await assertStrict.rejects(
    () => withFixture(() => requireCohortMember(reqWith(u), IDS.cohortAId)),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireCohortMember: bob (in A) requesting cohort B → 403', async () => {
  const u = findUser(IDS.bobId);
  await assertStrict.rejects(
    () => withFixture(() => requireCohortMember(reqWith(u), IDS.cohortBId)),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireCohortMember: missing cohort → 404', async () => {
  const u = findUser(IDS.aliceId);
  await assertStrict.rejects(
    () => withFixture(() => requireCohortMember(reqWith(u), 'does-not-exist')),
    (err: unknown) => err instanceof HttpError && err.status === 404
  );
});

test('requireCohortMember: admin override → always passes (cohort A or B)', async () => {
  const admin = findUser(IDS.adminId);
  const a = await withFixture(() =>
    requireCohortMember(reqWith(admin), IDS.cohortAId)
  );
  assertStrict.equal(a.cohort.id, IDS.cohortAId);
  const b = await withFixture(() =>
    requireCohortMember(reqWith(admin), IDS.cohortBId)
  );
  assertStrict.equal(b.cohort.id, IDS.cohortBId);
});

test('requireCohortMember: missing user → 401', async () => {
  await assertStrict.rejects(
    () => withFixture(() => requireCohortMember(reqWith(undefined), IDS.cohortAId)),
    (err: unknown) => err instanceof HttpError && err.status === 401
  );
});

test('requireStudentVisibleToTeacher: alice sees bob, who is in her cohort', async () => {
  const teacher = findUser(IDS.aliceId);
  const { student } = await withFixture(() =>
    requireStudentVisibleToTeacher(reqWith(teacher), IDS.bobId)
  );
  assertStrict.equal(student.id, IDS.bobId);
});

test('requireStudentVisibleToTeacher: dave cannot see bob, who is not in his cohort', async () => {
  const teacher = findUser(IDS.daveId);
  await assertStrict.rejects(
    () =>
      withFixture(() =>
        requireStudentVisibleToTeacher(reqWith(teacher), IDS.bobId)
      ),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireStudentVisibleToTeacher: a student cannot browse another student', async () => {
  const student = findUser(IDS.bobId);
  await assertStrict.rejects(
    () =>
      withFixture(() =>
        requireStudentVisibleToTeacher(reqWith(student), IDS.carolId)
      ),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('requireStudentVisibleToTeacher: an admin sees any student', async () => {
  const admin = findUser(IDS.adminId);
  const { student } = await withFixture(() =>
    requireStudentVisibleToTeacher(reqWith(admin), IDS.bobId)
  );
  assertStrict.equal(student.id, IDS.bobId);
});
