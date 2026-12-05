/**
 * Phase 8 — Leaderboard wire shapes.
 *
 * Kept in its own module so server + client can import without pulling the
 * whole `shared/types.ts` mega-file. The shapes mirror the server
 * response 1:1.
 */

/**
 * Ranking metric for `GET /api/cohorts/:id/leaderboard`. `weighted_score`
 * is the default — it combines accuracy + volume + streak with the formula
 * documented in `server/leaderboard/service.ts`. The other three are
 * single-signal views for power users.
 */
export type LeaderboardMetric =
  | 'weighted_score'
  | 'accuracy'
  | 'attempts'
  | 'streak_days';

/** A single row in a cohort leaderboard response. */
export interface LeaderboardEntry {
  rank: number;
  user_id: string;
  name: string | null;
  attempts: number;
  correct: number;
  /** Accuracy = correct / attempts, in [0, 1]. */
  accuracy: number;
  /** Consecutive practice days ending today/yesterday. */
  streak_days: number;
  /** Only populated when metric='weighted_score'. */
  weighted_score: number;
  /** ISO date string of the most recent practice day, or null. */
  last_practice_day: string | null;
}

/** Response shape of `GET /api/cohorts/:id/leaderboard`. */
export interface LeaderboardResult {
  cohort_id: string;
  window_days: number;
  metric: LeaderboardMetric;
  entries: LeaderboardEntry[];
}
