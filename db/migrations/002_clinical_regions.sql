-- TrustCal AI — clinical guideline regions
-- Phase 2 / Practicing area + Clinical guidelines region
--
-- Adds:
--   * users.practicing_area        — the student's permanent practicing region
--   * resources.guideline_region   — optional regional tag on uploaded sources
--
-- The CHECK constraints mirror the GuidelineRegion enum in shared/types.ts
-- (`bangladesh`, `india`, `pakistan`, `united_kingdom`, `united_states`,
-- `global_who`). Existing rows are unaffected: `practicing_area` defaults to
-- NULL so a user has to opt in, and `guideline_region` defaults to NULL so
-- legacy resources stay usable without falsely implying a region.

-- ---------------------------------------------------------------------------
-- users.practicing_area
-- ---------------------------------------------------------------------------
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS practicing_area TEXT;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_practicing_area_check'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_practicing_area_check
      CHECK (
        practicing_area IS NULL OR practicing_area IN (
          'bangladesh', 'india', 'pakistan',
          'united_kingdom', 'united_states', 'global_who'
        )
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- resources.guideline_region
-- ---------------------------------------------------------------------------
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS guideline_region TEXT;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'resources_guideline_region_check'
  ) THEN
    ALTER TABLE resources
      ADD CONSTRAINT resources_guideline_region_check
      CHECK (
        guideline_region IS NULL OR guideline_region IN (
          'bangladesh', 'india', 'pakistan',
          'united_kingdom', 'united_states', 'global_who'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_resources_guideline_region
  ON resources(guideline_region);
