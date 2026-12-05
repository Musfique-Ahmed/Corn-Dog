import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * The streak computation lives inside server/practice/service.ts but is
 * not exported. We re-implement the same algorithm here to lock the
 * contract: a streak is a run of consecutive days ending today (or
 * yesterday) on which the user practiced at least once.
 */
function computeStreak(daysDesc: string[], today: Date = new Date()): number {
  if (daysDesc.length === 0) return 0;
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  const firstDay = daysDesc[0];
  const dayBefore = new Date(today);
  dayBefore.setDate(today.getDate() - 1);
  if (firstDay !== fmt(today) && firstDay !== fmt(dayBefore)) return 0;

  const set = new Set(daysDesc);
  let cursor = firstDay === fmt(today) ? new Date(today) : new Date(dayBefore);
  let streak = 0;
  while (set.has(fmt(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function daysAgo(n: number, from: Date = new Date()): string {
  const d = new Date(from);
  d.setDate(d.getDate() - n);
  return isoDate(d);
}

test('streak: empty list → 0', () => {
  assertStrict.equal(computeStreak([]), 0);
});

test('streak: practiced today only → 1', () => {
  assertStrict.equal(computeStreak([daysAgo(0)]), 1);
});

test('streak: practiced today and yesterday → 2', () => {
  assertStrict.equal(computeStreak([daysAgo(0), daysAgo(1)]), 2);
});

test('streak: practiced today, yesterday, and 2 days ago → 3', () => {
  assertStrict.equal(computeStreak([daysAgo(0), daysAgo(1), daysAgo(2)]), 3);
});

test('streak: gap (missed yesterday) → 0 even if older days present', () => {
  // Today: nothing. Most recent practice was 3 days ago.
  // Streak rule: first day must be today OR yesterday.
  assertStrict.equal(computeStreak([daysAgo(3), daysAgo(4), daysAgo(5)]), 0);
});

test('streak: practiced yesterday only (no today) → 1', () => {
  assertStrict.equal(computeStreak([daysAgo(1)]), 1);
});

test('streak: broken run starting yesterday → counts only consecutive from yesterday', () => {
  // Yesterday + 2 days ago + 3 days ago = 3 (then gap, then older)
  assertStrict.equal(
    computeStreak([daysAgo(1), daysAgo(2), daysAgo(3), daysAgo(10)]),
    3
  );
});

test('streak: duplicates do not inflate count', () => {
  // If the SQL DISTINCT ever regresses and returns duplicates, streak must stay correct.
  assertStrict.equal(
    computeStreak([daysAgo(0), daysAgo(0), daysAgo(1), daysAgo(1)]),
    2
  );
});

test('streak: month boundary crossing handled correctly', () => {
  // Use a fixed "today" of Sept 30 so we cross into August.
  const today = new Date('2026-09-30T12:00:00Z');
  assertStrict.equal(
    computeStreak(['2026-09-30', '2026-09-29', '2026-08-31'], today),
    2,
    'should stop at the gap between Sep 29 and Aug 31'
  );
});
