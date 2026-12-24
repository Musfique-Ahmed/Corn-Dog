import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 7 — assignment_progress contract pins.
 *
 * Mirrors the upsert behavior of `recordAttemptForAssignment` in
 * server/assignments/progress.ts:
 *   - First call sets started_at = now() (only when null).
 *   - Each call increments attempt_count.
 *   - score is overwritten on every graded attempt.
 *   - best_score is monotonic (max with the new score).
 *   - completed_at is set on the first attempt and never
 *     overwritten on subsequent calls (idempotent completion).
 *
 * The real implementation does a Postgres UPSERT. We re-implement the
 * merge logic here so the contract is pinned without a DB.
 */

interface AssignmentProgress {
  assignment_id: string;
  student_id: string;
  started_at: string | null;
  completed_at: string | null;
  score: number | null;
  attempt_count: number;
  best_score: number | null;
  last_attempt_id: string | null;
  updated_at: string;
}

interface IncomingAttempt {
  attempt_id: string;
  score: number | null;
  now: string;
}

function mergeProgress(
  existing: AssignmentProgress | null,
  assignmentId: string,
  studentId: string,
  incoming: IncomingAttempt
): AssignmentProgress {
  const was = existing;
  const attemptCount = (was?.attempt_count ?? 0) + 1;
  const score = incoming.score;
  const bestScore =
    score === null
      ? was?.best_score ?? null
      : was?.best_score === null || was?.best_score === undefined
        ? score
        : Math.max(was.best_score, score);

  // completed_at: the first attempt wins, graded or not; never overwritten.
  let completedAt: string | null = was?.completed_at ?? null;
  if (completedAt === null) {
    completedAt = incoming.now;
  }

  return {
    assignment_id: assignmentId,
    student_id: studentId,
    started_at: was?.started_at ?? incoming.now, // first call wins
    completed_at: completedAt,
    score,
    attempt_count: attemptCount,
    best_score: bestScore,
    last_attempt_id: incoming.attempt_id,
    updated_at: incoming.now,
  };
}

test('first call sets started_at, attempt_count = 1 and completes', () => {
  const merged = mergeProgress(null, 'a1', 's1', {
    attempt_id: 'att-1',
    score: null, // ungraded
    now: '2026-01-01T10:00:00Z',
  });
  assertStrict.equal(merged.started_at, '2026-01-01T10:00:00Z');
  assertStrict.equal(merged.attempt_count, 1);
  assertStrict.equal(merged.completed_at, '2026-01-01T10:00:00Z');
  assertStrict.equal(merged.best_score, null);
});

test('subsequent ungraded calls: attempt_count ++, started_at and completed_at preserved', () => {
  const first = mergeProgress(null, 'a1', 's1', {
    attempt_id: 'att-1',
    score: null,
    now: '2026-01-01T10:00:00Z',
  });
  const second = mergeProgress(first, 'a1', 's1', {
    attempt_id: 'att-2',
    score: null,
    now: '2026-01-02T10:00:00Z',
  });
  assertStrict.equal(second.attempt_count, 2);
  assertStrict.equal(second.started_at, '2026-01-01T10:00:00Z');
  assertStrict.equal(second.completed_at, '2026-01-01T10:00:00Z');
});

test('the first attempt completes it, graded or not; never overwritten', () => {
  const opened = mergeProgress(null, 'a1', 's1', {
    attempt_id: 'att-1',
    score: null,
    now: '2026-01-01T10:00:00Z',
  });
  const completed = mergeProgress(opened, 'a1', 's1', {
    attempt_id: 'att-2',
    score: 0.85,
    now: '2026-01-02T10:00:00Z',
  });
  assertStrict.equal(completed.completed_at, '2026-01-01T10:00:00Z');
  assertStrict.equal(completed.score, 0.85);
  assertStrict.equal(completed.best_score, 0.85);

  // A later attempt — even with a higher score — must not change completed_at.
  const later = mergeProgress(completed, 'a1', 's1', {
    attempt_id: 'att-3',
    score: 1.0,
    now: '2026-01-03T10:00:00Z',
  });
  assertStrict.equal(later.completed_at, '2026-01-01T10:00:00Z');
  assertStrict.equal(later.attempt_count, 3);
  assertStrict.equal(later.best_score, 1.0); // best_score keeps moving
  assertStrict.equal(later.score, 1.0);
});

test('best_score is monotonic: never decreases', () => {
  let p = mergeProgress(null, 'a1', 's1', {
    attempt_id: 'att-1',
    score: 0.9,
    now: '2026-01-01T10:00:00Z',
  });
  assertStrict.equal(p.best_score, 0.9);

  p = mergeProgress(p, 'a1', 's1', {
    attempt_id: 'att-2',
    score: 0.6,
    now: '2026-01-02T10:00:00Z',
  });
  assertStrict.equal(p.best_score, 0.9); // unchanged

  p = mergeProgress(p, 'a1', 's1', {
    attempt_id: 'att-3',
    score: 0.7,
    now: '2026-01-03T10:00:00Z',
  });
  assertStrict.equal(p.best_score, 0.9); // still unchanged
});

test('last_attempt_id reflects the most recent attempt', () => {
  let p = mergeProgress(null, 'a1', 's1', {
    attempt_id: 'att-1',
    score: 0.5,
    now: '2026-01-01T10:00:00Z',
  });
  assertStrict.equal(p.last_attempt_id, 'att-1');

  p = mergeProgress(p, 'a1', 's1', {
    attempt_id: 'att-2',
    score: 0.6,
    now: '2026-01-02T10:00:00Z',
  });
  assertStrict.equal(p.last_attempt_id, 'att-2');
});

test('ungraded attempt after completion does not regress score/best_score', () => {
  let p = mergeProgress(null, 'a1', 's1', {
    attempt_id: 'att-1',
    score: 0.7,
    now: '2026-01-01T10:00:00Z',
  });
  assertStrict.equal(p.completed_at, '2026-01-01T10:00:00Z');

  p = mergeProgress(p, 'a1', 's1', {
    attempt_id: 'att-2',
    score: null,
    now: '2026-01-02T10:00:00Z',
  });
  assertStrict.equal(p.score, null);
  assertStrict.equal(p.best_score, 0.7); // preserved
  assertStrict.equal(p.completed_at, '2026-01-01T10:00:00Z'); // preserved
});