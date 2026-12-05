-- Phase 9 — real auth.
--
-- Adds password_hash + password_salt + password_algo to users. All three
-- are nullable so legacy persona accounts (no password) keep working.
-- A CHECK constraint enforces "all NULL" (legacy) or "all set with
-- algo='scrypt'" (real account); mixed states are impossible.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS password_hash TEXT,
  ADD COLUMN IF NOT EXISTS password_salt TEXT,
  ADD COLUMN IF NOT EXISTS password_algo TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_password_consistent'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_password_consistent
      CHECK (
        (password_hash IS NULL  AND password_salt IS NULL  AND (password_algo IS NULL  OR password_algo = 'legacy'))
        OR
        (password_hash IS NOT NULL AND password_salt IS NOT NULL AND password_algo = 'scrypt')
      );
  END IF;
END$$;

-- Tiny partial index for future rotation / migration jobs.
CREATE INDEX IF NOT EXISTS idx_users_password_algo
  ON users (password_algo)
  WHERE password_algo IS NOT NULL;
