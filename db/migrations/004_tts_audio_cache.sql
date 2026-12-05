-- TrustCal AI — Phase 3 Audiobook Mode
-- 004_tts_audio_cache.sql
--
-- Adds the `audio_cache` table backing the persistent TTS player. Each row
-- records a successful TTS synthesis so a second request for the same
-- narration text + voice pair can be served from disk instead of paying the
-- provider round-trip cost.
--
-- The actual MP3 bytes live under `storage/processed/audio/<hash>.mp3`; this
-- table holds only metadata + the first chat/message that produced the hash.
-- `content_hash` is sha1 hex of `${voice}\0${text}` (see server/ai/tts.ts).
--
-- Columns:
--   content_hash      sha1 hex (40 chars; column widened to 64 to leave room
--                     for a future sha256 upgrade without a schema change).
--   chat_id           chat whose assistant message produced this audio first.
--   message_id        assistant message id that produced this audio first.
--   voice             voice name used for the synthesis (provider-specific).
--   byte_size         size of the .mp3 file on disk.
--   duration_seconds  parsed MP3 duration (mpeg frame count / sample rate).
--   created_at        when this cache entry was first written.
--
-- `UNIQUE (content_hash, voice)` is the cache key — the same narration text
-- in different voices is allowed and stored separately.

CREATE TABLE audio_cache (
  id                BIGSERIAL PRIMARY KEY,
  content_hash      VARCHAR(64) NOT NULL,
  chat_id           UUID         NOT NULL,
  message_id        UUID         NOT NULL,
  voice             VARCHAR(64)  NOT NULL,
  byte_size         INTEGER      NOT NULL,
  duration_seconds  REAL         NOT NULL,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  UNIQUE (content_hash, voice)
);

CREATE INDEX audio_cache_message_idx ON audio_cache (message_id);
CREATE INDEX audio_cache_chat_idx    ON audio_cache (chat_id);
