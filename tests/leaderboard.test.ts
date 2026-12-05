import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 8 — leaderboard service contract pins.
 *
 * Mirrors `getLeaderboard` in server/leaderboard/service.ts so the
 * ranking, scoring, tie-breakers, and floor behaviour are pinned without
 * needing a live database.
 *
 * What we mirror:
 *   - Accuracy / streak / volume aggregation
 *   - Weighted score = 0.55 * acc_norm + 0.25 * vol_norm + 0.2 * streak_norm
 *   - Sort + tie-breakers (more attempts, more streak, then user_id asc)
 *   - Empty cohort → []
 *   - Below floor (<3 cohort attempts) → []
 *   - topN clamping
 *   - Metric selector switches the primary sort key
 */

interface AttemptRow {
  user_id: string;
  attempted_at: string; // ISO YYYY-MM-DD (we only care about the day)
  correct: boolean;
}

interface LeaderboardRow {
  user_id: string;
  attempts: number;
  correct: number;
  accuracy: number;
  streak_days: number;
  weighted_score: number;
  last_practice_day: string | null;
}

const WEIGHT_ACC = 0.55;
const WEIGHT_VOL = 0.25;
const WEIGHT_STR = 0.2;

function groupAttempts(rows: AttemptRow[]) {
  const byUser = new Map<string, AttemptRow[]>();
  for (const r of rows) {
    const arr = byUser.get(r.user_id) ?? [];
    arr.push(r);
    byUser.set(r.user_id, arr);
  }
  return byUser;
}

function day(iso: string): string {
  return iso.slice(0, 10);
}

function computeStreaks(attempts: AttemptRow[]): number {
  if (attempts.length === 0) return 0;
  const days = new Set(attempts.map((a) => day(a.attempted_at)));
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const todayIso = today.toISOString().slice(0, 10);
  const yesterday = new Date(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yIso = yesterday.toISOString().slice(0, 10);
  let cursor: Date;
  if (days.has(todayIso)) cursor = new Date(today);
  else if (days.has(yIso)) cursor = new Date(yesterday);
  else return 0;
  let streak = 0;
  while (true) {
    const iso = cursor.toISOString().slice(0, 10);
    if (!days.has(iso)) break;
    streak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}

interface ComputeOpts {
  topN: number;
  metric: 'weighted_score' | 'accuracy' | 'attempts' | 'streak_days';
}

function computeLeaderboard(
  cohortStudentIds: string[],
  attempts: AttemptRow[],
  opts: ComputeOpts
): LeaderboardRow[] {
  if (cohortStudentIds.length === 0) return [];
  const filtered = attempts.filter((a) => cohortStudentIds.includes(a.user_id));
  if (filtered.length < 3) return [];

  const grouped = groupAttempts(filtered);
  const perUser: LeaderboardRow[] = [];
  let maxAttempts = 0;
  let maxStreak = 0;
  for (const uid of cohortStudentIds) {
    const rows = grouped.get(uid) ?? [];
    if (rows.length === 0) continue;
    const correct = rows.filter((r) => r.correct).length;
    const attemptsN = rows.length;
    maxAttempts = Math.max(maxAttempts, attemptsN);
    const streak = computeStreaks(rows);
    maxStreak = Math.max(maxStreak, streak);
    const accuracy = attemptsN > 0 ? correct / attemptsN : 0;
    const lastDay = rows.reduce(
      (acc, r) => (day(r.attempted_at) > acc ? day(r.attempted_at) : acc),
      ''
    );
    perUser.push({
      user_id: uid,
      attempts: attemptsN,
      correct,
      accuracy,
      streak_days: streak,
      weighted_score: 0,
      last_practice_day: lastDay || null,
    });
  }
  if (perUser.length === 0) return [];
  const denomAtt = Math.max(maxAttempts, 1);
  const denomStr = Math.max(maxStreak, 1);
  for (const r of perUser) {
    r.weighted_score = round3(
      WEIGHT_ACC * r.accuracy + WEIGHT_VOL * (r.attempts / denomAtt) + WEIGHT_STR * (r.streak_days / denomStr)
    );
  }
  perUser.sort((a, b) => {
    const ak = primaryMetric(a, opts.metric);
    const bk = primaryMetric(b, opts.metric);
    if (bk !== ak) return bk - ak;
    if (b.attempts !== a.attempts) return b.attempts - a.attempts;
    if (b.streak_days !== a.streak_days) return b.streak_days - a.streak_days;
    return a.user_id.localeCompare(b.user_id);
  });
  return perUser.slice(0, opts.topN);
}

function primaryMetric(
  row: LeaderboardRow,
  metric: ComputeOpts['metric']
): number {
  switch (metric) {
    case 'accuracy':
      return row.accuracy;
    case 'attempts':
      return row.attempts;
    case 'streak_days':
      return row.streak_days;
    default:
      return row.weighted_score;
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('leaderboard: empty cohort returns []', () => {
  const out = computeLeaderboard([], [], { topN: 10, metric: 'weighted_score' });
  assertStrict.deepEqual(out, []);
});

test('leaderboard: below floor (<3 cohort attempts) returns []', () => {
  const out = computeLeaderboard(
    ['a', 'b'],
    [
      { user_id: 'a', attempted_at: '2026-01-01', correct: true },
      { user_id: 'a', attempted_at: '2026-01-01', correct: true },
    ],
    { topN: 10, metric: 'weighted_score' }
  );
  assertStrict.deepEqual(out, []);
});

test('leaderboard: orders by weighted score then tie-breakers', () => {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const d = (n: number) => {
    const x = new Date(today);
    x.setUTCDate(x.getUTCDate() - n);
    return x.toISOString();
  };
  // Alice: 10 attempts all correct today; high accuracy + volume + streak
  const alice = Array.from({ length: 10 }, () => ({
    user_id: 'alice',
    attempted_at: d(0),
    correct: true,
  }));
  // Bob: 5 attempts, 4 correct yesterday → accuracy 0.8, streak 1
  const bob = Array.from({ length: 5 }, (_, i) => ({
    user_id: 'bob',
    attempted_at: d(1),
    correct: i < 4,
  }));
  // Carol: 3 attempts all correct yesterday (streak breaks today)
  const carol = Array.from({ length: 3 }, () => ({
    user_id: 'carol',
    attempted_at: d(1),
    correct: true,
  }));

  const out = computeLeaderboard(['alice', 'bob', 'carol'], [...alice, ...bob, ...carol], {
    topN: 10,
    metric: 'weighted_score',
  });
  // alice: weighted_score = 0.55*1 + 0.25*1 + 0.2*1 = 1.0 (today streak)
  // bob: 0.55*0.8 + 0.25*0.5 + 0.2*(1/max_streak)
  // carol: 0.55*1 + 0.25*0.3 + 0.2*(1/max_streak)
  assertStrict.equal(out[0].user_id, 'alice');
  assertStrict.equal(out[0].weighted_score, 1.0);
  // carol beats bob on accuracy (1.0 > 0.8) — verify ordering
  const carolIdx = out.findIndex((r) => r.user_id === 'carol');
  const bobIdx = out.findIndex((r) => r.user_id === 'bob');
  assertStrict.ok(carolIdx < bobIdx, 'carol should outrank bob on accuracy');
});

test('leaderboard: metric=accuracy ignores volume', () => {
  const attempts: AttemptRow[] = [
    // low: 1/1 = 1.0
    { user_id: 'low', attempted_at: '2026-01-01', correct: true },
    // med: 2/5 = 0.4
    { user_id: 'med', attempted_at: '2026-01-01', correct: true },
    { user_id: 'med', attempted_at: '2026-01-01', correct: false },
    { user_id: 'med', attempted_at: '2026-01-01', correct: true },
    { user_id: 'med', attempted_at: '2026-01-01', correct: false },
    { user_id: 'med', attempted_at: '2026-01-01', correct: false },
    // high: 3/4 = 0.75
    { user_id: 'high', attempted_at: '2026-01-01', correct: true },
    { user_id: 'high', attempted_at: '2026-01-01', correct: true },
    { user_id: 'high', attempted_at: '2026-01-01', correct: true },
    { user_id: 'high', attempted_at: '2026-01-01', correct: false },
  ];
  const out = computeLeaderboard(['low', 'med', 'high'], attempts, {
    topN: 10,
    metric: 'accuracy',
  });
  // Strict ordering: low (1.0) > high (0.75) > med (0.4)
  assertStrict.equal(out[0].user_id, 'low');
  assertStrict.equal(out[1].user_id, 'high');
  assertStrict.equal(out[2].user_id, 'med');
});

test('leaderboard: topN truncates', () => {
  const attempts: AttemptRow[] = Array.from({ length: 5 }, (_, i) => ({
    user_id: `s${i}`,
    attempted_at: '2026-01-01',
    correct: true,
  }));
  const out = computeLeaderboard(['s0', 's1', 's2', 's3', 's4'], attempts, {
    topN: 3,
    metric: 'weighted_score',
  });
  assertStrict.equal(out.length, 3);
});

test('leaderboard: tie-breaker is attempts then streak then user_id asc', () => {
  // Three users tied on accuracy=1.0; verify ordering is stable + by user_id.
  const attempts: AttemptRow[] = [
    // charlie: 2 attempts both correct
    { user_id: 'charlie', attempted_at: '2026-01-01', correct: true },
    { user_id: 'charlie', attempted_at: '2026-01-01', correct: true },
    // alpha: 1 attempt correct
    { user_id: 'alpha', attempted_at: '2026-01-01', correct: true },
    // beta: 1 attempt correct
    { user_id: 'beta', attempted_at: '2026-01-01', correct: true },
  ];
  const out = computeLeaderboard(['alpha', 'beta', 'charlie'], attempts, {
    topN: 10,
    metric: 'accuracy',
  });
  // charlie has more attempts → first; alpha/beta tie on attempts, user_id asc → alpha then beta
  assertStrict.deepEqual(
    out.map((r) => r.user_id),
    ['charlie', 'alpha', 'beta']
  );
});

test('leaderboard: weighted_score formula is 0.55*a + 0.25*v + 0.2*s', () => {
  // Need >=3 cohort attempts so the floor doesn't trip.
  // alice: 3/3 correct (acc=1), 3 attempts (vol=3), streak=2
  // bob: 0/1 correct (acc=0), 1 attempt (vol=1), streak=0
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const d = (n: number) => {
    const x = new Date(today);
    x.setUTCDate(x.getUTCDate() - n);
    return x.toISOString();
  };
  const alice: AttemptRow[] = [
    { user_id: 'alice', attempted_at: d(0), correct: true },
    { user_id: 'alice', attempted_at: d(1), correct: true },
    { user_id: 'alice', attempted_at: d(1), correct: true },
  ];
  const bob: AttemptRow[] = [
    { user_id: 'bob', attempted_at: d(0), correct: false },
  ];
  const out = computeLeaderboard(['alice', 'bob'], [...alice, ...bob], {
    topN: 10,
    metric: 'weighted_score',
  });
  // alice: acc_norm=1.0, vol_norm=3/3=1.0, streak_norm=2/2=1.0 → 1.0
  // bob: acc_norm=0.0, vol_norm=1/3, streak_norm=0/2 → ~0.083
  assertStrict.equal(out[0].user_id, 'alice');
  assertStrict.equal(out[0].weighted_score, 1.0);
  assertStrict.ok(out[0].weighted_score > out[1].weighted_score);
});

test('leaderboard: streak counts only consecutive days ending today/yesterday', () => {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const d = (n: number) => {
    const x = new Date(today);
    x.setUTCDate(x.getUTCDate() - n);
    return x.toISOString();
  };
  // alice: today + yesterday + day-before-yesterday → streak 3
  const alice: AttemptRow[] = [
    { user_id: 'alice', attempted_at: d(0), correct: true },
    { user_id: 'alice', attempted_at: d(1), correct: true },
    { user_id: 'alice', attempted_at: d(2), correct: true },
    { user_id: 'alice', attempted_at: d(5), correct: true }, // breaks streak
  ];
  // bob: only today → streak 1
  const bob: AttemptRow[] = [{ user_id: 'bob', attempted_at: d(0), correct: true }];
  // carol: only 5 days ago → streak 0
  const carol: AttemptRow[] = [{ user_id: 'carol', attempted_at: d(5), correct: true }];
  const out = computeLeaderboard(['alice', 'bob', 'carol'], [...alice, ...bob, ...carol], {
    topN: 10,
    metric: 'streak_days',
  });
  assertStrict.deepEqual(
    out.map((r) => ({ u: r.user_id, s: r.streak_days })),
    [
      { u: 'alice', s: 3 },
      { u: 'bob', s: 1 },
      { u: 'carol', s: 0 },
    ]
  );
});

test('leaderboard: metric=attempts ranks by raw attempt count', () => {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const d = (n: number) => {
    const x = new Date(today);
    x.setUTCDate(x.getUTCDate() - n);
    return x.toISOString();
  };
  // alice 5 wrong, bob 2 correct
  const alice: AttemptRow[] = Array.from({ length: 5 }, () => ({
    user_id: 'alice',
    attempted_at: d(0),
    correct: false,
  }));
  const bob: AttemptRow[] = Array.from({ length: 2 }, () => ({
    user_id: 'bob',
    attempted_at: d(0),
    correct: true,
  }));
  const out = computeLeaderboard(['alice', 'bob'], [...alice, ...bob], {
    topN: 10,
    metric: 'attempts',
  });
  assertStrict.equal(out[0].user_id, 'alice');
  assertStrict.equal(out[1].user_id, 'bob');
});
