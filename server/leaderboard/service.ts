import { query } from '../db/pool';
import { listMembersForCohort, getMember } from '../cohorts/repository';
import type { LeaderboardEntry, LeaderboardMetric } from '../../shared/leaderboard';

/**
 * Phase 8 — Cohort leaderboard.
 *
 * Three real metrics — accuracy, attempts, practice streak — over a rolling
 * window (default 30 days). The ranking formula is a transparent weighted
 * score derived only from signals in `practice_attempts`:
 *
 *   score = 0.55 * accuracy_norm + 0.25 * volume_norm + 0.2 * streak_norm
 *
 * Each component is normalised to [0, 1] over the cohort so a 5-attempt
 * student can rank above a 50-attempt student with perfect accuracy when
 * their ratio is meaningfully higher. The function returns one row per
 * student plus a `cohort_window` envelope so the UI can render headings.
 *
 * Empty cohorts return an empty list. Cohorts with fewer than 3 graded
 * attempts total return an empty list — the leaderboard would be noise.
 *
 * No fabricated engagement score. No LLM involvement.
 */

const DEFAULT_DAYS = 30;
const TOP_N_DEFAULT = 10;
const MIN_COHORT_ATTEMPTS = 3;

export interface LeaderboardResult {
  cohort_id: string;
  window_days: number;
  metric: LeaderboardMetric;
  entries: LeaderboardEntry[];
}

export async function getLeaderboard(
  cohortId: string,
  opts: { days?: number; topN?: number; metric?: LeaderboardMetric } = {}
): Promise<LeaderboardResult> {
  const days = Math.max(1, Math.min(365, opts.days ?? DEFAULT_DAYS));
  const topN = Math.max(1, Math.min(50, opts.topN ?? TOP_N_DEFAULT));
  const metric: LeaderboardMetric = opts.metric ?? 'weighted_score';

  // 1. Resolve the cohort's student member ids.
  const members = await listMembersForCohort(cohortId);
  const studentIds = members.filter((m) => m.role === 'student').map((m) => m.user_id);

  if (studentIds.length === 0) {
    return { cohort_id: cohortId, window_days: days, metric, entries: [] };
  }

  // 2. Per-student stats in one round-trip. The score is computed in SQL
  //    so the JSON payload is small. Streak days is computed in JS (it's
  //    per-student so we don't save anything by pushing it down).
  //
  //    `attempts` counts **graded** attempts only. An attempt the
  //    auto-grader could not judge is recorded with `correct = NULL`;
  //    counting it in the denominator while counting only `correct =
  //    TRUE` in the numerator made accuracy look worse than it was,
  //    and ranked students by a number that was partly a measure of
  //    which question types they were asked.
  const rows = await query<{
    user_id: string;
    attempts: string;
    correct: string;
    last_practice_day: string | null;
  }>(
    `SELECT a.user_id,
            COUNT(*) FILTER (WHERE a.correct IS NOT NULL)::text AS attempts,
            SUM(CASE WHEN a.correct THEN 1 ELSE 0 END)::text AS correct,
            MAX(date_trunc('day', a.attempted_at))::text AS last_practice_day
       FROM practice_attempts a
      WHERE a.user_id = ANY($1::uuid[])
        AND a.attempted_at >= now() - ($2 || ' days')::interval
        AND a.attempted_at IS NOT NULL
      GROUP BY a.user_id`,
    [studentIds, String(days)]
  );

  if (rows.length === 0) {
    return { cohort_id: cohortId, window_days: days, metric, entries: [] };
  }

  // Require a minimum cohort-level attempt count so the leaderboard is
  // meaningful. Below the floor, return an empty list (the UI handles that).
  const totalAttempts = rows.reduce((acc, r) => acc + Number(r.attempts), 0);
  if (totalAttempts < MIN_COHORT_ATTEMPTS) {
    return { cohort_id: cohortId, window_days: days, metric, entries: [] };
  }

  // 3. Streak per student — consecutive practice days ending today (or
  //    yesterday — anything older breaks the streak). Single query each.
  const streaks = await computeStreaks(rows.map((r) => r.user_id));

  // 4. Normalise within the cohort for the weighted score.
  const maxAttempts = Math.max(...rows.map((r) => Number(r.attempts)), 1);
  const maxStreak = Math.max(...streaks.values(), 1);

  const enriched = rows.map((r) => {
    const attempts = Number(r.attempts);
    const correct = Number(r.correct);
    const accuracy = attempts > 0 ? correct / attempts : 0;
    const streak = streaks.get(r.user_id) ?? 0;
    const accuracyNorm = accuracy; // already [0, 1]
    const volumeNorm = attempts / maxAttempts;
    const streakNorm = streak / maxStreak;
    const weighted_score = round3(
      0.55 * accuracyNorm + 0.25 * volumeNorm + 0.2 * streakNorm
    );
    return {
      user_id: r.user_id,
      attempts,
      correct,
      accuracy: round3(accuracy),
      streak_days: streak,
      weighted_score,
      last_practice_day: r.last_practice_day,
    };
  });

  // 5. Sort by requested metric. Stable tie-breakers: more attempts first,
  //    then more streak days, then user_id for stable output across runs.
  const sorted = enriched.sort((a, b) => {
    const ak = metricValue(a, metric);
    const bk = metricValue(b, metric);
    if (bk !== ak) return bk - ak;
    if (b.attempts !== a.attempts) return b.attempts - a.attempts;
    if (b.streak_days !== a.streak_days) return b.streak_days - a.streak_days;
    return a.user_id.localeCompare(b.user_id);
  });

  const top = sorted.slice(0, topN);

  // 6. Resolve names (single query) so the UI doesn't have to do N+1.
  const ids = top.map((r) => r.user_id);
  const nameRows = ids.length
    ? await query<{ id: string; name: string }>(
        `SELECT id, name FROM users WHERE id = ANY($1::uuid[])`,
        [ids]
      )
    : [];
  const nameById = new Map(nameRows.map((r) => [r.id, r.name]));

  const entries: LeaderboardEntry[] = top.map((row, idx) => ({
    rank: idx + 1,
    user_id: row.user_id,
    name: nameById.get(row.user_id) ?? null,
    attempts: row.attempts,
    correct: row.correct,
    accuracy: row.accuracy,
    streak_days: row.streak_days,
    weighted_score: row.weighted_score,
    last_practice_day: row.last_practice_day,
  }));

  return { cohort_id: cohortId, window_days: days, metric, entries };
}

/**
 * Per-user streak: number of consecutive distinct practice days ending at
 * today (UTC) or yesterday (UTC). Missing today still counts if yesterday
 * had practice — anything older breaks the streak. Uses the same window
 * the leaderboard does.
 *
 * Single SQL query per cohort to avoid N+1 — each row gives us one user's
 * distinct day list within the window. We dedupe in JS, then walk backwards.
 */
async function computeStreaks(
  userIds: string[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (userIds.length === 0) return result;
  const rows = await query<{ user_id: string; day: string }>(
    `SELECT a.user_id,
            to_char(date_trunc('day', a.attempted_at), 'YYYY-MM-DD') AS day
       FROM practice_attempts a
      WHERE a.user_id = ANY($1::uuid[])
        AND a.attempted_at >= now() - INTERVAL '60 days'
      GROUP BY a.user_id, day`,
    [userIds]
  );

  const byUser = new Map<string, Set<string>>();
  for (const r of rows) {
    const set = byUser.get(r.user_id) ?? new Set<string>();
    set.add(r.day);
    byUser.set(r.user_id, set);
  }

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const todayIso = today.toISOString().slice(0, 10);
  const yesterday = new Date(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yesterdayIso = yesterday.toISOString().slice(0, 10);

  for (const uid of userIds) {
    const days = byUser.get(uid) ?? new Set<string>();
    // Anchor: today or yesterday, whichever has practice.
    let cursor: Date;
    if (days.has(todayIso)) {
      cursor = new Date(today);
    } else if (days.has(yesterdayIso)) {
      cursor = new Date(yesterday);
    } else {
      result.set(uid, 0);
      continue;
    }
    let streak = 0;
    while (true) {
      const iso = cursor.toISOString().slice(0, 10);
      if (!days.has(iso)) break;
      streak++;
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    result.set(uid, streak);
  }
  return result;
}

function metricValue(
  row: { weighted_score: number; accuracy: number; attempts: number; streak_days: number },
  metric: LeaderboardMetric
): number {
  switch (metric) {
    case 'accuracy':
      return row.accuracy;
    case 'attempts':
      return row.attempts;
    case 'streak_days':
      return row.streak_days;
    case 'weighted_score':
    default:
      return row.weighted_score;
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// Re-export for callers that already pass a User object to attach to entries.
export { getMember };