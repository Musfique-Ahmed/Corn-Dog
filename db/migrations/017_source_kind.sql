-- 017_source_kind.sql
--
-- F4-T4 — the source attribution records whether the material it
-- points at was quoted or paraphrased.
--
-- The evidence chip in the client has always been able to say
-- "Direct quote", "Paraphrase", "Synthesis" or "Secondary"
-- (`client/src/components/chat/sourceKind.ts`), but there was no
-- column behind it: the server stored the excerpt and nothing else,
-- so the chip fell through to its default and **every** attribution
-- read as a direct quote. A paraphrase labelled as a quote is a
-- misattribution the reader has no way to detect.
--
-- The column defaults to 'direct' so that:
--
--   - existing rows keep their current appearance, and
--   - the classification that older records already reflect (they
--     were retrieved and quoted) stays correct.
--
-- This migration is idempotent: `ADD COLUMN IF NOT EXISTS` and a
-- `DO` block that adds the CHECK constraint only when it is absent.
-- Fresh databases and databases that already ran it both apply
-- cleanly.

ALTER TABLE sources_used
  ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'direct';

-- The allowed values. The constraint is added only when it is
-- missing, so re-running the migration is safe.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'sources_used'::regclass
      AND conname = 'sources_used_source_kind_check'
  ) THEN
    ALTER TABLE sources_used
      ADD CONSTRAINT sources_used_source_kind_check
      CHECK (source_kind IN ('direct', 'paraphrase', 'synthesis', 'secondary'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sources_used_kind
  ON sources_used (source_kind);
