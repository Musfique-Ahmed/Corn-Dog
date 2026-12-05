-- TrustCal AI — Practice question pools (Phase 4)
-- Exam questions (verified history) + AI-generated questions, kept in the same
-- `practice_questions` table behind a `pool_type` discriminator.
--
-- Adds:
--   * practice_questions.pool_type          — 'exam' | 'ai'
--   * practice_questions.subtopic           — optional finer-grained label
--   * practice_questions.exam_years         — INTEGER[] (only for exam rows)
--   * practice_questions.frequency          — exam appearances (only for exam)
--   * practice_questions.probability        — derived (years/years_represented)
--   * practice_questions.importance         — derived (freq × recency)
--   * practice_questions.most_recent_year   — recency anchor for importance
--   * practice_questions.why_this_matters   — AI provenance (only for ai rows)
--   * practice_question_resources           — M:N join (mirrors chat_resources)
--   * practice_attempts denorm columns      — pool_type / topic / difficulty / type
--
-- Backward-compatible: existing rows get pool_type='ai'; legacy types
-- (clinical_reasoning / viva) are mapped at read time to the new taxonomy
-- (case_based / short_answer) so no row gets dropped or rewritten here.

-- ---------------------------------------------------------------------------
-- 1) Pool discriminator + widened question_type taxonomy
-- ---------------------------------------------------------------------------
ALTER TABLE practice_questions
  ADD COLUMN IF NOT EXISTS pool_type TEXT NOT NULL DEFAULT 'ai'
    CHECK (pool_type IN ('exam','ai'));

ALTER TABLE practice_questions
  ADD COLUMN IF NOT EXISTS subtopic TEXT;

ALTER TABLE practice_questions DROP CONSTRAINT IF EXISTS practice_questions_question_type_check;
ALTER TABLE practice_questions
  ADD CONSTRAINT practice_questions_question_type_check
    CHECK (question_type IN ('mcq','true_false','sba','short_answer','case_based'));

-- ---------------------------------------------------------------------------
-- 2) Exam statistics (NULL/0 for AI rows)
-- ---------------------------------------------------------------------------
ALTER TABLE practice_questions
  ADD COLUMN IF NOT EXISTS exam_years INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE practice_questions
  ADD COLUMN IF NOT EXISTS frequency INTEGER NOT NULL DEFAULT 0;
ALTER TABLE practice_questions
  ADD COLUMN IF NOT EXISTS probability REAL NOT NULL DEFAULT 0;
ALTER TABLE practice_questions
  ADD COLUMN IF NOT EXISTS importance REAL NOT NULL DEFAULT 0;
ALTER TABLE practice_questions
  ADD COLUMN IF NOT EXISTS most_recent_year INTEGER;

-- ---------------------------------------------------------------------------
-- 3) AI provenance (NULL for exam rows)
-- ---------------------------------------------------------------------------
ALTER TABLE practice_questions
  ADD COLUMN IF NOT EXISTS why_this_matters TEXT;

-- ---------------------------------------------------------------------------
-- 4) Indexes for the new filter + sort surfaces
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_practice_pool_type
  ON practice_questions(user_id, pool_type);
CREATE INDEX IF NOT EXISTS idx_practice_difficulty
  ON practice_questions(user_id, difficulty);
CREATE INDEX IF NOT EXISTS idx_practice_importance
  ON practice_questions(user_id, importance DESC);
CREATE INDEX IF NOT EXISTS idx_practice_probability
  ON practice_questions(user_id, probability DESC);
CREATE INDEX IF NOT EXISTS idx_practice_most_recent
  ON practice_questions(user_id, most_recent_year DESC);

-- ---------------------------------------------------------------------------
-- 5) M:N join: questions <-> resources (mirrors chat_resources)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS practice_question_resources (
  question_id UUID NOT NULL REFERENCES practice_questions(id) ON DELETE CASCADE,
  resource_id UUID NOT NULL REFERENCES resources(id)       ON DELETE CASCADE,
  PRIMARY KEY (question_id, resource_id)
);
CREATE INDEX IF NOT EXISTS idx_pqr_resource
  ON practice_question_resources(resource_id);

-- ---------------------------------------------------------------------------
-- 6) Denormalized attempt columns for fast pool/type/topic analytics
-- ---------------------------------------------------------------------------
ALTER TABLE practice_attempts
  ADD COLUMN IF NOT EXISTS pool_type TEXT;
ALTER TABLE practice_attempts
  ADD COLUMN IF NOT EXISTS question_topic TEXT;
ALTER TABLE practice_attempts
  ADD COLUMN IF NOT EXISTS question_difficulty TEXT;
ALTER TABLE practice_attempts
  ADD COLUMN IF NOT EXISTS question_question_type TEXT;

CREATE INDEX IF NOT EXISTS idx_attempts_pool
  ON practice_attempts(user_id, pool_type);
