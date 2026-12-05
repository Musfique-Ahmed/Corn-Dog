-- Phase 7 — Per-student progress on assignments + resource scope.
--
-- Extends `assignments` with:
--   resource_ids[]  — which of the teacher's resources ground AI generation
--   generator_mode  — 'ai_generated' | 'mapped_exam'
--   exam_question_id — for mapped_exam, the source practice_questions row
--
-- Adds `assignment_progress`:
--   one row per (assignment, student), updated on every graded attempt.
--   started_at is set on first attempt; completed_at is set on first
--   graded attempt (idempotent — second graded attempt won't overwrite).

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS resource_ids UUID[] NOT NULL DEFAULT '{}'::uuid[];

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS generator_mode TEXT NOT NULL DEFAULT 'ai_generated'
    CHECK (generator_mode IN ('ai_generated', 'mapped_exam'));

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS exam_question_id UUID
    REFERENCES practice_questions(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS assignment_progress (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id   UUID NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id      UUID NOT NULL REFERENCES users(id)       ON DELETE CASCADE,
  started_at      TIMESTAMPTZ,
  completed_at    TIMESTAMPTZ,
  score           REAL,                       -- 0..1, NULL until graded
  attempt_count   INTEGER NOT NULL DEFAULT 0,
  best_score      REAL,
  last_attempt_id UUID REFERENCES practice_attempts(id) ON DELETE SET NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (assignment_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_assignment_progress_student
  ON assignment_progress (student_id, completed_at NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_assignment_progress_assignment
  ON assignment_progress (assignment_id);
CREATE INDEX IF NOT EXISTS idx_assignment_progress_open
  ON assignment_progress (assignment_id) WHERE completed_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'set_updated_at_assignment_progress') THEN
    CREATE TRIGGER set_updated_at_assignment_progress BEFORE UPDATE ON assignment_progress
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END$$;
