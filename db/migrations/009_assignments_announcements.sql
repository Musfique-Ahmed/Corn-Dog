-- Phase 6 — Assignments, announcements, and the practice_questions FK.
--
-- assignments: a teacher issues a question targeted at a cohort or at
--   individual students. The actual `practice_questions` row is shared
--   across cohort-targeted recipients; per-student attempts are
--   differentiated by `practice_attempts.user_id`.
--
-- announcements: a teacher posts a message to a cohort. Read state is
--   tracked in announcement_reads so the bell can show an unread count.

-- practice_questions.assignment_id — added before assignments exists, FK
-- declared after the assignments table is created so the circular
-- dependency is broken cleanly.
ALTER TABLE practice_questions ADD COLUMN IF NOT EXISTS assignment_id UUID;

-- assignments
CREATE TABLE IF NOT EXISTS assignments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cohort_id       UUID NOT NULL REFERENCES cohorts(id) ON DELETE CASCADE,
  teacher_id      UUID NOT NULL REFERENCES users(id)   ON DELETE RESTRICT,
  title           TEXT NOT NULL,
  description     TEXT,
  topic           TEXT NOT NULL,
  difficulty      TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  question_type   TEXT NOT NULL CHECK (question_type IN ('sba', 'true_false', 'case_based', 'short_answer')),
  due_at          TIMESTAMPTZ,
  -- 'cohort' = every member sees it; 'individual' = only assignment_targets rows.
  target_kind     TEXT NOT NULL DEFAULT 'cohort' CHECK (target_kind IN ('cohort', 'individual')),
  practice_question_id UUID REFERENCES practice_questions(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'closed')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assignments_cohort_due ON assignments (cohort_id, due_at NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_assignments_teacher ON assignments (teacher_id, created_at DESC);

-- Deferred FK from practice_questions.assignment_id → assignments.id
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.table_constraints
                 WHERE constraint_name = 'fk_practice_questions_assignment') THEN
    ALTER TABLE practice_questions
      ADD CONSTRAINT fk_practice_questions_assignment
      FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE SET NULL;
  END IF;
END$$;

-- assignment_targets — per-student rows for individually targeted assignments.
CREATE TABLE IF NOT EXISTS assignment_targets (
  assignment_id UUID NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id    UUID NOT NULL REFERENCES users(id)       ON DELETE CASCADE,
  PRIMARY KEY (assignment_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_assignment_targets_student ON assignment_targets (student_id);

-- announcements
CREATE TABLE IF NOT EXISTS announcements (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cohort_id    UUID NOT NULL REFERENCES cohorts(id) ON DELETE CASCADE,
  teacher_id   UUID NOT NULL REFERENCES users(id)   ON DELETE RESTRICT,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_announcements_cohort_created
  ON announcements (cohort_id, created_at DESC);

-- announcement_reads — idempotent read receipts. The PRIMARY KEY doubles
-- as the deduplication guard: re-clicking a row can't insert twice.
CREATE TABLE IF NOT EXISTS announcement_reads (
  announcement_id UUID NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id)         ON DELETE CASCADE,
  read_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_announcement_reads_user ON announcement_reads (user_id, read_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'set_updated_at_assignments') THEN
    CREATE TRIGGER set_updated_at_assignments BEFORE UPDATE ON assignments
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END$$;

