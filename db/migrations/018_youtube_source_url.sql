-- 018_youtube_source_url.sql
--
-- F4-T14 — the stored YouTube URL carries only a well-formed video id.
--
-- `POST /api/resources/youtube` used to store the submitted URL as it
-- arrived, and the video id was read back out of it — by the client,
-- which interpolated it into the iframe's `src`, and by the server,
-- which interpolated it into the watch-page and timedtext URLs it
-- fetched. A submission carrying `v=../../evil` therefore put an
-- attacker-chosen path segment into both.
--
-- The route now refuses such a submission before it creates a row,
-- and stores the canonical watch URL. This migration brings the rows
-- that were written *before* that change into line.
--
-- Two shapes of stored value exist, and they are handled differently:
--
--   1. The id is well-formed but the URL carries extra material —
--      `?v=dQw4w9WgXcQ&list=PL123&t=42#frag`, or a `youtu.be` link.
--      The id is recovered and the URL is rewritten to the canonical
--      form, so the resource keeps working and the extra material
--      stops riding along into the value the client parses.
--
--   2. The id is not well-formed at all. There is nothing to recover:
--      the row's URL cannot be turned into a working embed without
--      inventing a video. The URL is cleared and the row is marked
--      failed, with a reason that says what happened. The transcript
--      the server already extracted is untouched — the row keeps its
--      content, and only the unusable link is dropped.
--
-- The migration is idempotent: re-running it finds nothing to do,
-- because a rewritten URL is already canonical and a cleared URL is
-- already null.

-- ---------------------------------------------------------------------------
-- 1. Canonicalise the rows whose id is well-formed.
-- ---------------------------------------------------------------------------

-- The `youtube.com` watch form. The id must be exactly the eleven
-- characters YouTube uses. The pattern is anchored on both sides so
-- that a longer value cannot match a prefix of itself: the character
-- after the id must be a query separator, a fragment, or the end of
-- the string.
UPDATE resources
   SET source_url = 'https://www.youtube.com/watch?v=' || u.video_id
  FROM (
    SELECT id,
           (regexp_match(
             source_url,
             '^https?://(www\.|m\.)?youtube\.com/watch\?(?:.*&)?v=([A-Za-z0-9_-]{11})(?:[&#]|$)'
           ))[2] AS video_id
      FROM resources
     WHERE type = 'youtube'
       AND source_url IS NOT NULL
       AND source_url ~ '^https?://(www\.|m\.)?youtube\.com/watch\?'
  ) AS u
 WHERE u.id = resources.id
   AND u.video_id IS NOT NULL
   AND resources.source_url <> 'https://www.youtube.com/watch?v=' || u.video_id;

-- The `youtu.be` form.
UPDATE resources
   SET source_url = 'https://www.youtube.com/watch?v=' || u.video_id
  FROM (
    SELECT id,
           (regexp_match(
             source_url,
             '^https?://(www\.)?youtu\.be/([A-Za-z0-9_-]{11})(?:[/?#]|$)'
           ))[2] AS video_id
      FROM resources
     WHERE type = 'youtube'
       AND source_url IS NOT NULL
       AND source_url ~ '^https?://(www\.)?youtu\.be/'
  ) AS u
 WHERE u.id = resources.id
   AND u.video_id IS NOT NULL
   AND resources.source_url <> 'https://www.youtube.com/watch?v=' || u.video_id;

-- ---------------------------------------------------------------------------
-- 2. Clear the rows whose id is not well-formed.
-- ---------------------------------------------------------------------------

-- The row keeps its name, its extracted text and its transcript; only
-- the unusable link is dropped, and the status says why.
--
-- A row whose URL was already canonicalised in step 1 matches this
-- pattern and is left alone, because the canonical form is exactly
-- what this statement looks for.
UPDATE resources
   SET source_url = NULL,
       status = 'failed',
       error = COALESCE(
         error,
         'The stored YouTube link was not a valid video link and has been cleared'
       )
 WHERE type = 'youtube'
   AND source_url IS NOT NULL
   AND source_url !~ '^https://www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}$';
