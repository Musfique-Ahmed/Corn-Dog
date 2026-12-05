import test from 'node:test';
import assertStrict from 'node:assert/strict';
import {
  startHarness,
  harnessUser,
  type Harness,
  type QueryAnswer,
} from './helpers/httpHarness';
import { hashPassword } from '../server/auth/password';
import { config } from '../server/config';

/**
 * F4-T11 — the session lookup issues a fixed number of queries.
 *
 * **The defect.** The three session routes — `POST /api/auth/login`,
 * `POST /api/auth/sign-up` and `GET /api/auth/whoami` — built the
 * cohort list the same way:
 *
 * ```ts
 * const cohorts = await listCohortsForUser(user.id);
 * const cohortRoles = await Promise.all(
 *   cohorts.map(async (c) => {
 *     const m = await getMember(c.id, user.id);   // one query per cohort
 *     return { ...c, member_role: m?.role ?? 'student' };
 *   })
 * );
 * ```
 *
 * `listCohortsForUser` joins `cohort_members` already — the membership
 * row is what the join is *on* — but it selected only the cohort
 * columns, so the role had to be fetched again, once per cohort.
 *
 * The cost therefore grew with the size of the user's membership graph:
 *
 *   - a user in one cohort issued two queries;
 *   - a user in three cohorts issued four.
 *
 * `GET /api/auth/whoami` is the route the client calls on every page
 * load, so this is the query count that runs constantly, for every
 * signed-in user, forever.
 *
 * **The properties pinned here:**
 *
 *   1. The number of queries the session lookup issues does not grow
 *      with the number of cohorts the user belongs to. A user in three
 *      cohorts costs the same as a user in one.
 *   2. The count is *fixed* — a small constant, not merely "smaller".
 *   3. The response shape is unchanged: the same cohort columns, in the
 *      same order, with the membership role attached as `member_role`.
 *   4. The role is the membership's role, not a constant — a teacher in
 *      one cohort and a student in another get their own roles.
 *   5. The membership-role lookup is not merely moved: the per-cohort
 *      `cohort_members WHERE cohort_id = $1 AND user_id = $2` statement
 *      is no longer issued by the session route at all.
 *
 * The tests drive the real application over HTTP and answer the SQL from
 * in-memory rows, so the shipped statements — including their join and
 * their WHERE clauses — are what run.
 */

// ---------------------------------------------------------------------------
// The fixture: one user in a single cohort, and one user in three.
// ---------------------------------------------------------------------------

const SOLO = harnessUser(
  'solo-uuid-0000-0000-0000-00000000000a',
  'student',
  'Solo'
);
const MULTI = harnessUser(
  'multi-uuid-0000-0000-0000-00000000000b',
  'teacher',
  'Multi'
);
/**
 * The user the sign-up route creates. Already invited to two cohorts —
 * see `MEMBERS` below.
 */
const NEW_USER = harnessUser(
  'new-uuid-0000-0000-0000-00000000000c',
  'student',
  'Newcomer'
);

const COHORT_ALPHA = 'cohort-uuid-0000-0000-0000-0000000000a1';
const COHORT_BETA = 'cohort-uuid-0000-0000-0000-0000000000b1';
const COHORT_GAMMA = 'cohort-uuid-0000-0000-0000-0000000000g1';

const COHORTS = [
  {
    id: COHORT_ALPHA,
    name: 'Cohort Alpha',
    institution: 'Alpha Institute',
    academic_year: '2026',
    description: 'The first cohort.',
  },
  {
    id: COHORT_BETA,
    name: 'Cohort Beta',
    institution: null,
    academic_year: null,
    description: null,
  },
  {
    id: COHORT_GAMMA,
    name: 'Cohort Gamma',
    institution: null,
    academic_year: null,
    description: null,
  },
];

const MEMBERS = [
  { cohort_id: COHORT_ALPHA, user_id: SOLO.id, role: 'student' },
  { cohort_id: COHORT_ALPHA, user_id: MULTI.id, role: 'teacher' },
  { cohort_id: COHORT_BETA, user_id: MULTI.id, role: 'ta' },
  { cohort_id: COHORT_GAMMA, user_id: MULTI.id, role: 'student' },
  // The user the sign-up route creates, already invited to two cohorts.
  // A newly signed-up user with no cohorts would issue no per-cohort
  // lookups at all, so the count could not grow — and the defect would
  // be invisible on the sign-up route.
  { cohort_id: COHORT_ALPHA, user_id: NEW_USER.id, role: 'student' },
  { cohort_id: COHORT_BETA, user_id: NEW_USER.id, role: 'student' },
];

/**
 * The rows the joined cohort query returns.
 *
 * The shipped statement selects the cohort columns *and* `m.role` from
 * the join, so the answer carries a `role` column. A stub that omitted
 * it would answer the query with a role of `undefined` and the route
 * would fall back to `'student'` for every cohort — the shape would
 * still be right, but the roles would be wrong.
 */
function cohortRowsFor(userId: string): Record<string, unknown>[] {
  return COHORTS.filter((c) =>
    MEMBERS.some((m) => m.cohort_id === c.id && m.user_id === userId)
  )
    .map((c) => {
      const membership = MEMBERS.find(
        (m) => m.cohort_id === c.id && m.user_id === userId
      )!;
      return {
        id: c.id,
        name: c.name,
        institution: c.institution,
        academic_year: c.academic_year,
        description: c.description,
        settings: {},
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        role: membership.role,
      };
    })
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/**
 * The query rules the session route's statements are answered from.
 *
 * The joined cohort query is matched first and precisely, so that the
 * per-cohort membership statement is *not* silently answered by a loose
 * rule. If the route regressed to the per-cohort lookup, the test would
 * see the extra queries rather than be rescued by a permissive stub.
 */
function sessionQueries(): QueryAnswer[] {
  return [
    {
      // The single joined statement: cohorts + the membership role.
      match: /FROM cohorts c\s+JOIN cohort_members m ON m\.cohort_id = c\.id\s+WHERE m\.user_id = \$1/i,
      rowsByUser: (userId) => cohortRowsFor(userId),
    },
    {
      // The per-cohort membership statement. Answered so the count can
      // be observed, but the test asserts on the count — not on the
      // absence of an error.
      match: /FROM cohort_members WHERE cohort_id = \$1 AND user_id = \$2/i,
      rowsByUser: (_userId, params) =>
        MEMBERS.filter(
          (m) =>
            m.cohort_id === String(params[0]) && m.user_id === String(params[1])
        ).map((m) => ({
          cohort_id: m.cohort_id,
          user_id: m.user_id,
          role: m.role,
          joined_at: '2026-01-01T00:00:00Z',
        })),
    },
  ];
}

/**
 * The rules the *authentication* routes need on top of the cohort ones.
 *
 * `POST /api/auth/login` verifies the password against a stored hash, so
 * the harness must answer the password lookup and the user lookup. The
 * hash is computed with the shipped `hashPassword`, so the verification
 * that runs is the real one — the test does not stub the crypto out.
 */
async function authQueries(): Promise<QueryAnswer[]> {
  const { hash, salt, algo } = await hashPassword('correct horse battery');

  return [
    {
      // The password row.
      match: /SELECT id, password_hash, password_salt, password_algo\s+FROM users WHERE email = \$1/i,
      rows: [
        {
          id: MULTI.id,
          password_hash: hash,
          password_salt: salt,
          password_algo: algo,
        },
      ],
    },
    {
      // The user row, read after the password verifies.
      match: /SELECT \* FROM users WHERE id = \$1/i,
      rows: [
        {
          id: MULTI.id,
          email: MULTI.email,
          name: MULTI.name,
          role: 'teacher',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
    ...sessionQueries(),
  ];
}

/** The queries the harness saw, restricted to the cohort lookup. */
function cohortQueries(harness: Harness): { text: string; params: unknown[] }[] {
  return harness.queries.filter((q) => /cohort/i.test(q.text));
}

/**
 * The statements that read a cohort or a membership.
 *
 * The session route's own statement must appear exactly once. The
 * per-cohort membership statement must not appear at all.
 */
function sessionLookupQueries(harness: Harness) {
  return cohortQueries(harness).filter(
    (q) => /FROM cohorts c/i.test(q.text) || /FROM cohort_members WHERE/i.test(q.text)
  );
}

async function withHarness<T>(
  caller: ReturnType<typeof harnessUser>,
  fn: (harness: Harness) => Promise<T>
): Promise<T> {
  const harness = await startHarness({
    caller,
    queries: sessionQueries(),
  });
  try {
    return await fn(harness);
  } finally {
    await harness.close();
  }
}

// ---------------------------------------------------------------------------
// The query count.
// ---------------------------------------------------------------------------

test('F4-T11: a user in three cohorts costs the same as a user in one', async () => {
  const soloCount = await withHarness(SOLO, async (harness) => {
    const res = await harness.get('/api/auth/whoami');
    assertStrict.equal(res.status, 200);
    return sessionLookupQueries(harness).length;
  });

  const multiCount = await withHarness(MULTI, async (harness) => {
    const res = await harness.get('/api/auth/whoami');
    assertStrict.equal(res.status, 200);
    return sessionLookupQueries(harness).length;
  });

  // The defect: 2 queries for one cohort, 4 for three.
  assertStrict.equal(
    multiCount,
    soloCount,
    `the query count grew with the number of cohorts: ` +
      `one cohort issued ${soloCount}, three issued ${multiCount}`
  );
});

test('F4-T11: the session lookup issues exactly one query', async () => {
  await withHarness(MULTI, async (harness) => {
    const res = await harness.get('/api/auth/whoami');
    assertStrict.equal(res.status, 200);

    const lookups = sessionLookupQueries(harness);
    assertStrict.equal(
      lookups.length,
      1,
      `expected one statement, got ${lookups.length}: ` +
        lookups.map((q) => q.text.slice(0, 90)).join(' | ')
    );
  });
});

test('F4-T11: the per-cohort membership lookup is not issued at all', async () => {
  await withHarness(MULTI, async (harness) => {
    await harness.get('/api/auth/whoami');

    const perCohort = harness.queries.filter((q) =>
      /FROM cohort_members WHERE cohort_id = \$1 AND user_id = \$2/i.test(q.text)
    );
    assertStrict.equal(
      perCohort.length,
      0,
      `the session route still looks each membership up on its own: ` +
        `${perCohort.length} such queries`
    );
  });
});

test('F4-T11: the statement reads the role from the join it already makes', async () => {
  await withHarness(MULTI, async (harness) => {
    await harness.get('/api/auth/whoami');

    const joined = harness.queries.find((q) => /FROM cohorts c/i.test(q.text));
    assertStrict.ok(joined, 'the joined cohort statement was not issued');

    // The role is selected from the membership alias, not looked up
    // elsewhere. This is the shape that makes one query enough.
    assertStrict.match(
      joined.text,
      /m\.role/i,
      'the joined statement does not select the membership role'
    );
    assertStrict.match(
      joined.text,
      /JOIN\s+cohort_members\s+m\s+ON\s+m\.cohort_id\s*=\s*c\.id/i,
      'the joined statement does not join cohort_members'
    );
  });
});

// ---------------------------------------------------------------------------
// The shape.
// ---------------------------------------------------------------------------

test('F4-T11: the response carries each cohort and its membership role', async () => {
  await withHarness(MULTI, async (harness) => {
    const res = await harness.get<{
      data: {
        role: string;
        cohorts: Array<{
          id: string;
          name: string;
          institution: string | null;
          academic_year: string | null;
          description: string | null;
          settings: unknown;
          created_at: string;
          updated_at: string;
          member_role: string;
        }>;
      };
    }>('/api/auth/whoami');

    assertStrict.equal(res.status, 200);
    const body = res.body.data;
    assertStrict.equal(body.role, 'teacher');

    // Three cohorts, each with its own role.
    assertStrict.equal(body.cohorts.length, 3);

    const byId = new Map(body.cohorts.map((c) => [c.id, c]));
    assertStrict.equal(byId.get(COHORT_ALPHA)?.member_role, 'teacher');
    assertStrict.equal(byId.get(COHORT_BETA)?.member_role, 'ta');
    assertStrict.equal(byId.get(COHORT_GAMMA)?.member_role, 'student');

    // The cohort columns are still there, unchanged.
    const alpha = byId.get(COHORT_ALPHA)!;
    assertStrict.equal(alpha.name, 'Cohort Alpha');
    assertStrict.equal(alpha.institution, 'Alpha Institute');
    assertStrict.equal(alpha.academic_year, '2026');
    assertStrict.equal(alpha.description, 'The first cohort.');
    assertStrict.ok(alpha.settings, 'the cohort settings are missing');
    assertStrict.ok(alpha.created_at, 'the cohort created_at is missing');
    assertStrict.ok(alpha.updated_at, 'the cohort updated_at is missing');
  });
});

test('F4-T11: the cohorts stay ordered by name', async () => {
  await withHarness(MULTI, async (harness) => {
    const res = await harness.get<{
      data: { cohorts: Array<{ name: string }> };
    }>('/api/auth/whoami');

    const names = res.body.data.cohorts.map((c) => c.name);
    assertStrict.deepEqual(names, ['Cohort Alpha', 'Cohort Beta', 'Cohort Gamma']);
  });
});

test('F4-T11: a user in one cohort gets that cohort with its role', async () => {
  await withHarness(SOLO, async (harness) => {
    const res = await harness.get<{
      data: {
        role: string;
        cohorts: Array<{ id: string; name: string; member_role: string }>;
      };
    }>('/api/auth/whoami');

    assertStrict.equal(res.status, 200);
    assertStrict.equal(res.body.data.role, 'student');
    assertStrict.equal(res.body.data.cohorts.length, 1);
    assertStrict.equal(res.body.data.cohorts[0].id, COHORT_ALPHA);
    assertStrict.equal(res.body.data.cohorts[0].member_role, 'student');
  });
});

test('F4-T11: the role is not a constant', async () => {
  // A guard against a "fix" that satisfies the count by returning one
  // hard-coded role for every cohort. The two users above are in the
  // same cohort with different roles.
  const solo = await withHarness(SOLO, async (harness) => {
    const res = await harness.get<{
      data: { cohorts: Array<{ member_role: string }> };
    }>('/api/auth/whoami');
    return res.body.data.cohorts[0].member_role;
  });

  const multi = await withHarness(MULTI, async (harness) => {
    const res = await harness.get<{
      data: { cohorts: Array<{ member_role: string }> };
    }>('/api/auth/whoami');
    return res.body.data.cohorts[0].member_role;
  });

  assertStrict.equal(solo, 'student');
  assertStrict.equal(multi, 'teacher');
});

// ---------------------------------------------------------------------------
// The other session routes.
//
// The defect was in all three session routes, not only in `whoami`. A
// count test that exercised only one of them would let the other two
// keep the per-cohort lookup.
// ---------------------------------------------------------------------------

test('F4-T11: the login route issues one cohort query', async () => {
  const queries = await authQueries();
  const harness = await startHarness({ caller: null, queries });
  try {
    const res = await harness.post<{
      data: { role: string; cohorts: Array<{ member_role: string }> };
    }>('/api/auth/login', {
      email: MULTI.email,
      password: 'correct horse battery',
    });

    assertStrict.equal(res.status, 200);
    assertStrict.equal(res.body.data.role, 'teacher');
    assertStrict.equal(res.body.data.cohorts.length, 3);

    const lookups = sessionLookupQueries(harness);
    assertStrict.equal(
      lookups.length,
      1,
      `the login route issued ${lookups.length} cohort lookups`
    );
    assertStrict.equal(
      harness.queries.filter((q) =>
        /FROM cohort_members WHERE cohort_id = \$1 AND user_id = \$2/i.test(q.text)
      ).length,
      0,
      'the login route still looks each membership up on its own'
    );
  } finally {
    await harness.close();
  }
});

test('F4-T11: the login route returns the same shape as the session route', async () => {
  const queries = await authQueries();
  const harness = await startHarness({ caller: null, queries });
  try {
    const res = await harness.post<{
      data: {
        user: { id: string; name: string; role: string };
        role: string;
        cohorts: Array<{
          id: string;
          name: string;
          institution: string | null;
          academic_year: string | null;
          description: string | null;
          settings: unknown;
          created_at: string;
          updated_at: string;
          member_role: string;
        }>;
      };
    }>('/api/auth/login', {
      email: MULTI.email,
      password: 'correct horse battery',
    });

    assertStrict.equal(res.status, 200);

    // The cohort columns and the role, exactly as `whoami` reports them.
    const alpha = res.body.data.cohorts.find((c) => c.id === COHORT_ALPHA)!;
    assertStrict.ok(alpha, 'the login route did not report Cohort Alpha');
    assertStrict.equal(alpha.name, 'Cohort Alpha');
    assertStrict.equal(alpha.institution, 'Alpha Institute');
    assertStrict.equal(alpha.academic_year, '2026');
    assertStrict.equal(alpha.description, 'The first cohort.');
    assertStrict.ok(alpha.settings);
    assertStrict.ok(alpha.created_at);
    assertStrict.ok(alpha.updated_at);
    assertStrict.equal(alpha.member_role, 'teacher');

    const beta = res.body.data.cohorts.find((c) => c.id === COHORT_BETA)!;
    assertStrict.equal(beta.member_role, 'ta');
    const gamma = res.body.data.cohorts.find((c) => c.id === COHORT_GAMMA)!;
    assertStrict.equal(gamma.member_role, 'student');
  } finally {
    await harness.close();
  }
});

test('F4-T11: the sign-up route issues one cohort query', async () => {
  // The sign-up route creates the user first. The rules answer the
  // inserts and the pre-check, and the cohort lookup is the one the
  // test counts.
  const queries: QueryAnswer[] = [
    {
      match: /SELECT id FROM users WHERE email = \$1/i,
      rows: [],
    },
    {
      match: /INSERT INTO users/i,
      rows: [
        {
          id: NEW_USER.id,
          email: NEW_USER.email,
          name: NEW_USER.name,
          role: 'student',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
    {
      match: /INSERT INTO user_preferences/i,
      rows: [],
    },
    ...sessionQueries(),
  ];

  const harness = await startHarness({ caller: null, queries });
  try {
    const res = await harness.post<{
      data: { role: string; cohorts: unknown[] };
    }>('/api/auth/sign-up', {
      name: NEW_USER.name,
      email: NEW_USER.email,
      password: 'correct horse battery',
    });

    assertStrict.equal(res.status, 200);
    assertStrict.equal(res.body.data.role, 'student');
    // Two cohorts, so a per-cohort lookup would have issued two extra
    // queries. The count is what proves the defect is gone.
    assertStrict.equal(res.body.data.cohorts.length, 2);

    const lookups = sessionLookupQueries(harness);
    assertStrict.equal(
      lookups.length,
      1,
      `the sign-up route issued ${lookups.length} cohort lookups`
    );
  } finally {
    await harness.close();
  }
});

test('F4-T11: the dev sign-in route issues one cohort query', async () => {
  // The dev persona route had the same shape, and forced every role to
  // 'student'. It is dev-only, so the route is not found when the dev
  // flag is off — the flag is turned on for this test.
  const previous = (config as { enableDevAuth?: boolean }).enableDevAuth;
  (config as { enableDevAuth?: boolean }).enableDevAuth = true;

  const queries: QueryAnswer[] = [
    {
      match: /SELECT \* FROM users WHERE email = \$1/i,
      rows: [
        {
          id: MULTI.id,
          email: MULTI.email,
          name: MULTI.name,
          role: 'teacher',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
    ...sessionQueries(),
  ];

  const harness = await startHarness({ caller: null, queries });
  try {
    const res = await harness.post<{
      data: { role: string; cohorts: Array<{ member_role: string }> };
    }>('/api/auth/sign-in', { email: MULTI.email });

    assertStrict.equal(res.status, 200);

    const lookups = sessionLookupQueries(harness);
    assertStrict.equal(
      lookups.length,
      1,
      `the dev sign-in route issued ${lookups.length} cohort lookups`
    );
  } finally {
    await harness.close();
    (config as { enableDevAuth?: boolean }).enableDevAuth = previous;
  }
});
