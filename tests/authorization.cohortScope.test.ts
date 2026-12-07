import test from 'node:test';
import assertStrict from 'node:assert/strict';
import {
  startHarness,
  harnessUser,
  cohortFixtureQueries,
  type Harness,
} from './helpers/httpHarness';

/**
 * F1 — a teacher's authority over a student stops at their own cohorts.
 *
 * A teacher who names a student in a write — a private note, an assignment
 * target — could name any student in the system. The notes and the targets
 * were both written without asking whether the teacher had any claim on
 * that student. A note about a stranger's student is a private record
 * about someone the teacher has never taught; an assignment target pulls
 * an assignment into a student's feed that they have no connection to.
 *
 * Two further routes were open in the same way:
 *
 *   - GET /api/cohorts/:id/alerts listed the students in the cohort who
 *     were flagged as at risk. Any member could read it, including the
 *     flagged students' own peers.
 *   - GET /api/system-status reported the runtime's reachability and its
 *     models with no session at all.
 *
 * The tests drive the real application over HTTP and answer the SQL from
 * in-memory rows, so the shipped statements — including their WHERE
 * clauses — are what run.
 */

// ---------------------------------------------------------------------------
// The fixture: two cohorts, and a student in each.
// ---------------------------------------------------------------------------

const ALICE = harnessUser(
  '00000000-0000-4001-8001-000000000002',
  'teacher',
  'Alice'
);
const DAVE = harnessUser(
  '00000000-0000-4002-8002-000000000003',
  'teacher',
  'Dave'
);
const BOB = harnessUser('00000000-0000-4003-8003-000000000004', 'student', 'Bob');
const EVE = harnessUser('00000000-0000-4005-8005-000000000006', 'student', 'Eve');
const ADMIN = harnessUser(
  '00000000-0000-4000-8000-000000000001',
  'admin',
  'Admin'
);

const COHORT_A = '00000000-0000-4000-9000-000000000001';
const COHORT_B = '00000000-0000-4000-9000-000000000002';

/** Alice teaches cohort A. Dave teaches cohort B. Eve is in cohort B. */
const USERS = [
  { id: ADMIN.id, email: ADMIN.email, name: ADMIN.name, role: 'admin' },
  { id: ALICE.id, email: ALICE.email, name: ALICE.name, role: 'teacher' },
  { id: DAVE.id, email: DAVE.email, name: DAVE.name, role: 'teacher' },
  { id: BOB.id, email: BOB.email, name: BOB.name, role: 'student' },
  { id: EVE.id, email: EVE.email, name: EVE.name, role: 'student' },
];

const COHORTS = [
  {
    id: COHORT_A,
    name: 'Cohort A',
    institution: null,
    academic_year: null,
    description: null,
  },
  {
    id: COHORT_B,
    name: 'Cohort B',
    institution: null,
    academic_year: null,
    description: null,
  },
];

const MEMBERS = [
  { cohort_id: COHORT_A, user_id: ALICE.id, role: 'teacher' },
  { cohort_id: COHORT_A, user_id: BOB.id, role: 'student' },
  { cohort_id: COHORT_B, user_id: DAVE.id, role: 'teacher' },
  { cohort_id: COHORT_B, user_id: EVE.id, role: 'student' },
];

/** The notes the fixture holds, keyed by the note's id. */
const NOTES: Record<
  string,
  { id: string; teacher_id: string; student_id: string; body: string; created_at: string }
> = {};

/** The assignment targets the fixture holds, keyed by the assignment id. */
const TARGETS: Record<string, string[]> = {
  '00000000-0000-4000-e002-000000000001': [],
};

/** The assignment the fixture holds. */
const ASSIGNMENT = {
  id: '00000000-0000-4000-e002-000000000001',
  cohort_id: COHORT_A,
  teacher_id: ALICE.id,
  title: 'Dka',
  topic: 'dka',
  difficulty: 'medium',
  question_type: 'sba',
  due_at: null,
  target_kind: 'individual',
  practice_question_id: '00000000-0000-4000-e001-000000000001',
  status: 'active',
  created_at: '2026-01-01T00:00:00Z',
};

/** The at-risk alerts the fixture holds, keyed by the cohort id. */
const ALERTS: Record<string, Record<string, unknown>[]> = {
  [COHORT_A]: [
    {
      id: 'alert-1',
      cohort_id: COHORT_A,
      student_id: BOB.id,
      reason: 'low_accuracy',
      metric_value: 0.3,
      threshold: 0.5,
      computed_at: '2026-01-01T00:00:00Z',
      resolved_at: null,
    },
  ],
};

// ---------------------------------------------------------------------------
// The SQL answers.
// ---------------------------------------------------------------------------

function queries() {
  return [
    ...cohortFixtureQueries({ users: USERS, cohorts: COHORTS, members: MEMBERS }),
    {
      match: /INSERT INTO teacher_notes/i,
      rowsByUser: (_u: string, params: unknown[]) => {
        const row = {
          id: `note-${Object.keys(NOTES).length + 1}`,
          teacher_id: String(params[0]),
          student_id: String(params[1]),
          body: String(params[2]),
          created_at: '2026-01-01T00:00:00Z',
        };
        NOTES[row.id] = row;
        return [row];
      },
    },
    {
      match: /FROM teacher_notes/i,
      rowsByUser: (_u: string, params: unknown[]) => {
        const teacherId = String(params[0]);
        const studentId = params[1] === undefined ? undefined : String(params[1]);
        return Object.values(NOTES).filter(
          (n) =>
            n.teacher_id === teacherId &&
            (studentId === undefined || n.student_id === studentId)
        );
      },
    },
    {
      match: /INSERT INTO assignments/i,
      rowsByUser: (_u: string, params: unknown[]) => [
        {
          ...ASSIGNMENT,
          cohort_id: String(params[0]),
          teacher_id: String(params[1]),
          title: String(params[2]),
        },
      ],
    },
    {
      match: /FROM assignments WHERE id = \$1/i,
      rowsByUser: (_u: string, params: unknown[]) =>
        String(params[0]) === ASSIGNMENT.id ? [ASSIGNMENT] : [],
    },
    {
      match: /INSERT INTO assignment_targets/i,
      rowsByUser: (_u: string, params: unknown[]) => {
        const assignmentId = String(params[0]);
        const studentId = String(params[1]);
        TARGETS[assignmentId] = TARGETS[assignmentId] ?? [];
        if (!TARGETS[assignmentId].includes(studentId)) {
          TARGETS[assignmentId].push(studentId);
        }
        return [];
      },
    },
    {
      match: /FROM assignment_targets/i,
      rowsByUser: (_u: string, params: unknown[]) =>
        (TARGETS[String(params[0])] ?? []).map((student_id) => ({
          assignment_id: String(params[0]),
          student_id,
        })),
    },
    {
      match: /FROM at_risk_alerts/i,
      rowsByUser: (_u: string, params: unknown[]) => ALERTS[String(params[0])] ?? [],
    },
    {
      match: /INSERT INTO analytics_events/i,
      rows: [],
    },
  ];
}

async function harness(caller: typeof ALICE | null): Promise<Harness> {
  return startHarness({ caller, queries: queries() });
}

// ---------------------------------------------------------------------------
// The notes.
// ---------------------------------------------------------------------------

test('a teacher writing a note about a student in another cohort is refused and no note about that student exists', async () => {
  const h = await harness(ALICE);
  try {
    const res = await h.post('/api/teacher-notes', {
      student_id: EVE.id,
      body: 'intrusion',
    });
    assertStrict.equal(res.status, 403);
    assertStrict.ok(
      !Object.values(NOTES).some((n) => n.student_id === EVE.id),
      'no note about the other cohort’s student may exist'
    );
  } finally {
    await h.close();
  }
});

test('a teacher writing a note about a student in their own cohort records the note', async () => {
  const h = await harness(ALICE);
  try {
    const res = await h.post('/api/teacher-notes', {
      student_id: BOB.id,
      body: 'needs revision',
    });
    assertStrict.equal(res.status, 200);
    assertStrict.ok(
      Object.values(NOTES).some(
        (n) => n.teacher_id === ALICE.id && n.student_id === BOB.id
      ),
      'the note about the teacher’s own student must be recorded'
    );
  } finally {
    await h.close();
  }
});

test('a teacher of the other cohort may write a note about that cohort’s student', async () => {
  const h = await harness(DAVE);
  try {
    const res = await h.post('/api/teacher-notes', {
      student_id: EVE.id,
      body: 'needs revision',
    });
    assertStrict.equal(res.status, 200);
  } finally {
    await h.close();
  }
});

test('an administrator may write a note about any student', async () => {
  const h = await harness(ADMIN);
  try {
    const res = await h.post('/api/teacher-notes', {
      student_id: EVE.id,
      body: 'needs revision',
    });
    assertStrict.equal(res.status, 200);
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The assignment targets.
// ---------------------------------------------------------------------------

test('a teacher adding a student from another cohort to an assignment’s targets is refused and the target list is unchanged', async () => {
  const h = await harness(ALICE);
  try {
    const before = [...(TARGETS[ASSIGNMENT.id] ?? [])];
    const res = await h.post(`/api/assignments/${ASSIGNMENT.id}/targets`, {
      student_ids: [EVE.id],
    });
    assertStrict.equal(res.status, 403);
    assertStrict.deepEqual(TARGETS[ASSIGNMENT.id] ?? [], before);
  } finally {
    await h.close();
  }
});

test('a teacher adding a student from their own cohort records the target', async () => {
  const h = await harness(ALICE);
  try {
    const res = await h.post(`/api/assignments/${ASSIGNMENT.id}/targets`, {
      student_ids: [BOB.id],
    });
    assertStrict.equal(res.status, 200);
    assertStrict.ok(
      (TARGETS[ASSIGNMENT.id] ?? []).includes(BOB.id),
      'the target must be recorded'
    );
  } finally {
    await h.close();
  }
});

test('a teacher naming a reachable and an unreachable student together is refused entirely', async () => {
  const h = await harness(ALICE);
  try {
    const before = [...(TARGETS[ASSIGNMENT.id] ?? [])];
    const res = await h.post(`/api/assignments/${ASSIGNMENT.id}/targets`, {
      student_ids: [BOB.id, EVE.id],
    });
    assertStrict.equal(res.status, 403);
    assertStrict.deepEqual(
      TARGETS[ASSIGNMENT.id] ?? [],
      before,
      'a refused write must not record the reachable student either'
    );
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The at-risk alert list.
// ---------------------------------------------------------------------------

test('a student member of the cohort receives a forbidden status for the at-risk alert list', async () => {
  const h = await harness(BOB);
  try {
    const res = await h.get(`/api/cohorts/${COHORT_A}/alerts`);
    assertStrict.equal(res.status, 403);
  } finally {
    await h.close();
  }
});

test('a teacher member of the cohort receives the at-risk alert list', async () => {
  const h = await harness(ALICE);
  try {
    const res = await h.get(`/api/cohorts/${COHORT_A}/alerts`);
    assertStrict.equal(res.status, 200);
    const data = (res.body as { data: { student_id: string }[] }).data;
    assertStrict.equal(data.length, 1);
    assertStrict.equal(data[0].student_id, BOB.id);
  } finally {
    await h.close();
  }
});

test('the at-risk threshold configuration stays readable by a student member', async () => {
  const h = await harness(BOB);
  try {
    const res = await h.get(`/api/cohorts/${COHORT_A}/alerts/config`);
    assertStrict.equal(res.status, 200);
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The runtime status.
// ---------------------------------------------------------------------------

test('the runtime status endpoint answers an unauthorized status for a caller with no session', async () => {
  const h = await harness(null);
  try {
    const res = await h.get('/api/system-status');
    assertStrict.equal(res.status, 401);
  } finally {
    await h.close();
  }
});

test('the runtime status endpoint answers a signed-in user with the runtime’s reachability', async () => {
  const h = await harness(ALICE);
  try {
    const res = await h.get('/api/system-status');
    assertStrict.equal(res.status, 200);
    const data = (res.body as { data: { ollama_reachable: boolean } }).data;
    assertStrict.equal(typeof data.ollama_reachable, 'boolean');
  } finally {
    await h.close();
  }
});
