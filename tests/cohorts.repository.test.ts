import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 6 — cohorts repository contract pins.
 *
 * Mirrors the SQL queries in server/cohorts/repository.ts so the test
 * exercises the same predicates:
 *   - listCohortsForUser: joins cohort_members
 *   - listMembersForCohort: filters by cohort_id
 *   - updateCohortSettings: shallow-merge via JSONB ||
 *   - addMember: idempotent via ON CONFLICT DO NOTHING
 *   - listSharedStudentIds: returns user_ids sharing cohort with a teacher
 *
 * Pure in-memory model of the SQL behavior; no DB needed.
 */

interface UserRow { id: string; email: string }
interface CohortRow { id: string; name: string; settings: Record<string, unknown> }
interface MemberRow { cohort_id: string; user_id: string; role: 'student' | 'teacher' | 'ta' }

function listCohortsForUser(users: UserRow[], cohorts: CohortRow[], members: MemberRow[], userId: string): CohortRow[] {
  const userCohortIds = new Set(members.filter((m) => m.user_id === userId).map((m) => m.cohort_id));
  return cohorts.filter((c) => userCohortIds.has(c.id));
}

function listMembersForCohort(members: MemberRow[], cohortId: string): MemberRow[] {
  return members.filter((m) => m.cohort_id === cohortId);
}

function addMember(members: MemberRow[], cohortId: string, userId: string, role: MemberRow['role'] = 'student'): MemberRow[] {
  if (members.some((m) => m.cohort_id === cohortId && m.user_id === userId)) return members;
  return [...members, { cohort_id: cohortId, user_id: userId, role }];
}

function updateCohortSettings(
  cohorts: CohortRow[],
  cohortId: string,
  patch: Record<string, unknown>
): CohortRow | null {
  const i = cohorts.findIndex((c) => c.id === cohortId);
  if (i < 0) return null;
  const updated = { ...cohorts[i], settings: { ...cohorts[i].settings, ...patch } };
  const next = [...cohorts];
  next[i] = updated;
  return updated;
}

function listSharedStudentIds(members: MemberRow[], teacherId: string): string[] {
  const teacherCohorts = members
    .filter((m) => m.user_id === teacherId && (m.role === 'teacher' || m.role === 'ta'))
    .map((m) => m.cohort_id);
  const shared = new Set<string>();
  for (const m of members) {
    if (teacherCohorts.includes(m.cohort_id) && m.user_id !== teacherId) {
      shared.add(m.user_id);
    }
  }
  return [...shared];
}

const fx = {
  users: [
    { id: 'alice' }, { id: 'dave' }, { id: 'bob' }, { id: 'carol' },
  ] as UserRow[],
  cohorts: [
    { id: 'A', name: 'Cohort A', settings: {} },
    { id: 'B', name: 'Cohort B', settings: { at_risk: { min_accuracy: 0.55 } } },
  ] as CohortRow[],
  members: [
    { cohort_id: 'A', user_id: 'alice', role: 'teacher' },
    { cohort_id: 'A', user_id: 'bob', role: 'student' },
    { cohort_id: 'A', user_id: 'carol', role: 'student' },
    { cohort_id: 'B', user_id: 'dave', role: 'teacher' },
  ] as MemberRow[],
};

test('listCohortsForUser: alice → cohort A only', () => {
  const out = listCohortsForUser(fx.users, fx.cohorts, fx.members, 'alice');
  assertStrict.deepEqual(out.map((c) => c.id), ['A']);
});

test('listCohortsForUser: dave → cohort B only', () => {
  const out = listCohortsForUser(fx.users, fx.cohorts, fx.members, 'dave');
  assertStrict.deepEqual(out.map((c) => c.id), ['B']);
});

test('listCohortsForUser: bob → cohort A', () => {
  const out = listCohortsForUser(fx.users, fx.cohorts, fx.members, 'bob');
  assertStrict.deepEqual(out.map((c) => c.id), ['A']);
});

test('listCohortsForUser: unknown user → []', () => {
  const out = listCohortsForUser(fx.users, fx.cohorts, fx.members, 'mallory');
  assertStrict.deepEqual(out, []);
});

test('listMembersForCohort: returns all rows for cohort A, ordered by insertion', () => {
  const out = listMembersForCohort(fx.members, 'A');
  assertStrict.deepEqual(
    out.map((m) => m.user_id),
    ['alice', 'bob', 'carol']
  );
});

test('listMembersForCohort: empty for cohort with no members', () => {
  const out = listMembersForCohort(fx.members, 'Z');
  assertStrict.deepEqual(out, []);
});

test('addMember: inserts a new row', () => {
  const next = addMember([...fx.members], 'A', 'eve');
  assertStrict.equal(next.length, fx.members.length + 1);
});

test('addMember: idempotent — re-adding the same user does not duplicate', () => {
  const next = addMember([...fx.members], 'A', 'bob');
  assertStrict.equal(next.length, fx.members.length);
});

test('updateCohortSettings: shallow-merge over existing JSONB', () => {
  const updated = updateCohortSettings(fx.cohorts, 'B', {
    at_risk: { min_accuracy: 0.7, min_attempts: 5 },
  });
  assertStrict.ok(updated);
  // Outer key fully replaced by the patch; the merge is shallow by design
  // (matches the SQL `settings || $2::jsonb` contract).
  assertStrict.deepEqual(updated!.settings.at_risk, { min_accuracy: 0.7, min_attempts: 5 });
});

test('updateCohortSettings: missing cohort → null', () => {
  const updated = updateCohortSettings(fx.cohorts, 'Z', { foo: 'bar' });
  assertStrict.equal(updated, null);
});

test('listSharedStudentIds: alice (teacher in A) sees bob + carol, not herself', () => {
  const ids = listSharedStudentIds(fx.members, 'alice');
  assertStrict.deepEqual(ids.sort(), ['bob', 'carol']);
});

test('listSharedStudentIds: dave (no students in B) → []', () => {
  const ids = listSharedStudentIds(fx.members, 'dave');
  assertStrict.deepEqual(ids, []);
});

test('listSharedStudentIds: student → [] (students are never teachers)', () => {
  const ids = listSharedStudentIds(fx.members, 'bob');
  assertStrict.deepEqual(ids, []);
});
