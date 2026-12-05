-- TrustCal AI — Source locators + resource viewer foundation
-- Phase 3 / Precise Source Traceability + Real Resource Viewer
--
-- Adds to `resource_chunks` and `sources_used`:
--   * page_label          TEXT         — human-readable page label (e.g. 'Page 412')
--   * source_start        INTEGER      — char offset of chunk within page text
--   * source_end          INTEGER      — char offset of chunk end within page text
--   * seek_seconds        REAL         — first cue start time (videos)
--   * duration_seconds    REAL         — last cue end time (videos)
--
-- All columns are nullable so legacy rows remain valid. The backfill below
-- gives every existing PDF chunk a usable page_label so old citations still
-- render correctly in the Source Preview Modal.

-- ---------------------------------------------------------------------------
-- resource_chunks: add locator columns
-- ---------------------------------------------------------------------------
ALTER TABLE resource_chunks
  ADD COLUMN IF NOT EXISTS page_label        TEXT,
  ADD COLUMN IF NOT EXISTS source_start      INTEGER,
  ADD COLUMN IF NOT EXISTS source_end        INTEGER,
  ADD COLUMN IF NOT EXISTS seek_seconds      REAL,
  ADD COLUMN IF NOT EXISTS duration_seconds  REAL;

-- ---------------------------------------------------------------------------
-- sources_used: mirror the same columns so persisted attributions carry locators
-- ---------------------------------------------------------------------------
ALTER TABLE sources_used
  ADD COLUMN IF NOT EXISTS page_label        TEXT,
  ADD COLUMN IF NOT EXISTS source_start      INTEGER,
  ADD COLUMN IF NOT EXISTS source_end        INTEGER,
  ADD COLUMN IF NOT EXISTS seek_seconds      REAL,
  ADD COLUMN IF NOT EXISTS duration_seconds  REAL;

-- ---------------------------------------------------------------------------
-- Backfill: every PDF chunk with a page_number gets a canonical page_label.
-- This keeps legacy citations renderable in the Source Preview Modal and the
-- new Resource Viewer after the upgrade.
-- ---------------------------------------------------------------------------
UPDATE resource_chunks
   SET page_label = 'Page ' || page_number::text
 WHERE page_number IS NOT NULL
   AND page_label IS NULL
   AND seek_seconds IS NULL;

-- Same backfill for sources_used, joining via the chunk row.
UPDATE sources_used su
   SET page_label = rc.page_label
  FROM resource_chunks rc
 WHERE su.chunk_id = rc.id
   AND su.page_label IS NULL
   AND rc.page_label IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Index for the Resource Viewer's "all chunks of a resource" lookup,
-- ordered by chunk_index so the viewer can render them sequentially.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_resource_chunks_resource_chunkidx
  ON resource_chunks(resource_id, chunk_index);
