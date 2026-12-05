-- TrustCal AI — Phase 3 Audiobook Mode
-- 005_audiobook_preferences.sql
--
-- Adds two preferences to `user_preferences`:
--   * audiobook_enabled   — master switch for the persistent Audiobook player
--                            overlay. When false the player is hidden even if
--                            localStorage has saved state. Defaults to FALSE.
--   * show_visualizations — whether assistant messages containing image/figure
--                            references should be rewritten as alt-text-style
--                            prose before being sent to TTS. Defaults to FALSE.
--
-- Both columns are nullable for backward-compat with rows that pre-date the
-- migration; the application layer defaults them to FALSE on read.

ALTER TABLE user_preferences
  ADD COLUMN IF NOT EXISTS audiobook_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS show_visualizations  BOOLEAN NOT NULL DEFAULT FALSE;
