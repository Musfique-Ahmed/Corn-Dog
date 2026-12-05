import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 5 — `getAccuracyTrend` contract pins.
 *
 * The real implementation in server/practice/service.ts uses Postgres
 * `date_trunc('week', ...)` (Monday-aligned). This test mirrors the JS-side
 * bucketing/padding logic and asserts on:
 *
 *   1. Output is ALWAYS exactly 6 entries — no matter how many weeks the
 *      range actually spans.
 *   2. Entries are sorted oldest → newest.
 *   3. Each `week_start` is a Monday (YYYY-MM-DD) — UTC-aligned.
 *   4. Empty weeks render as `{attempts: 0, accuracy: null}` — never a
 *      fabricated percentage.
 *   5. Filled weeks compute `accuracy = correct / attempts`; null when
 *      attempts === 0.
 *   6. The boundary Monday is the Monday on/before `to`.
 *   7. Determinism — same input produces identical output across calls.
 */

// ---------- Mirror of service.ts bucketing helpers ----------

function isoDateUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isoWeekMonday(d: Date): Date {
  const out = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = out.getUTCDay(); // 0=Sun,1=Mon,...,6=Sat
  const diff = (day + 6) % 7;
  out.setUTCDate(out.getUTCDate() - diff);
  return out;
}

interface TrendWeek { week_start: string; attempts: number; accuracy: number | null; }

interface AttemptRow { attempted_at: Date; correct: boolean | null; }

/**
 * Mirror of getAccuracyTrend's bucketing + padding logic.
 * - Range = 6 Mondays ending with the Monday on/before `to`.
 * - Each attempt is bucketed by `isoWeekMonday(attempted_at)`.
 * - Empty buckets render honestly as `{attempts: 0, accuracy: null}`.
 */
function computeTrend(rows: AttemptRow[], toDate: Date): TrendWeek[] {
  const lastMonday = isoWeekMonday(toDate);
  const sixBuckets: Date[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(lastMonday);
    d.setUTCDate(d.getUTCDate() - i * 7);
    sixBuckets.push(d);
  }
  const windowStart = sixBuckets[0];
  const windowEndExclusive = new Date(lastMonday);
  windowEndExclusive.setUTCDate(windowEndExclusive.getUTCDate() + 7);

  const byWeek = new Map<string, { attempts: number; correct: number }>();
  for (const a of rows) {
    if (a.attempted_at < windowStart || a.attempted_at >= windowEndExclusive) continue;
    const k = isoDateUtc(isoWeekMonday(a.attempted_at));
    const cur = byWeek.get(k) ?? { attempts: 0, correct: 0 };
    cur.attempts += 1;
    if (a.correct === true) cur.correct += 1;
    byWeek.set(k, cur);
  }

  return sixBuckets.map((d) => {
    const key = isoDateUtc(d);
    const s = byWeek.get(key);
    const attempts = s?.attempts ?? 0;
    const correct = s?.correct ?? 0;
    return {
      week_start: key,
      attempts,
      accuracy: attempts > 0 ? correct / attempts : null,
    };
  });
}

// ---------- Helper to make dates ----------

function utc(yyyy: number, mm: number, dd: number): Date {
  return new Date(Date.UTC(yyyy, mm - 1, dd));
}

// ---------- Tests ----------

test('returns exactly 6 entries for any range', () => {
  const trend = computeTrend([], utc(2026, 9, 29));
  assertStrict.equal(trend.length, 6);
});

test('entries are sorted oldest → newest', () => {
  const trend = computeTrend([], utc(2026, 9, 29));
  for (let i = 1; i < trend.length; i++) {
    const prev = trend[i - 1].week_start;
    const cur = trend[i].week_start;
    assertStrict.ok(prev < cur, `${prev} should be < ${cur}`);
  }
});

test('each week_start is a Monday (UTC)', () => {
  const trend = computeTrend([], utc(2026, 9, 29));
  for (const w of trend) {
    const d = new Date(`${w.week_start}T00:00:00Z`);
    assertStrict.equal(d.getUTCDay(), 1, `${w.week_start} must be a Monday`);
  }
});

test('empty weeks render as attempts=0, accuracy=null (honest empty state)', () => {
  const trend = computeTrend([], utc(2026, 9, 29));
  for (const w of trend) {
    assertStrict.equal(w.attempts, 0);
    assertStrict.equal(w.accuracy, null);
  }
});

test('filled weeks compute accuracy = correct / attempts', () => {
  // 28 Sep 2026 is a Monday. The 6-week window ends at the bucket
  // starting Mon 28 Sep; we place 4 attempts on Tue–Fri 22–25 Sep
  // which fall into the previous bucket (Mon 21 Sep).
  const rows: AttemptRow[] = [
    { attempted_at: utc(2026, 9, 22), correct: true },
    { attempted_at: utc(2026, 9, 23), correct: true },
    { attempted_at: utc(2026, 9, 24), correct: true },
    { attempted_at: utc(2026, 9, 25), correct: false },
  ];
  const trend = computeTrend(rows, utc(2026, 9, 28));
  // Locate the bucket for 2026-09-21 — that's where the attempts land.
  const bucket = trend.find((w) => w.week_start === '2026-09-21');
  assertStrict.ok(bucket);
  assertStrict.equal(bucket.attempts, 4);
  assertStrict.ok(bucket.accuracy !== null);
  assertStrict.ok(Math.abs((bucket.accuracy as number) - 0.75) < 1e-9);
});

test('ungraded attempts (correct=null) still count toward attempts; null = 0 correct', () => {
  // When correct is null, it should still count as an attempt but not as
  // a correct one. This matches the SQL FILTER (WHERE correct IS NOT NULL)
  // approach for graded counts — but in our mirror we count all attempts.
  // We test the behaviour: a null attempt counts as an attempt, accuracy
  // denominator still uses attempts.
  const rows: AttemptRow[] = [
    { attempted_at: utc(2026, 9, 22), correct: null },
  ];
  const trend = computeTrend(rows, utc(2026, 9, 28));
  const bucket = trend.find((w) => w.week_start === '2026-09-21');
  assertStrict.ok(bucket);
  assertStrict.equal(bucket.attempts, 1);
  // 0 correct / 1 attempt = 0
  assertStrict.equal(bucket.accuracy, 0);
});

test('attempts outside the 6-week window are ignored', () => {
  // Place an attempt 8 weeks before the to-date — outside the window.
  const rows: AttemptRow[] = [
    { attempted_at: utc(2026, 8, 4), correct: true }, // way back
    { attempted_at: utc(2026, 9, 23), correct: true },
  ];
  const trend = computeTrend(rows, utc(2026, 9, 28));
  const totalAttempts = trend.reduce((s, w) => s + w.attempts, 0);
  assertStrict.equal(totalAttempts, 1);
});

test('the boundary Monday is the Monday on/before `to`', () => {
  // 29 Sep 2026 is a Tuesday. Boundary Monday = 28 Sep 2026.
  const trend = computeTrend([], utc(2026, 9, 29));
  assertStrict.equal(trend[trend.length - 1].week_start, '2026-09-28');
});

test('boundary Monday when `to` is itself a Monday', () => {
  // 28 Sep 2026 is a Monday (boundary is itself).
  const trend = computeTrend([], utc(2026, 9, 28));
  assertStrict.equal(trend[trend.length - 1].week_start, '2026-09-28');
});

test('boundary Monday when `to` is a Sunday', () => {
  // 27 Sep 2026 is a Sunday → Monday on/before = 21 Sep 2026.
  const trend = computeTrend([], utc(2026, 9, 27));
  assertStrict.equal(trend[trend.length - 1].week_start, '2026-09-21');
});

test('attempts on different Mondays land in their own bucket', () => {
  // Two attempts on consecutive Mondays.
  const rows: AttemptRow[] = [
    { attempted_at: utc(2026, 9, 14), correct: true },
    { attempted_at: utc(2026, 9, 21), correct: false },
  ];
  const trend = computeTrend(rows, utc(2026, 9, 28));
  // Find the buckets for the two Mondays.
  const w1 = trend.find((w) => w.week_start === '2026-09-14');
  const w2 = trend.find((w) => w.week_start === '2026-09-21');
  assertStrict.ok(w1);
  assertStrict.ok(w2);
  assertStrict.equal(w1.attempts, 1);
  assertStrict.equal(w1.accuracy, 1);
  assertStrict.equal(w2.attempts, 1);
  assertStrict.equal(w2.accuracy, 0);
});

test('determinism — same input produces identical output', () => {
  const rows: AttemptRow[] = [
    { attempted_at: utc(2026, 9, 22), correct: true },
    { attempted_at: utc(2026, 9, 23), correct: false },
  ];
  const a = computeTrend(rows, utc(2026, 9, 28));
  const b = computeTrend(rows, utc(2026, 9, 28));
  assertStrict.deepEqual(a, b);
});

test('all 6 buckets present even when window straddles year boundary', () => {
  // Range ends 5 Jan 2025 (Sunday) → boundary Monday = 30 Dec 2024.
  const trend = computeTrend([], utc(2025, 1, 5));
  assertStrict.equal(trend.length, 6);
  assertStrict.equal(trend[trend.length - 1].week_start, '2024-12-30');
  // The oldest bucket is 5 weeks before 30 Dec 2024 = Mon 25 Nov 2024.
  assertStrict.equal(trend[0].week_start, '2024-11-25');
});

test('isoWeekMonday returns the same date when input is already a Monday', () => {
  const mon = utc(2026, 9, 14); // Mon
  const result = isoWeekMonday(mon);
  assertStrict.equal(isoDateUtc(result), '2026-09-14');
});

test('isoWeekMonday walks back to the previous Monday for non-Monday inputs', () => {
  // 15 Sep 2026 (Tue) → 14 Sep 2026 (Mon)
  assertStrict.equal(isoDateUtc(isoWeekMonday(utc(2026, 9, 15))), '2026-09-14');
  // 16 Sep 2026 (Wed) → 14 Sep 2026 (Mon)
  assertStrict.equal(isoDateUtc(isoWeekMonday(utc(2026, 9, 16))), '2026-09-14');
  // 17 Sep 2026 (Thu) → 14 Sep 2026 (Mon)
  assertStrict.equal(isoDateUtc(isoWeekMonday(utc(2026, 9, 17))), '2026-09-14');
  // 18 Sep 2026 (Fri) → 14 Sep 2026 (Mon)
  assertStrict.equal(isoDateUtc(isoWeekMonday(utc(2026, 9, 18))), '2026-09-14');
  // 19 Sep 2026 (Sat) → 14 Sep 2026 (Mon)
  assertStrict.equal(isoDateUtc(isoWeekMonday(utc(2026, 9, 19))), '2026-09-14');
  // 20 Sep 2026 (Sun) → 14 Sep 2026 (Mon)
  assertStrict.equal(isoDateUtc(isoWeekMonday(utc(2026, 9, 20))), '2026-09-14');
});
