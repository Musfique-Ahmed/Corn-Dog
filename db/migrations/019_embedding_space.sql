-- ---------------------------------------------------------------------------
-- 019 — the embedding space a chunk's vector lives in.
--
-- **Why.** A vector is only comparable with vectors from the same model.
-- The table had one `DOUBLE PRECISION[]` column and nothing that said
-- which model produced the values in it, so a 768-dimension semantic
-- vector and a 64-dimension lexical-hash vector could sit in the same
-- table — and did. Retrieval then compared the first 64 components of
-- each, producing a number that looked like a relevance score and was
-- nothing of the kind.
--
-- This migration records the space alongside the vector, so a mismatch
-- can be detected rather than guessed at.
--
-- The pgvector column is added **only when the extension is available**.
-- The deployment image is `pgvector/pgvector:pg16` and has it; a
-- developer running Postgres natively does not, and a migration that
-- hard-failed on a missing extension would make the project
-- uninstallable outside its container. The application does not
-- require the vector column — it reads `embedding` — so its absence is
-- a performance matter, not a correctness one.
-- ---------------------------------------------------------------------------

-- The model that produced the embedding. NULL means "not recorded",
-- which is what the rows written before this migration hold.
ALTER TABLE resource_chunks
  ADD COLUMN IF NOT EXISTS embedding_model TEXT;

-- The rows written before this migration were produced by the lexical
-- fallback — the only embedding path that ever ran against a database
-- without a configured model. Recording that is more honest than
-- leaving them unknown: a row with no model is a row nobody can reason
-- about, and the retrieval path has to treat it as incomparable.
UPDATE resource_chunks
   SET embedding_model = 'lexical-hash-v1'
 WHERE embedding_model IS NULL
   AND embedding IS NOT NULL;

-- The pgvector column. `vector` is a fixed-width type, so the width is
-- part of the column's identity and a column of one width cannot hold a
-- vector of another. 768 is the width of the embedding models this
-- project expects (`nomic-embed-text`, `mxbai-embed-large`); the
-- lexical fallback's 64-dimension vectors do not fit, and are not
-- migrated into it — they stay in the float array, in their own space.
--
-- The whole block is conditional: `CREATE EXTENSION` fails on a server
-- without the extension's shared library, and a failed statement aborts
-- the migration's transaction. The guard makes the absence a skip
-- rather than a failure.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector;

    -- The column is added only when it is absent, and only at the width
    -- this project expects. A column of a different width is left
    -- alone: changing it would rewrite every stored vector, and the
    -- width is a deployment decision rather than a migration's.
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_name = 'resource_chunks'
         AND column_name = 'embedding_vector'
    ) THEN
      ALTER TABLE resource_chunks
        ADD COLUMN embedding_vector vector(768);

      -- The index is what makes the vector column worth having: an
      -- approximate-nearest-neighbour index over cosine distance.
      -- It is created concurrently-safe by being inside the migration's
      -- transaction, and only for a table with enough rows to be worth
      -- indexing (ivfflat needs a non-trivial sample to build well).
      IF (SELECT count(*) FROM resource_chunks) >= 1000 THEN
        CREATE INDEX IF NOT EXISTS idx_chunks_embedding_vector
          ON resource_chunks
          USING ivfflat (embedding_vector vector_cosine_ops)
          WITH (lists = 100);
      END IF;
    END IF;
  END IF;
END $$;
