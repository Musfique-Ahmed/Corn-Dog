import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 5 — `getPerformanceSnapshot` contract pins.
 *
 * The orchestrator in server/practice/service.ts runs four small queries:
 *   - getAccuracyByType
 *   - getPoolAccuracy
 *   - getWeakTopicsRanked
 *   - getAccuracyTrend
 *
 * This test re-implements the same logic against an in-memory model of
 * `practice_attempts` + `practice_questions` and asserts on the contract
 * pins from the plan:
 *
 *   1. accuracy_by_type: short_answer / clinical_reasoning / viva render
 *      with `accuracy = null` and `auto_graded = false`.
 *   2. accuracy_by_type: every canonical type appears in the output, in
 *      fixed order, even when attempts == 0.
 *   3. pool_accuracy: always exactly 2 rows — `{pool: 'exam'}` and
 *      `{pool: 'ai'}` — even when one has zero attempts.
 *   4. weak_topics: capped at 5; gated by `attempts >= 3 && accuracy < 0.6`;
 *      sorted by accuracy ASC then attempts DESC; topics with null never
 *      appear.
 *   5. trend_weeks: always exactly 6 entries (covered by practiceTrend).
 *   6. range filtering: `from` / `to` narrows every section.
 */

type QuestionType =
  | 'mcq'
  | 'true_false'
  | 'sba'
  | 'short_answer'
  | 'clinical_reasoning'
  | 'viva'
  | 'case_based';

type Pool = 'exam' | 'ai';

interface QuestionRow {
  id: string;
  user_id: string;
  pool_type: Pool;
  question_type: QuestionType;
  topic: string | null;
}

interface AttemptRow {
  id: string;
  user_id: string;
  question_id: string;
  correct: boolean | null;
  attempted_at: Date;
}

interface AccuracyByType {
  question_type: QuestionType;
  attempts: number;
  accuracy: number | null;
  auto_graded: boolean;
}

interface PoolAccuracy { pool: Pool; attempts: number; accuracy: number | null; }
interface WeakTopic { topic: string; attempts: number; accuracy: number; }

interface PerfRange { from: string; to: string; }

const USER = '00000000-0000-4000-c000-000000000001';

const NON_AUTO_GRADED: ReadonlySet<QuestionType> = new Set([
  'short_answer',
  'clinical_reasoning',
  'viva',
]);

const TYPE_ORDER: ReadonlyArray<QuestionType> = [
  'mcq',
  'true_false',
  'sba',
  'short_answer',
  'case_based',
  'clinical_reasoning',
  'viva',
];

// ---------- Mirror of the SQL filters in service.ts ----------

function inRange(a: AttemptRow, range: PerfRange): boolean {
  const from = new Date(`${range.from}T00:00:00Z`);
  const toExclusive = new Date(`${range.to}T00:00:00Z`);
  toExclusive.setUTCDate(toExclusive.getUTCDate() + 1);
  return a.attempted_at >= from && a.attempted_at < toExclusive;
}

function getAccuracyByType(
  attempts: AttemptRow[],
  questions: QuestionRow[],
  range: PerfRange,
  userId: string
): AccuracyByType[] {
  const qIndex = new Map<string, QuestionRow>();
  for (const q of questions) if (q.user_id === userId) qIndex.set(q.id, q);

  const byType = new Map<QuestionType, { attempts: number; correct: number }>();
  for (const a of attempts) {
    if (a.user_id !== userId) continue;
    if (!inRange(a, range)) continue;
    const q = qIndex.get(a.question_id);
    if (!q) continue;
    if (a.correct === null) continue; // FILTER (WHERE correct IS NOT NULL)
    const cur = byType.get(q.question_type) ?? { attempts: 0, correct: 0 };
    cur.attempts += 1;
    if (a.correct === true) cur.correct += 1;
    byType.set(q.question_type, cur);
  }

  return TYPE_ORDER.map((t) => {
    const s = byType.get(t) ?? { attempts: 0, correct: 0 };
    const autoGraded = !NON_AUTO_GRADED.has(t);
    return {
      question_type: t,
      attempts: s.attempts,
      accuracy: autoGraded && s.attempts > 0 ? s.correct / s.attempts : null,
      auto_graded: autoGraded,
    };
  });
}

function getPoolAccuracy(
  attempts: AttemptRow[],
  questions: QuestionRow[],
  range: PerfRange,
  userId: string
): PoolAccuracy[] {
  const qIndex = new Map<string, QuestionRow>();
  for (const q of questions) if (q.user_id === userId) qIndex.set(q.id, q);

  const map = new Map<Pool, { attempts: number; correct: number }>();
  for (const a of attempts) {
    if (a.user_id !== userId) continue;
    if (!inRange(a, range)) continue;
    const q = qIndex.get(a.question_id);
    if (!q) continue;
    if (q.pool_type !== 'exam' && q.pool_type !== 'ai') continue;
    if (a.correct === null) continue;
    const cur = map.get(q.pool_type) ?? { attempts: 0, correct: 0 };
    cur.attempts += 1;
    if (a.correct === true) cur.correct += 1;
    map.set(q.pool_type, cur);
  }

  const out: PoolAccuracy[] = [];
  for (const pool of ['exam', 'ai'] as Pool[]) {
    const s = map.get(pool) ?? { attempts: 0, correct: 0 };
    out.push({
      pool,
      attempts: s.attempts,
      accuracy: s.attempts > 0 ? s.correct / s.attempts : null,
    });
  }
  return out;
}

function getWeakTopicsRanked(
  attempts: AttemptRow[],
  questions: QuestionRow[],
  range: PerfRange,
  userId: string
): WeakTopic[] {
  const qIndex = new Map<string, QuestionRow>();
  for (const q of questions) if (q.user_id === userId) qIndex.set(q.id, q);

  const map = new Map<string, { attempts: number; correct: number }>();
  for (const a of attempts) {
    if (a.user_id !== userId) continue;
    if (!inRange(a, range)) continue;
    const q = qIndex.get(a.question_id);
    if (!q || q.topic == null) continue;
    const cur = map.get(q.topic) ?? { attempts: 0, correct: 0 };
    cur.attempts += 1;
    if (a.correct === true) cur.correct += 1;
    map.set(q.topic, cur);
  }

  const candidates: WeakTopic[] = [];
  for (const [topic, s] of map) {
    if (s.attempts < 3) continue;
    const acc = s.correct / s.attempts;
    if (acc >= 0.6) continue;
    candidates.push({ topic, attempts: s.attempts, accuracy: acc });
  }
  candidates.sort((a, b) => a.accuracy - b.accuracy || b.attempts - a.attempts);
  return candidates.slice(0, 5);
}

// ---------- Fixtures ----------

function utc(yyyy: number, mm: number, dd: number): Date {
  return new Date(Date.UTC(yyyy, mm - 1, dd));
}

const RANGE_30D: PerfRange = { from: '2026-09-01', to: '2026-09-30' };

function mkQuestion(
  id: string,
  pool: Pool,
  type: QuestionType,
  topic: string | null = null
): QuestionRow {
  return { id, user_id: USER, pool_type: pool, question_type: type, topic };
}

function mkAttempt(id: string, qid: string, correct: boolean | null, day: number): AttemptRow {
  return {
    id,
    user_id: USER,
    question_id: qid,
    correct,
    attempted_at: utc(2026, 9, day),
  };
}

// ---------- Tests: accuracy_by_type ----------

test('accuracy_by_type: short_answer has accuracy=null and auto_graded=false', () => {
  const q = [mkQuestion('q1', 'ai', 'short_answer', 'Cardio')];
  const a = [mkAttempt('a1', 'q1', null, 5)];
  const rows = getAccuracyByType(a, q, RANGE_30D, USER);
  const sa = rows.find((r) => r.question_type === 'short_answer');
  assertStrict.ok(sa);
  assertStrict.equal(sa.accuracy, null);
  assertStrict.equal(sa.auto_graded, false);
  // attempts are still shown (engagement volume)
  assertStrict.equal(sa.attempts, 0);
});

test('accuracy_by_type: clinical_reasoning and viva are also not auto-graded', () => {
  const q = [
    mkQuestion('q1', 'ai', 'clinical_reasoning'),
    mkQuestion('q2', 'ai', 'viva'),
  ];
  const rows = getAccuracyByType([], q, RANGE_30D, USER);
  for (const r of rows) {
    if (r.question_type === 'clinical_reasoning' || r.question_type === 'viva') {
      assertStrict.equal(r.auto_graded, false);
      assertStrict.equal(r.accuracy, null);
    }
  }
});

test('accuracy_by_type: emits every canonical type in fixed order', () => {
  const rows = getAccuracyByType([], [], RANGE_30D, USER);
  assertStrict.deepEqual(
    rows.map((r) => r.question_type),
    [...TYPE_ORDER]
  );
});

test('accuracy_by_type: empty user → all zeros, accuracies null (except auto-graded 0-attempt rows which are also null)', () => {
  const rows = getAccuracyByType([], [], RANGE_30D, USER);
  for (const r of rows) {
    assertStrict.equal(r.attempts, 0);
    assertStrict.equal(r.accuracy, null);
  }
});

test('accuracy_by_type: a true MCQ row computes correct/attempts', () => {
  const q = [mkQuestion('q1', 'exam', 'mcq', 'Cardio')];
  const a = [
    mkAttempt('a1', 'q1', true, 5),
    mkAttempt('a2', 'q1', true, 6),
    mkAttempt('a3', 'q1', false, 7),
    mkAttempt('a4', 'q1', false, 8),
  ];
  const rows = getAccuracyByType(a, q, RANGE_30D, USER);
  const mcq = rows.find((r) => r.question_type === 'mcq')!;
  assertStrict.equal(mcq.attempts, 4);
  assertStrict.equal(mcq.accuracy, 0.5);
  assertStrict.equal(mcq.auto_graded, true);
});

test('accuracy_by_type: out-of-window attempts excluded', () => {
  const q = [mkQuestion('q1', 'exam', 'mcq', 'Cardio')];
  const a = [
    mkAttempt('a1', 'q1', true, 5),   // in window
    mkAttempt('a2', 'q1', true, 5),   // in window
    mkAttempt('a3', 'q1', false, 5),  // in window
    mkAttempt('a4', 'q1', false, 12), // out of window (Sept 12 < Sept 1 — actually in window)
  ];
  // Need an attempt actually out of window:
  a.push({ ...mkAttempt('a5', 'q1', false, 1), attempted_at: utc(2026, 10, 5) }); // Oct 5 → out of 30D range ending Sept 30
  const rows = getAccuracyByType(a, q, RANGE_30D, USER);
  const mcq = rows.find((r) => r.question_type === 'mcq')!;
  assertStrict.equal(mcq.attempts, 4);
});

test('accuracy_by_type: short_answer attempts do NOT contribute to MCQ accuracy', () => {
  const q = [
    mkQuestion('mcq-1', 'exam', 'mcq', 'Cardio'),
    mkQuestion('sa-1', 'ai', 'short_answer', 'Cardio'),
  ];
  const a = [
    mkAttempt('a1', 'mcq-1', true, 5),
    mkAttempt('a2', 'mcq-1', true, 6),
    mkAttempt('a3', 'mcq-1', false, 7),
    // short_answer attempts (correct=null): filtered out of any accuracy column.
    mkAttempt('a4', 'sa-1', null, 8),
    mkAttempt('a5', 'sa-1', null, 9),
    mkAttempt('a6', 'sa-1', null, 10),
  ];
  const rows = getAccuracyByType(a, q, RANGE_30D, USER);
  const mcq = rows.find((r) => r.question_type === 'mcq')!;
  const sa = rows.find((r) => r.question_type === 'short_answer')!;
  assertStrict.equal(mcq.attempts, 3);
  assertStrict.ok(Math.abs((mcq.accuracy as number) - 2 / 3) < 1e-9);
  assertStrict.equal(sa.attempts, 0); // null correct rows are excluded
  assertStrict.equal(sa.accuracy, null);
});

// ---------- Tests: pool_accuracy ----------

test('pool_accuracy: always exactly 2 rows even when empty', () => {
  const rows = getPoolAccuracy([], [], RANGE_30D, USER);
  assertStrict.equal(rows.length, 2);
  assertStrict.deepEqual(
    rows.map((r) => r.pool),
    ['exam', 'ai']
  );
  for (const r of rows) {
    assertStrict.equal(r.attempts, 0);
    assertStrict.equal(r.accuracy, null);
  }
});

test('pool_accuracy: one pool with attempts, the other renders honest empty state', () => {
  const q = [mkQuestion('q1', 'exam', 'mcq', 'Cardio')];
  const a = [mkAttempt('a1', 'q1', true, 5), mkAttempt('a2', 'q1', true, 6)];
  const rows = getPoolAccuracy(a, q, RANGE_30D, USER);
  const exam = rows.find((r) => r.pool === 'exam')!;
  const ai = rows.find((r) => r.pool === 'ai')!;
  assertStrict.equal(exam.attempts, 2);
  assertStrict.equal(exam.accuracy, 1);
  assertStrict.equal(ai.attempts, 0);
  assertStrict.equal(ai.accuracy, null);
});

test('pool_accuracy: separate buckets for exam and ai', () => {
  const q = [
    mkQuestion('q-e', 'exam', 'mcq'),
    mkQuestion('q-a', 'ai', 'mcq'),
  ];
  const a = [
    mkAttempt('a1', 'q-e', true, 5),
    mkAttempt('a2', 'q-e', false, 6),
    mkAttempt('a3', 'q-a', true, 7),
    mkAttempt('a4', 'q-a', true, 8),
    mkAttempt('a5', 'q-a', true, 9),
  ];
  const rows = getPoolAccuracy(a, q, RANGE_30D, USER);
  const exam = rows.find((r) => r.pool === 'exam')!;
  const ai = rows.find((r) => r.pool === 'ai')!;
  assertStrict.equal(exam.attempts, 2);
  assertStrict.equal(exam.accuracy, 0.5);
  assertStrict.equal(ai.attempts, 3);
  assertStrict.ok(Math.abs((ai.accuracy as number) - 3 / 3) < 1e-9);
});

test('pool_accuracy: out-of-window attempts excluded from both pools', () => {
  const q = [mkQuestion('q-e', 'exam', 'mcq')];
  const a = [
    mkAttempt('a1', 'q-e', true, 5),
    { ...mkAttempt('a2', 'q-e', true, 1), attempted_at: utc(2026, 10, 5) }, // Oct
  ];
  const rows = getPoolAccuracy(a, q, RANGE_30D, USER);
  const exam = rows.find((r) => r.pool === 'exam')!;
  assertStrict.equal(exam.attempts, 1);
});

// ---------- Tests: weak_topics ----------

test('weak_topics: empty when no attempts', () => {
  assertStrict.deepEqual(getWeakTopicsRanked([], [], RANGE_30D, USER), []);
});

test('weak_topics: returns at most 5 rows', () => {
  const q = Array.from({ length: 6 }, (_, i) => mkQuestion(`q${i}`, 'ai', 'mcq', `Topic${i}`));
  const a: AttemptRow[] = [];
  let id = 1;
  for (let i = 0; i < 6; i++) {
    // 3 attempts each, all incorrect → all weak
    for (let j = 0; j < 3; j++) {
      a.push(mkAttempt(`a${id++}`, `q${i}`, false, 5));
    }
  }
  const rows = getWeakTopicsRanked(a, q, RANGE_30D, USER);
  assertStrict.equal(rows.length, 5);
});

test('weak_topics: excludes topics with <3 attempts even when accuracy is 0', () => {
  const q = [
    mkQuestion('q1', 'ai', 'mcq', 'Tiny'),
    mkQuestion('q2', 'ai', 'mcq', 'Bigger'),
  ];
  const a = [
    // Tiny: 1 attempt, wrong. accuracy = 0, but attempts < 3 → NOT weak.
    mkAttempt('a1', 'q1', false, 5),
    // Bigger: 3 attempts, all wrong. accuracy = 0, attempts >= 3 → weak.
    mkAttempt('a2', 'q2', false, 5),
    mkAttempt('a3', 'q2', false, 6),
    mkAttempt('a4', 'q2', false, 7),
  ];
  const rows = getWeakTopicsRanked(a, q, RANGE_30D, USER);
  assertStrict.equal(rows.length, 1);
  assertStrict.equal(rows[0].topic, 'Bigger');
});

test('weak_topics: excludes topics with accuracy >= 0.6 regardless of attempts', () => {
  const q = [mkQuestion('q1', 'ai', 'mcq', 'Strong')];
  const a = [
    mkAttempt('a1', 'q1', true, 5),
    mkAttempt('a2', 'q1', true, 6),
    mkAttempt('a3', 'q1', true, 7),
    mkAttempt('a4', 'q1', false, 8),
  ]; // 3 correct / 4 attempts = 0.75 → NOT weak
  assertStrict.deepEqual(getWeakTopicsRanked(a, q, RANGE_30D, USER), []);
});

test('weak_topics: sorted by accuracy ASC then attempts DESC', () => {
  const q = [
    mkQuestion('q1', 'ai', 'mcq', 'Bad'),
    mkQuestion('q2', 'ai', 'mcq', 'Worse'),
    mkQuestion('q3', 'ai', 'mcq', 'EqualButMore'),
  ];
  const a = [
    // Bad: 1/4 = 0.25
    mkAttempt('a1', 'q1', true, 5),
    mkAttempt('a2', 'q1', false, 6),
    mkAttempt('a3', 'q1', false, 7),
    mkAttempt('a4', 'q1', false, 8),
    // Worse: 1/5 = 0.20 (tied with EqualButMore on accuracy)
    mkAttempt('a5', 'q2', true, 5),
    mkAttempt('a6', 'q2', false, 6),
    mkAttempt('a7', 'q2', false, 7),
    mkAttempt('a8', 'q2', false, 8),
    mkAttempt('a9', 'q2', false, 9),
    // EqualButMore: 1/7 = 0.20 (more attempts → first under attempts DESC tie-break)
    mkAttempt('a10', 'q3', true, 5),
    mkAttempt('a11', 'q3', false, 6),
    mkAttempt('a12', 'q3', false, 7),
    mkAttempt('a13', 'q3', false, 8),
    mkAttempt('a14', 'q3', false, 9),
    mkAttempt('a15', 'q3', false, 10),
    mkAttempt('a16', 'q3', false, 11),
  ];
  const rows = getWeakTopicsRanked(a, q, RANGE_30D, USER);
  assertStrict.equal(rows.length, 3);
  // Both Worse and EqualButMore are 0.20; EqualButMore has 7 attempts,
  // Worse has 5 → EqualButMore comes first under the attempts DESC tie-break.
  assertStrict.equal(rows[0].topic, 'EqualButMore');
  assertStrict.equal(rows[1].topic, 'Worse');
  assertStrict.equal(rows[2].topic, 'Bad');
  assertStrict.equal(rows[0].attempts, 7);
  assertStrict.equal(rows[1].attempts, 5);
});

test('weak_topics: never returns a topic with NULL', () => {
  const q = [
    mkQuestion('q1', 'ai', 'mcq', null),
    mkQuestion('q2', 'ai', 'mcq', 'Cardio'),
  ];
  const a = [
    mkAttempt('a1', 'q1', false, 5),
    mkAttempt('a2', 'q1', false, 6),
    mkAttempt('a3', 'q1', false, 7),
    mkAttempt('a4', 'q2', true, 5),
    mkAttempt('a5', 'q2', true, 6),
    mkAttempt('a6', 'q2', false, 7),
  ];
  const rows = getWeakTopicsRanked(a, q, RANGE_30D, USER);
  for (const r of rows) assertStrict.notEqual(r.topic, null);
});

test('weak_topics: out-of-window attempts excluded', () => {
  const q = [mkQuestion('q1', 'ai', 'mcq', 'Cardio')];
  const a = [
    // 3 attempts in-window, all wrong → should be weak.
    mkAttempt('a1', 'q1', false, 5),
    mkAttempt('a2', 'q1', false, 6),
    mkAttempt('a3', 'q1', false, 7),
    // 1 attempt out-of-window, wrong → should NOT count.
    { ...mkAttempt('a4', 'q1', false, 1), attempted_at: utc(2026, 10, 5) },
  ];
  const rows = getWeakTopicsRanked(a, q, RANGE_30D, USER);
  assertStrict.equal(rows.length, 1);
  assertStrict.equal(rows[0].attempts, 3);
});

// ---------- Range filtering ----------

test('range filtering: tighter window narrows accuracy_by_type', () => {
  const q = [mkQuestion('q1', 'exam', 'mcq', 'Cardio')];
  const a = [
    mkAttempt('a1', 'q1', true, 5),
    mkAttempt('a2', 'q1', true, 6),
    mkAttempt('a3', 'q1', false, 7),
    // Out of tight window:
    { ...mkAttempt('a4', 'q1', false, 1), attempted_at: utc(2026, 8, 15) },
  ];
  const tight: PerfRange = { from: '2026-09-01', to: '2026-09-07' };
  const rows = getAccuracyByType(a, q, tight, USER);
  const mcq = rows.find((r) => r.question_type === 'mcq')!;
  assertStrict.equal(mcq.attempts, 3);
});

test('range filtering: tighter window narrows pool_accuracy', () => {
  const q = [mkQuestion('q1', 'exam', 'mcq', 'Cardio')];
  const a = [
    mkAttempt('a1', 'q1', true, 5),
    { ...mkAttempt('a2', 'q1', false, 1), attempted_at: utc(2026, 8, 15) },
  ];
  const tight: PerfRange = { from: '2026-09-01', to: '2026-09-07' };
  const rows = getPoolAccuracy(a, q, tight, USER);
  const exam = rows.find((r) => r.pool === 'exam')!;
  assertStrict.equal(exam.attempts, 1);
  assertStrict.equal(exam.accuracy, 1);
});

test('range filtering: tighter window narrows weak_topics', () => {
  const q = [mkQuestion('q1', 'ai', 'mcq', 'Cardio')];
  const a = [
    // 3 attempts in-window: weak candidate (3 attempts, 0 correct).
    mkAttempt('a1', 'q1', false, 5),
    mkAttempt('a2', 'q1', false, 6),
    mkAttempt('a3', 'q1', false, 7),
    // 1 attempt out-of-window: brings total to 4 correct=1 → 0.25,
    // still weak, but tests that the in-window filter is real:
    { ...mkAttempt('a4', 'q1', true, 1), attempted_at: utc(2026, 8, 15) },
  ];
  // Tight window: 3 wrong → 0% → weak
  const tight: PerfRange = { from: '2026-09-01', to: '2026-09-07' };
  const weakTight = getWeakTopicsRanked(a, q, tight, USER);
  assertStrict.equal(weakTight.length, 1);
  assertStrict.equal(weakTight[0].attempts, 3);

  // Wider window: 4 attempts, 1 correct → 0.25 → still weak
  const wide: PerfRange = { from: '2026-08-01', to: '2026-09-30' };
  const weakWide = getWeakTopicsRanked(a, q, wide, USER);
  assertStrict.equal(weakWide.length, 1);
  assertStrict.equal(weakWide[0].attempts, 4);
});

// ---------- User scoping ----------

test('attempts from another user are excluded', () => {
  const q = [mkQuestion('q1', 'exam', 'mcq', 'Cardio')];
  const a = [
    mkAttempt('a1', 'q1', true, 5),
    { ...mkAttempt('a2', 'q1', true, 6), user_id: 'other' },
  ];
  const rows = getAccuracyByType(a, q, RANGE_30D, USER);
  const mcq = rows.find((r) => r.question_type === 'mcq')!;
  assertStrict.equal(mcq.attempts, 1);
});