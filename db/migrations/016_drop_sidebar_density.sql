-- 016_drop_sidebar_density.sql
--
-- Phase 8 — sidebar density moved from server-side
-- `UserPreferences.sidebar_density` to per-machine `localStorage`
-- (see client/src/lib/useSidebarDensity.ts). The server has no
-- reason to read or write the column anymore, so PR 5's
-- `015_sidebar_density.sql` column is dropped here.
--
-- This migration is idempotent: it uses `DROP COLUMN IF EXISTS`
-- so fresh databases that never ran 015 still apply cleanly.
-- Existing databases that ran 015 will lose the persisted value
-- (defaulting back to the client-side default of 'comfortable');
-- no user data is at risk — the column only stored UI chrome.

ALTER TABLE user_preferences
  DROP COLUMN IF EXISTS sidebar_density;