-- Phase 6 — Roles + cohorts.
--
-- Adds the user `role` column (student | teacher | admin) and the cohorts
-- / cohort_members tables. The role column defaults to 'student' so legacy
-- rows keep working with no data migration.

-- users.role — flag-only. No UI exposes admin yet; seeded via seed.ts.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student'
    CHECK (role IN ('student', 'teacher', 'admin'));

-- cohorts — a class / cohort a teacher manages.
CREATE TABLE IF NOT EXISTS cohorts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,
  institution     TEXT,
  academic_year   TEXT,
  description     TEXT,
  -- Per-cohort privacy + at-risk + leaderboard settings. See
  -- shared/types.ts (CohortSettings) for the canonical shape.
  settings        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cohorts_name ON cohorts (name);

-- cohort_members — joins users to a cohort with a role within that cohort.
-- Membership + role in cohort_members is independent from the user's
-- global role: a 'teacher' user can still be a 'student' in some other
-- cohort. The idx_cohort_members_teacher partial index speeds up
-- "which teachers run this cohort?" lookups for authorization checks.
CREATE TABLE IF NOT EXISTS cohort_members (
  cohort_id   UUID NOT NULL REFERENCES cohorts(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'student'
    CHECK (role IN ('student', 'teacher', 'ta')),
  joined_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cohort_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_cohort_members_user ON cohort_members (user_id);
CREATE INDEX IF NOT EXISTS idx_cohort_members_teacher
  ON cohort_members (cohort_id) WHERE role IN ('teacher', 'ta');

-- Reuse the existing set_updated_at() trigger function from 001_init.sql.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'set_updated_at_cohorts') THEN
    CREATE TRIGGER set_updated_at_cohorts BEFORE UPDATE ON cohorts
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END$$;

