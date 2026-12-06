import { query } from '../db/pool';
import { getWeakTopicsRanked } from '../practice/service';
import { listResources } from '../resources/repository';
import type { Difficulty, QuestionType, RecommendedPractice } from '../../shared/types';
import { isoTimestamp } from '../utils/timestamps';

/**
 * Phase 7 — Recommended practice for a student (no teacher assigned).
 *
 * Three rules fire and dedupe by topic:
 *  1. weak_topic — any topic where the student has 3+ attempts and <60%
 *     accuracy over the last 30d. `based_on_attempts` = the count.
 *  2. recent_resources — for each of the student's top 5 most-recently
 *     ingested ready resources, surface one row per resource topic
 *     (or 'General' when the resource has no topic tag).
 *  3. spaced_repetition — any topic with >1 attempt in the last 7 days
 *     and no completion in the last 14 days.
 *
 * Returned in priority order: weak_topic first (highest learning value),
 * then recent_resources, then spaced_repetition. Capped at `limit`.
 */
export async function recommendForStudent(
  studentId: string,
  limit: number
): Promise<RecommendedPractice[]> {
  const cap = Math.min(Math.max(1, limit), 50);

  // Rule 1 — weak topics (Phase 5's existing helper).
  const weakTopics = await getWeakTopicsRanked(studentId, {
    from: daysAgoIso(29),
    to: todayIso(),
  }).catch(() => [] as Awaited<ReturnType<typeof getWeakTopicsRanked>>);

  // Rule 2 — recent resources.
  const resources = await listResources(studentId).catch(() => []);
  const recentReady = resources
    .filter((r) => r.status === 'ready')
    .sort((a, b) => {
      return sortKey(b).localeCompare(sortKey(a));
    })
    .slice(0, 5);

  // Rule 3 — spaced repetition (recent attempts, no completion in last 14d).
  const spacedRows = await query<{ topic: string | null; attempts: string; recent: string }>(
    `SELECT q.topic,
            COUNT(*)::text AS attempts,
            COUNT(*) FILTER (WHERE a.attempted_at >= now() - INTERVAL '7 days')::text AS recent
       FROM practice_attempts a
       JOIN practice_questions q ON q.id = a.question_id
      WHERE a.user_id = $1
        AND a.attempted_at >= now() - INTERVAL '14 days'
      GROUP BY q.topic
     HAVING COUNT(*) > 1
        AND COUNT(*) FILTER (WHERE a.attempted_at >= now() - INTERVAL '7 days') >= 1
        AND NOT EXISTS (
          SELECT 1 FROM practice_attempts a2
           WHERE a2.user_id = $1
             AND a2.question_id IN (
               SELECT id FROM practice_questions WHERE topic = q.topic AND user_id = $1
             )
             AND a2.attempted_at >= now() - INTERVAL '14 days'
             AND a2.correct = TRUE
        )`,
    [studentId]
  ).catch(() => [] as Array<{ topic: string | null; attempts: string; recent: string }>);

  const out: RecommendedPractice[] = [];
  const seen = new Set<string>();

  for (const w of weakTopics) {
    const key = `weak:${w.topic}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      topic: w.topic,
      reason: 'weak_topic',
      suggested_question_type: 'sba',
      suggested_difficulty: inferDifficulty(w.accuracy),
      based_on_attempts: w.attempts,
    });
  }

  for (const r of recentReady) {
    const topic = (r as { topic?: string | null }).topic ?? 'General';
    const key = `recent:${topic}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      topic,
      reason: 'recent_resources',
      suggested_question_type: 'short_answer',
      suggested_difficulty: 'medium',
      based_on_attempts: 0,
    });
  }

  for (const s of spacedRows) {
    if (!s.topic) continue;
    const key = `spaced:${s.topic}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      topic: s.topic,
      reason: 'spaced_repetition',
      suggested_question_type: 'sba',
      suggested_difficulty: 'medium',
      based_on_attempts: Number(s.attempts ?? 0),
    });
  }

  return out.slice(0, cap);
}

function inferDifficulty(accuracy: number | null): Difficulty {
  if (accuracy === null) return 'medium';
  if (accuracy < 0.5) return 'easy';
  if (accuracy > 0.8) return 'hard';
  return 'medium';
}

/**
 * The timestamp a resource is ordered by, as a comparable string.
 *
 * `pg` parses a `timestamptz` column into a JavaScript `Date`, so the
 * value behind `uploaded_at` / `updated_at` is a `Date` and not the
 * `string` the shared `Resource` type declares. Calling `localeCompare`
 * on that `Date` threw `bd.localeCompare is not a function`, and the
 * whole route answered 500 for any student who owned a ready resource.
 *
 * The conversion itself lives in `server/utils/timestamps.ts`, which
 * every caller shares.
 */
function sortKey(resource: {
  uploaded_at?: string | Date | null;
  updated_at?: string | Date | null;
}): string {
  return isoTimestamp(resource.uploaded_at ?? resource.updated_at);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}
function daysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

void ({} as QuestionType); // keep import for potential future use