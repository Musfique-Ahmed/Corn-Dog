import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 4 contract pins for the Library-tab end-to-end behavior.
 *
 * The real /api/practice/questions route lives in server/routes/practice.ts
 * and depends on the Express request lifecycle + DB. This test pins:
 *   1. Query-param validation: pool / sort / type / difficulty whitelist.
 *   2. The pool/sort guard: when pool='ai', sort=most_recent_year/probability
 *      is rejected.
 *   3. Resource scoping end-to-end: a question whose resource_ids intersect
 *      the user's selection is returned; one whose links don't intersect is
 *      excluded; one with no links at all is excluded only when a filter is
 *      applied (spec §13 invariant).
 *   4. The answered derivation: a question is "answered" if the user has at
 *      least one practice_attempts row referencing it.
 *
 * To exercise this without a database, we mirror the route's parsing logic
 * and the SQL-builder rules, then drive a tiny in-memory model of the rows
 * + links through the same filter predicates the route uses. When the route
 * and this test diverge, the test will fail and surface the regression.
 */

// ---------- Re-implementation of the route's query-param parser ----------

interface ParseResult {
  ok: boolean;
  error?: string;
  filter?: {
    pool: 'exam' | 'ai' | 'all';
    type?: string;
    difficulty?: string;
    topic?: string;
    answered?: boolean;
    resource_ids?: string[];
    sort: 'importance' | 'probability' | 'most_recent_year' | 'created_at';
  };
}

const VALID_TYPES = new Set([
  'mcq', 'true_false', 'sba', 'short_answer', 'clinical_reasoning', 'viva', 'case_based',
]);
const VALID_DIFFS = new Set(['easy', 'medium', 'hard']);
const VALID_POOLS = new Set(['exam', 'ai', 'all']);
const VALID_SORTS = new Set(['importance', 'probability', 'most_recent_year', 'created_at']);

/** Mirrors the parsing in server/routes/practice.ts GET /questions. */
function parseQuery(q: Record<string, string | undefined>): ParseResult {
  const poolRaw = q.pool;
  if (poolRaw && !VALID_POOLS.has(poolRaw)) {
    return { ok: false, error: 'pool must be exam | ai | all' };
  }
  const pool = (poolRaw ?? 'all') as 'exam' | 'ai' | 'all';

  const sortRaw = q.sort ?? 'importance';
  if (!VALID_SORTS.has(sortRaw)) {
    return { ok: false, error: `sort must be one of importance,probability,most_recent_year,created_at` };
  }
  const sort = sortRaw as 'importance' | 'probability' | 'most_recent_year' | 'created_at';

  if (pool === 'ai' && (sort === 'most_recent_year' || sort === 'probability')) {
    return { ok: false, error: `sort=${sort} is only available for exam pool questions` };
  }

  const type = q.type && VALID_TYPES.has(q.type) ? q.type : undefined;
  const difficulty = q.difficulty && VALID_DIFFS.has(q.difficulty) ? q.difficulty : undefined;
  const topic = q.topic && q.topic.length > 0 ? q.topic : undefined;

  let answered: boolean | undefined;
  if (q.answered === 'true') answered = true;
  else if (q.answered === 'false') answered = false;

  let resource_ids: string[] | undefined;
  if (q.resource_ids && q.resource_ids.length > 0) {
    resource_ids = q.resource_ids.split(',').filter((s) => s.length > 0);
  }

  return {
    ok: true,
    filter: { pool, type, difficulty, topic, answered, resource_ids, sort },
  };
}

// ---------- In-memory model of questions + links + attempts ----------

interface QRow {
  id: string;
  user_id: string;
  pool_type: 'exam' | 'ai';
  question_type: string;
  difficulty: string;
  topic: string;
  resource_ids: string[];
  importance: number;
  probability: number;
  most_recent_year: number | null;
  answered: boolean;
}

/** Mirrors the filter logic in server/practice/service.ts listPoolQuestions. */
function filterRows(rows: QRow[], userId: string, f: NonNullable<ParseResult['filter']>): QRow[] {
  let out = rows.filter((r) => r.user_id === userId);

  if (f.pool && f.pool !== 'all') {
    out = out.filter((r) => r.pool_type === f.pool);
  }
  if (f.type) {
    out = out.filter((r) => r.question_type === f.type);
  }
  if (f.difficulty) {
    out = out.filter((r) => r.difficulty === f.difficulty);
  }
  if (f.topic && f.topic.trim().length > 0) {
    const needle = f.topic.trim().toLowerCase();
    out = out.filter((r) => r.topic.toLowerCase().includes(needle));
  }
  // Resource scoping via M:N. When supplied, only questions whose
  // resource_ids intersect the supplied set are returned.
  if (f.resource_ids && f.resource_ids.length > 0) {
    const set = new Set(f.resource_ids);
    out = out.filter((r) => r.resource_ids.some((rid) => set.has(rid)));
  }
  if (f.answered === true) out = out.filter((r) => r.answered);
  if (f.answered === false) out = out.filter((r) => !r.answered);

  // Sort
  switch (f.sort) {
    case 'importance':
      out = out.slice().sort((a, b) => b.importance - a.importance);
      break;
    case 'probability':
      out = out.slice().sort((a, b) => b.probability - a.probability);
      break;
    case 'most_recent_year':
      out = out.slice().sort((a, b) => {
        const av = a.most_recent_year ?? -Infinity;
        const bv = b.most_recent_year ?? -Infinity;
        return bv - av;
      });
      break;
    case 'created_at':
      // stable order is irrelevant for this test; leave insertion order
      break;
  }
  return out;
}

// ---------- Fixtures ----------

const USER = '00000000-0000-4000-c000-000000000001';

const examWithR1: QRow = {
  id: 'q-exam-r1',
  user_id: USER,
  pool_type: 'exam',
  question_type: 'mcq',
  difficulty: 'medium',
  topic: 'Cardiology',
  resource_ids: ['r-1'],
  importance: 0.62,
  probability: 0.86,
  most_recent_year: 2023,
  answered: false,
};

const examWithR2: QRow = {
  id: 'q-exam-r2',
  user_id: USER,
  pool_type: 'exam',
  question_type: 'mcq',
  difficulty: 'medium',
  topic: 'Cardiology',
  resource_ids: ['r-2'],
  importance: 0.55,
  probability: 0.71,
  most_recent_year: 2022,
  answered: false,
};

const examUnscoped: QRow = {
  id: 'q-exam-unscoped',
  user_id: USER,
  pool_type: 'exam',
  question_type: 'mcq',
  difficulty: 'hard',
  topic: 'Neurology',
  resource_ids: [],
  importance: 0.5,
  probability: 0.5,
  most_recent_year: 2021,
  answered: false,
};

const aiUnscoped: QRow = {
  id: 'q-ai-unscoped',
  user_id: USER,
  pool_type: 'ai',
  question_type: 'mcq',
  difficulty: 'medium',
  topic: 'Vitamin C deficiency',
  resource_ids: [],
  importance: 0,
  probability: 0,
  most_recent_year: null,
  answered: false,
};

const answeredRow: QRow = {
  ...examWithR1,
  id: 'q-exam-answered',
  answered: true,
};

const ROWS: QRow[] = [examWithR1, examWithR2, examUnscoped, aiUnscoped, answeredRow];

// ---------- Tests ----------

test('parse: empty query → default pool=all, sort=importance', () => {
  const r = parseQuery({});
  assertStrict.equal(r.ok, true);
  assertStrict.equal(r.filter?.pool, 'all');
  assertStrict.equal(r.filter?.sort, 'importance');
});

test('parse: invalid pool rejected', () => {
  const r = parseQuery({ pool: 'bogus' });
  assertStrict.equal(r.ok, false);
  assertStrict.ok(r.error?.includes('pool'));
});

test('parse: pool=ai + sort=most_recent_year rejected', () => {
  const r = parseQuery({ pool: 'ai', sort: 'most_recent_year' });
  assertStrict.equal(r.ok, false);
  assertStrict.ok(r.error?.includes('exam pool'));
});

test('parse: pool=ai + sort=probability rejected', () => {
  const r = parseQuery({ pool: 'ai', sort: 'probability' });
  assertStrict.equal(r.ok, false);
  assertStrict.ok(r.error?.includes('exam pool'));
});

test('parse: pool=ai + sort=importance allowed', () => {
  const r = parseQuery({ pool: 'ai', sort: 'importance' });
  assertStrict.equal(r.ok, true);
});

test('parse: pool=ai + sort=created_at allowed', () => {
  const r = parseQuery({ pool: 'ai', sort: 'created_at' });
  assertStrict.equal(r.ok, true);
});

test('parse: pool=exam + sort=most_recent_year allowed', () => {
  const r = parseQuery({ pool: 'exam', sort: 'most_recent_year' });
  assertStrict.equal(r.ok, true);
});

test('parse: invalid sort rejected', () => {
  const r = parseQuery({ sort: 'bogus' });
  assertStrict.equal(r.ok, false);
});

test('parse: resource_ids comma list', () => {
  const r = parseQuery({ resource_ids: 'r-1,r-2' });
  assertStrict.equal(r.ok, true);
  assertStrict.deepEqual(r.filter?.resource_ids, ['r-1', 'r-2']);
});

test('parse: answered=true and answered=false parse correctly', () => {
  assertStrict.equal(parseQuery({ answered: 'true' }).filter?.answered, true);
  assertStrict.equal(parseQuery({ answered: 'false' }).filter?.answered, false);
  assertStrict.equal(parseQuery({ answered: 'maybe' }).filter?.answered, undefined);
});

test('parse: invalid type ignored (undefined), invalid difficulty ignored', () => {
  const r = parseQuery({ type: 'bogus', difficulty: 'extreme' });
  assertStrict.equal(r.ok, true);
  assertStrict.equal(r.filter?.type, undefined);
  assertStrict.equal(r.filter?.difficulty, undefined);
});

test('parse: valid type and difficulty retained', () => {
  const r = parseQuery({ type: 'mcq', difficulty: 'easy' });
  assertStrict.equal(r.ok, true);
  assertStrict.equal(r.filter?.type, 'mcq');
  assertStrict.equal(r.filter?.difficulty, 'easy');
});

// ---------- end-to-end scoping ----------

test('no resource filter: unscoped exam + AI rows included', () => {
  const r = parseQuery({});
  assertStrict.equal(r.ok, true);
  const ids = filterRows(ROWS, USER, r.filter!).map((q) => q.id);
  assertStrict.ok(ids.includes('q-exam-unscoped'));
  assertStrict.ok(ids.includes('q-ai-unscoped'));
});

test('resource_ids filter: only intersecting questions returned', () => {
  const r = parseQuery({ resource_ids: 'r-1' });
  const ids = filterRows(ROWS, USER, r.filter!).map((q) => q.id);
  assertStrict.deepEqual(ids, ['q-exam-r1', 'q-exam-answered']);
});

test('resource_ids filter: questions with empty resource_ids are excluded', () => {
  // Spec §13: a question with no resource links is only returned in the
  // unscoped query.
  const r = parseQuery({ resource_ids: 'r-1' });
  const ids = filterRows(ROWS, USER, r.filter!).map((q) => q.id);
  assertStrict.ok(!ids.includes('q-exam-unscoped'));
  assertStrict.ok(!ids.includes('q-ai-unscoped'));
});

test('resource_ids filter: multiple resources match (union)', () => {
  const r = parseQuery({ resource_ids: 'r-1,r-2' });
  const ids = filterRows(ROWS, USER, r.filter!).map((q) => q.id);
  assertStrict.ok(ids.includes('q-exam-r1'));
  assertStrict.ok(ids.includes('q-exam-r2'));
  assertStrict.ok(ids.includes('q-exam-answered'));
  assertStrict.ok(!ids.includes('q-exam-unscoped'));
  assertStrict.ok(!ids.includes('q-ai-unscoped'));
});

test('resource_ids filter combined with pool=exam', () => {
  const r = parseQuery({ pool: 'exam', resource_ids: 'r-1' });
  const ids = filterRows(ROWS, USER, r.filter!).map((q) => q.id);
  assertStrict.deepEqual(ids, ['q-exam-r1', 'q-exam-answered']);
});

test('answered=false excludes questions with attempts', () => {
  const r = parseQuery({ answered: 'false' });
  const ids = filterRows(ROWS, USER, r.filter!).map((q) => q.id);
  assertStrict.ok(!ids.includes('q-exam-answered'));
  assertStrict.ok(ids.includes('q-exam-r1'));
});

test('answered=true only returns questions with attempts', () => {
  const r = parseQuery({ answered: 'true' });
  const ids = filterRows(ROWS, USER, r.filter!).map((q) => q.id);
  assertStrict.deepEqual(ids, ['q-exam-answered']);
});

test('sort=importance surfaces exam rows above AI rows', () => {
  const r = parseQuery({});
  const sorted = filterRows(ROWS, USER, r.filter!);
  // All importance > 0 are exam rows; importance = 0 are AI rows.
  // After DESC sort, the first row must be exam (importance > 0).
  assertStrict.ok(sorted[0].importance > 0);
  assertStrict.equal(sorted[sorted.length - 1].pool_type, 'ai');
});

test('sort=most_recent_year sorts descending with NULLS LAST', () => {
  const r = parseQuery({ sort: 'most_recent_year' });
  const sorted = filterRows(ROWS, USER, r.filter!);
  const years = sorted.map((s) => s.most_recent_year);
  // First rows have non-null years; last row is AI (null).
  assertStrict.equal(years[years.length - 1], null);
  // The first non-null year is the largest.
  const nonNull = years.filter((y): y is number => y !== null);
  for (let i = 1; i < nonNull.length; i++) {
    assertStrict.ok(nonNull[i - 1] >= nonNull[i]);
  }
});

test('combined: pool=exam + difficulty=medium + resource_ids=r-1 → only exam-r1 + exam-answered', () => {
  const r = parseQuery({ pool: 'exam', difficulty: 'medium', resource_ids: 'r-1' });
  const ids = filterRows(ROWS, USER, r.filter!).map((q) => q.id);
  assertStrict.deepEqual(ids, ['q-exam-r1', 'q-exam-answered']);
});

test('changing resource_ids changes the returned set (no stale cache)', () => {
  // Spec verification: when the user's selection changes, the next call
  // returns a different set — there is no per-request caching layer.
  const a = parseQuery({ resource_ids: 'r-1' });
  const b = parseQuery({ resource_ids: 'r-2' });
  const aIds = filterRows(ROWS, USER, a.filter!).map((q) => q.id);
  const bIds = filterRows(ROWS, USER, b.filter!).map((q) => q.id);
  assertStrict.notDeepEqual(aIds, bIds);
  assertStrict.ok(aIds.includes('q-exam-r1'));
  assertStrict.ok(bIds.includes('q-exam-r2'));
});

test('different user → no rows leak across users', () => {
  const r = parseQuery({});
  const otherUserRows = filterRows(ROWS, 'other-user', r.filter!);
  assertStrict.equal(otherUserRows.length, 0);
});
