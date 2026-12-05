-- Phase 8 — leaderboard denormalization.
--
-- We do NOT cache leaderboard rows (they change every graded attempt).
-- Instead, we add an index on (user_id, attempted_at) on practice_attempts
-- when missing, so the cohort leaderboard query (GROUP BY user_id over the
-- last 30d) is fast even with cohorts of 30 students.

CREATE INDEX IF NOT EXISTS idx_practice_attempts_user_attempted
  ON practice_attempts (user_id, attempted_at DESC);

