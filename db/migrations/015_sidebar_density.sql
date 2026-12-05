-- TrustCal AI — Phase 5 sidebar density
-- 015_sidebar_density.sql
--
-- Adds a single new preference column on `user_preferences`:
--   * sidebar_density — chrome density used by the sidebar's <NavRow>
--                       rows. Two values are valid: 'comfortable' (the
--                       default, matches today's padding) and 'compact'
--                       (tighter padding + smaller font so the sidebar
--                       can fit more navigation on smaller / denser
--                       screens).
--
-- Application code is the only writer. The CHECK is intentionally narrow
-- (only the two known values) so bogus strings can't land in the column
-- even if the API route is bypassed. Legacy rows pick up the default
-- 'comfortable' via the NOT NULL DEFAULT clause; the `IF NOT EXISTS`
-- guard makes the migration idempotent.

ALTER TABLE user_preferences
  ADD COLUMN IF NOT EXISTS sidebar_density TEXT NOT NULL DEFAULT 'comfortable';

-- Reject anything other than the two known values. Existing rows were
-- populated with the DEFAULT, so this CHECK never fires on them.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_preferences_sidebar_density_check'
  ) THEN
    ALTER TABLE user_preferences
      ADD CONSTRAINT user_preferences_sidebar_density_check
      CHECK (sidebar_density IN ('comfortable', 'compact'));
  END IF;
END$$;
