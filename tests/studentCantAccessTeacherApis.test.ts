import test from 'node:test';
import assertStrict from 'node:assert/strict';
import {
  startHarness,
  harnessUser,
  cohortFixtureQueries,
  type Harness,
} from './helpers/httpHarness';
import { buildTwoUserFixture, IDS } from './fixtures/twoUser';

/**
 * Phase 6 — student-cannot-access-teacher-APIs contract pins.
 *
 * Verifies that the role gates in `server/middleware/auth.ts` and the
 * route handlers reject student calls with 403.
 *
 * An earlier version of this file re-implemented the role check, the
 * cohort check and the route bodies in the test file itself, then asserted
 * against those copies. The copies agreed with each other and with nothing
 * else: a shipped middleware that let a student through would have passed
 * every test here. The copies are gone — the suite now drives the assembled
 * Express application over HTTP, with only the session resolution and the
 * SQL stubbed.
 *
 * Endpoints exercised:
 *   POST /api/announcements                   (requireTeacher + requireCohortMember)
 *   GET  /api/teacher-notes                   (requireTeacher)
 *   POST /api/teacher-notes                   (requireTeacher)
 *   GET  /api/cohorts/:otherCohort/overview   (requireCohortMember)
 *   POST /api/assignments                     (requireTeacher + requireCohortMember)
 *   GET  /api/reports/cohorts/:id/roster.csv  (requireTeacher + requireCohortMember)
 */

const fx = buildTwoUserFixture();

const BOB = harnessUser(IDS.bobId, 'student', 'Bob');
const CAROL = harnessUser(IDS.carolId, 'student', 'Carol');
const ALICE = harnessUser(IDS.aliceId, 'teacher', 'Alice');
const DAVE = harnessUser(IDS.daveId, 'teacher', 'Dave');
const ADMIN = harnessUser(IDS.adminId, 'admin', 'Admin');

/**
 * The SQL the routes under test issue, answered from the two-user fixture.
 *
 * The refusal cases never reach the write statements — the gate runs first
 * — so the write rules only need to exist for the allow cases.
 */
function queries() {
  return [
    ...cohortFixtureQueries(fx),
    {
      match: /INSERT INTO announcements/i,
      rowsByUser: (_u: string, params: unknown[]) => [
        {
          id: '00000000-0000-4000-f000-000000000001',
          cohort_id: String(params[0]),
          teacher_id: String(params[1]),
          title: String(params[2]),
          body: String(params[3]),
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
    {
      match: /INSERT INTO teacher_notes/i,
      rowsByUser: (_u: string, params: unknown[]) => [
        {
          id: '00000000-0000-4000-e000-000000000001',
          teacher_id: String(params[0]),
          student_id: String(params[1]),
          body: String(params[2]),
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
    {
      match: /FROM teacher_notes/i,
      rows: [],
    },
    {
      match: /INSERT INTO assignments/i,
      rowsByUser: (_u: string, params: unknown[]) => [
        {
          id: '00000000-0000-4000-e002-000000000001',
          cohort_id: String(params[0]),
          teacher_id: String(params[1]),
          title: String(params[2]),
          topic: 'Dka',
          difficulty: 'medium',
          question_type: 'sba',
          due_at: null,
          target_kind: 'cohort',
          practice_question_id: null,
          status: 'active',
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
  ];
}

async function harness(caller: typeof BOB): Promise<Harness> {
  return startHarness({ caller, queries: queries() });
}

test('student cannot POST /api/announcements → 403', async () => {
  for (const caller of [BOB, CAROL]) {
    const h = await harness(caller);
    try {
      const res = await h.post('/api/announcements', {
        cohort_id: IDS.cohortAId,
        title: 'x',
        body: 'y',
      });
      assertStrict.equal(res.status, 403, `${caller.name} should be refused`);
    } finally {
      await h.close();
    }
  }
});

test('student cannot GET /api/teacher-notes → 403', async () => {
  const h = await harness(BOB);
  try {
    const res = await h.get('/api/teacher-notes');
    assertStrict.equal(res.status, 403);
  } finally {
    await h.close();
  }
});

test('student cannot POST /api/teacher-notes → 403', async () => {
  const h = await harness(BOB);
  try {
    const res = await h.post('/api/teacher-notes', {
      student_id: IDS.carolId,
      body: 'hi',
    });
    assertStrict.equal(res.status, 403);
  } finally {
    await h.close();
  }
});

test('student cannot POST /api/assignments → 403', async () => {
  const h = await harness(BOB);
  try {
    const res = await h.post('/api/assignments', {
      cohort_id: IDS.cohortAId,
      title: 'a',
      topic: 'dka',
      difficulty: 'medium',
      question_type: 'sba',
    });
    assertStrict.equal(res.status, 403);
  } finally {
    await h.close();
  }
});

test('student CANNOT reach cohort B overview (no shared cohort) → 403', async () => {
  const h = await harness(BOB);
  try {
    const res = await h.get(`/api/cohorts/${IDS.cohortBId}/overview`);
    assertStrict.equal(res.status, 403);
  } finally {
    await h.close();
  }
});

test('student CAN reach their own cohort A overview (member, even though not teacher)', async () => {
  // The route uses requireCohortMember, which does not gate by role —
  // students CAN call GET /api/cohorts/:id/overview (the response shape
  // filters out teacher-only fields).
  const h = await harness(BOB);
  try {
    const res = await h.get(`/api/cohorts/${IDS.cohortAId}/overview`);
    // The gate passed; the overview query itself is not stubbed here, so
    // the response is whatever the remaining SQL produced. The point of
    // the assertion is that it is NOT 401/403/404.
    assertStrict.ok(
      res.status !== 401 && res.status !== 403 && res.status !== 404,
      `expected the cohort gate to admit a member, got ${res.status}`
    );
  } finally {
    await h.close();
  }
});

test('student cannot GET the cohort roster CSV → 403', async () => {
  const h = await harness(BOB);
  try {
    const res = await h.get(`/api/reports/cohorts/${IDS.cohortAId}/roster.csv`);
    assertStrict.equal(res.status, 403);
  } finally {
    await h.close();
  }
});

test('teacher CAN call teacher-only routes for their own cohort', async () => {
  const h = await harness(ALICE);
  try {
    const ann = await h.post('/api/announcements', {
      cohort_id: IDS.cohortAId,
      title: 'Welcome',
      body: 'hi',
    });
    assertStrict.equal(ann.status, 200);

    const notes = await h.get('/api/teacher-notes');
    assertStrict.equal(notes.status, 200);

    const asn = await h.post('/api/assignments', {
      cohort_id: IDS.cohortAId,
      title: 'DKA',
      topic: 'dka',
      difficulty: 'medium',
      question_type: 'sba',
      // The generated-question path needs a model and the question pools.
      // Naming an existing question keeps the test about authorization.
      practice_question_id: '00000000-0000-4000-e001-000000000001',
      // An AI-generated assignment must name the resources it draws on.
      resource_ids: ['00000000-0000-4000-b000-000000000001'],
    });
    assertStrict.equal(asn.status, 200);
  } finally {
    await h.close();
  }
});

test('teacher CANNOT reach another teacher\'s cohort overview → 403', async () => {
  // Dave is teacher in cohort B, not cohort A.
  const h = await harness(DAVE);
  try {
    const res = await h.get(`/api/cohorts/${IDS.cohortAId}/overview`);
    assertStrict.equal(res.status, 403);
  } finally {
    await h.close();
  }
});

test('admin override passes every teacher-only gate', async () => {
  const h = await harness(ADMIN);
  try {
    const ann = await h.post('/api/announcements', {
      cohort_id: IDS.cohortBId,
      title: 'hi',
      body: 'x',
    });
    assertStrict.equal(ann.status, 200);

    const notes = await h.get('/api/teacher-notes');
    assertStrict.equal(notes.status, 200);

    const csv = await h.get(`/api/reports/cohorts/${IDS.cohortAId}/roster.csv`);
    assertStrict.equal(csv.status, 200);
  } finally {
    await h.close();
  }
});

test('unauthenticated calls → 401 (not 403)', async () => {
  const h = await startHarness({ caller: null, queries: queries() });
  try {
    const notes = await h.get('/api/teacher-notes');
    assertStrict.equal(notes.status, 401);

    const ann = await h.post('/api/announcements', {
      cohort_id: IDS.cohortAId,
      title: 'x',
      body: 'y',
    });
    assertStrict.equal(ann.status, 401);
  } finally {
    await h.close();
  }
});
