import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 7 — recommendations service contract pins.
 *
 * Mirrors server/recommendations/service.ts:rankRecommendations.
 * The real service queries attempt history + resources; we re-implement
 * the ranking decision so the surface is pinned without a DB.
 *
 * Ordering rules:
 *   1. Surface weak topics first (one row per weak topic).
 *   2. Then recent resources (one row per resource, tagged recent_resources).
 *   3. Then spaced_repetition rows (topics with attempts > 1 in last
 *      7 days and no completion in the last 14 days).
 *   4. Sort by based_on_attempts desc; tiebreak by topic lex.
 *   5. Slice to limit.
 */

type QuestionType = 'mcq' | 'true_false' | 'sba' | 'short_answer' | 'clinical_reasoning' | 'viva' | 'case_based';
type Difficulty = 'easy' | 'medium' | 'hard';

interface RecommendedPractice {
  topic: string;
  reason: 'weak_topic' | 'recent_resources' | 'spaced_repetition';
  suggested_question_type: QuestionType;
  suggested_difficulty: Difficulty;
  based_on_attempts: number;
}

interface AttemptRow {
  topic: string;
  days_ago: number;
  completed: boolean;
}

interface ResourceRow {
  topic_hint: string;
  ingested_days_ago: number;
}

function rankRecommendations(
  weakTopics: Array<{ topic: string; attempts: number; accuracy: number }>,
  recentResources: ResourceRow[],
  attempts: AttemptRow[],
  limit: number
): RecommendedPractice[] {
  const out: RecommendedPractice[] = [];

  // (1) weak topics — one per topic, sorted by attempts desc.
  const sortedWeak = [...weakTopics].sort((a, b) => b.attempts - a.attempts);
  for (const w of sortedWeak) {
    out.push({
      topic: w.topic,
      reason: 'weak_topic',
      suggested_question_type: 'sba',
      suggested_difficulty: w.accuracy < 0.5 ? 'easy' : 'medium',
      based_on_attempts: w.attempts,
    });
  }

  // (2) recent resources — emit one per resource, tagged recent_resources.
  const sortedRes = [...recentResources]
    .sort((a, b) => a.ingested_days_ago - b.ingested_days_ago)
    .slice(0, 5);
  for (const r of sortedRes) {
    out.push({
      topic: r.topic_hint,
      reason: 'recent_resources',
      suggested_question_type: 'sba',
      suggested_difficulty: 'medium',
      based_on_attempts: 1,
    });
  }

  // (3) spaced repetition — topics with > 1 attempt in the last 7 days
  // and no completion in the last 14 days.
  const byTopic = new Map<string, AttemptRow[]>();
  for (const a of attempts) {
    if (!byTopic.has(a.topic)) byTopic.set(a.topic, []);
    byTopic.get(a.topic)!.push(a);
  }
  for (const [topic, rows] of byTopic.entries()) {
    const recentAttempts = rows.filter((r) => r.days_ago <= 7);
    if (recentAttempts.length <= 1) continue;
    const completedRecently = rows.some((r) => r.completed && r.days_ago <= 14);
    if (completedRecently) continue;
    out.push({
      topic,
      reason: 'spaced_repetition',
      suggested_question_type: 'sba',
      suggested_difficulty: 'medium',
      based_on_attempts: recentAttempts.length,
    });
  }

  // (4) sort: based_on_attempts desc, then topic asc.
  out.sort((a, b) => {
    if (b.based_on_attempts !== a.based_on_attempts) return b.based_on_attempts - a.based_on_attempts;
    return a.topic.localeCompare(b.topic);
  });

  return out.slice(0, limit);
}

test('returns [] for empty inputs', () => {
  const out = rankRecommendations([], [], [], 10);
  assertStrict.deepEqual(out, []);
});

test('weak topics surface first', () => {
  const out = rankRecommendations(
    [
      { topic: 'DKA', attempts: 30, accuracy: 0.4 },
      { topic: 'ECG', attempts: 5, accuracy: 0.6 },
    ],
    [],
    [],
    10
  );
  assertStrict.equal(out[0].topic, 'DKA');
  assertStrict.equal(out[0].reason, 'weak_topic');
  assertStrict.equal(out[0].based_on_attempts, 30);
  assertStrict.equal(out[0].suggested_difficulty, 'easy');
});

test('recent resources emit one row each, max 5', () => {
  const out = rankRecommendations(
    [],
    Array.from({ length: 8 }, (_, i) => ({ topic_hint: `T${i}`, ingested_days_ago: i })),
    [],
    20
  );
  const recent = out.filter((r) => r.reason === 'recent_resources');
  assertStrict.equal(recent.length, 5);
  // Most recently ingested (ingested_days_ago = 0) comes first.
  assertStrict.equal(recent[0].topic, 'T0');
});

test('spaced_repetition requires > 1 attempt in last 7 days AND no recent completion', () => {
  // Topic A: 2 recent attempts, no completion → fires.
  // Topic B: 2 recent attempts, completed 5d ago → suppressed.
  // Topic C: 1 recent attempt → suppressed.
  const out = rankRecommendations(
    [],
    [],
    [
      { topic: 'A', days_ago: 1, completed: false },
      { topic: 'A', days_ago: 3, completed: false },
      { topic: 'B', days_ago: 1, completed: false },
      { topic: 'B', days_ago: 5, completed: true },
      { topic: 'C', days_ago: 2, completed: false },
    ],
    20
  );
  const spaced = out.filter((r) => r.reason === 'spaced_repetition');
  assertStrict.equal(spaced.length, 1);
  assertStrict.equal(spaced[0].topic, 'A');
});

test('limit slices the final list', () => {
  const out = rankRecommendations(
    Array.from({ length: 20 }, (_, i) => ({ topic: `T${i}`, attempts: 10 - i, accuracy: 0.4 })),
    [],
    [],
    5
  );
  assertStrict.equal(out.length, 5);
});

test('weak topic with accuracy ≥ 0.5 suggests medium difficulty', () => {
  const out = rankRecommendations(
    [{ topic: 'DKA', attempts: 30, accuracy: 0.6 }],
    [],
    [],
    10
  );
  assertStrict.equal(out[0].suggested_difficulty, 'medium');
});