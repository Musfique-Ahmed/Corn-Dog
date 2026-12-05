-- Phase 6 — Private teacher notes + per-cohort at-risk alerts.
--
-- teacher_notes: a teacher's private notes about a student. The
--   `teacher_id <> student_id` CHECK is the last-line defense against
--   a teacher self-noting (the API also rejects this in code).
--
-- at_risk_alerts: idempotent UPSERT keyed on (cohort_id, student_id,
--   reason). A re-compute can re-flag the same student for the same
--   reason without producing duplicates.

CREATE TABLE IF NOT EXISTS teacher_notes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT no_self_note CHECK (teacher_id <> student_id)
);
CREATE INDEX IF NOT EXISTS idx_teacher_notes_student ON teacher_notes (student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_teacher_notes_teacher ON teacher_notes (teacher_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS at_risk_alerts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cohort_id     UUID NOT NULL REFERENCES cohorts(id) ON DELETE CASCADE,
  student_id    UUID NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  -- low_accuracy | low_engagement | high_ai_dependency | inactive
  reason        TEXT NOT NULL,
  metric_value  REAL,
  threshold     REAL,
  computed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at   TIMESTAMPTZ,
  UNIQUE (cohort_id, student_id, reason)
);
CREATE INDEX IF NOT EXISTS idx_at_risk_alerts_active
  ON at_risk_alerts (cohort_id) WHERE resolved_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'set_updated_at_teacher_notes') THEN
    CREATE TRIGGER set_updated_at_teacher_notes BEFORE UPDATE ON teacher_notes
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END$$;

