import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { startHarness, harnessUser, okData } from './helpers/httpHarness';

/**
 * F1 — administrative endpoint authorization.
 *
 * The admin router called `requireAdmin` at exactly one of its four
 * handlers. The health snapshot, the user directory, and the cohort
 * directory were reachable by any signed-in user, and by an unsigned
 * caller when the dev-auth fallback was on.
 *
 * The tests drive the real application over HTTP. The gate is applied on
 * the router, so a request that reaches a handler has already passed it —
 * and a request that does not is answered before any SQL runs, which the
 * harness confirms by asserting the query list is empty.
 */

const STUDENT = harnessUser('11111111-1111-4111-8111-111111111111', 'student', 'bob');
const ADMIN = harnessUser('22222222-2222-4222-8222-222222222222', 'admin', 'admin');

const QUERIES = [
  {
    match: /SELECT u\.id, u\.email, u\.name, u\.role/i,
    rows: [
      {
        id: ADMIN.id,
        email: ADMIN.email,
        name: ADMIN.name,
        role: 'admin',
        created_at: '2026-01-01T00:00:00Z',
        cohort_count: '0',
      },
      {
        id: STUDENT.id,
        email: STUDENT.email,
        name: STUDENT.name,
        role: 'student',
        created_at: '2026-01-01T00:00:00Z',
        cohort_count: '1',
      },
    ],
  },
  {
    match: /SELECT c\.id, c\.name/i,
    rows: [
      {
        id: 'cohort-uuid-0000-0000-0000-000000000001',
        name: 'Cohort A',
        institution: null,
        academic_year: null,
        created_at: '2026-01-01T00:00:00Z',
        member_count: '3',
        teacher_count: '1',
      },
    ],
  },
];

async function harness(caller: typeof STUDENT | null) {
  return startHarness({ caller, queries: QUERIES });
}

test('the user directory refuses a signed-in student with a forbidden status', async () => {
  const h = await harness(STUDENT);
  try {
    const res = await h.get('/api/admin/users');
    assertStrict.equal(res.status, 403);
    // The gate runs before the handler, so no query was issued.
    assertStrict.equal(h.queries.length, 0);
  } finally {
    await h.close();
  }
});

test('the cohort directory refuses a signed-in student with a forbidden status', async () => {
  const h = await harness(STUDENT);
  try {
    const res = await h.get('/api/admin/cohorts');
    assertStrict.equal(res.status, 403);
    assertStrict.equal(h.queries.length, 0);
  } finally {
    await h.close();
  }
});

test('the administrative health snapshot refuses a signed-in student with a forbidden status', async () => {
  const h = await harness(STUDENT);
  try {
    const res = await h.get('/api/admin/health');
    assertStrict.equal(res.status, 403);
    assertStrict.equal(h.queries.length, 0);
  } finally {
    await h.close();
  }
});

test('the user directory refuses a caller with no session with an unauthorized status', async () => {
  const h = await harness(null);
  try {
    const res = await h.get('/api/admin/users');
    assertStrict.equal(res.status, 401);
    assertStrict.equal(h.queries.length, 0);
  } finally {
    await h.close();
  }
});

test('an administrator receives the user directory with each user role', async () => {
  const h = await harness(ADMIN);
  try {
    const res = await h.get('/api/admin/users');
    assertStrict.equal(res.status, 200);
    const rows = okData<{ id: string; role: string }[]>(res.body);
    assertStrict.ok(rows.length >= 2);
    assertStrict.ok(rows.every((r) => typeof r.role === 'string' && r.role.length > 0));
    assertStrict.ok(rows.some((r) => r.role === 'admin'));
    assertStrict.ok(rows.some((r) => r.role === 'student'));
  } finally {
    await h.close();
  }
});
