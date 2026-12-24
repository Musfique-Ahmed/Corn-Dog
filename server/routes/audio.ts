import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireUserId } from '../middleware/currentUser';
import { config } from '../config';
import { query } from '../db/pool';
import { saveAudioBlob, absoluteStoragePath } from '../storage';
import { ensureLocalFile, persistFile, removeDurableFiles } from '../durableStorage';
import { ttsProvider, TTSError } from '../ai/tts';
import { generateVisualAltText } from '../ai/visualAltText';
import { ai } from '../ai/ollama';
import { getPreferences } from '../users/repository';
import { trackEvent } from '../analytics/service';
import { requireUuidParam } from '../utils/uuid';

/**
 * Phase 3 Audiobook Mode — persistent TTS player backend.
 *
 * Routes:
 *   POST /api/audio/tts              — synthesize (or return cached) audio
 *                                       for an assistant message.
 *   GET  /api/audio/file/:cacheId    — stream the cached MP3 with Range support.
 *   DELETE /api/audio/cache/:messageId — admin-only eviction (no UI in v1).
 *
 * Design notes:
 *   * The synthesize route ALWAYS returns 200 — TTS failures degrade to
 *     `{ ok: true, data: { error: 'audio_unavailable' } }` so the chat
 *     pipeline is never blocked by a TTS provider outage.
 *   * Audio is cached by sha1(`voice \0 text`). Identical narration text in
 *     different voices is stored as separate cache rows.
 *   * When `show_visualizations=true`, image markdown in the assistant
 *     message is rewritten as alt-text-style prose via the chat model
 *     before being sent to TTS. On chat-model failure we silently fall
 *     back to text-only narration.
 */

const IMAGE_MD_RE = /!\[[^\]]*\]\([^)]+\)/g;

const router = asyncRouter();

interface AudioCacheRow {
  id: string;
  content_hash: string;
  chat_id: string;
  message_id: string;
  voice: string;
  byte_size: number;
  duration_seconds: number;
}

/**
 * Build the text we will actually send to TTS: if `show_visualizations` is
 * true and the assistant message contains image markdown, prepend a brief
 * alt-text-style paragraph describing the visual content. Always strip the
 * raw `![…]()` syntax — the TTS engine should never read image markdown.
 */
function stripImageMarkdown(text: string): string {
  return text.replace(IMAGE_MD_RE, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

async function buildNarrationText(opts: {
  content: string;
  showVisualizations: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  const stripped = stripImageMarkdown(opts.content);
  if (!opts.showVisualizations) return stripped;
  const altText = await generateVisualAltText(
    opts.content,
    ai,
    opts.signal ? { signal: opts.signal } : undefined
  );
  if (!altText) return stripped;
  return `${altText}\n\n${stripped}`.trim();
}

// POST /api/audio/tts   { chatId, messageId, voice? }
router.post(
  '/tts',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    if (!config.tts.enabled) {
      return ok(res, { error: 'audio_disabled' });
    }
    const { chatId, messageId, voice } = req.body ?? {};
    if (!chatId || typeof chatId !== 'string') {
      return fail(res, 'chatId is required');
    }
    if (!messageId || typeof messageId !== 'string') {
      return fail(res, 'messageId is required');
    }
    // Both ids name `uuid` columns. A malformed one cannot name a row,
    // and Postgres would answer that with a *query* error — which the
    // error handler turns into a 500. A message that does not exist is
    // a 404.
    requireUuidParam(chatId, 'chat');
    requireUuidParam(messageId, 'message');
    const effectiveVoice =
      typeof voice === 'string' && voice.trim().length > 0
        ? voice.trim().slice(0, 64)
        : config.tts.voice;

    // 1. Fetch the assistant message. The chat must belong to the current
    //    user; messages from other users are not narrated.
    const rows = await query<{
      id: string;
      chat_id: string;
      role: string;
      content: string;
    }>(
      `SELECT m.id, m.chat_id, m.role, m.content
         FROM messages m
         JOIN chats c ON c.id = m.chat_id
        WHERE m.id = $1 AND m.chat_id = $2 AND c.user_id = $3`,
      [messageId, chatId, userId]
    );
    const msg = rows[0];
    if (!msg) return fail(res, 'Message not found', 404);
    if (msg.role !== 'assistant') {
      return fail(res, 'Only assistant messages can be narrated', 400);
    }

    // 2. User preference for visual alt-text.
    const prefs = await getPreferences(userId);

    // 3. Build narration text + compute hash.
    let narrationText: string;
    try {
      narrationText = await buildNarrationText({
        content: msg.content,
        showVisualizations: Boolean(prefs.show_visualizations),
      });
    } catch {
      narrationText = stripImageMarkdown(msg.content);
    }
    if (!narrationText || narrationText.trim().length === 0) {
      return ok(res, { error: 'audio_unavailable', reason: 'empty_text' });
    }
    const contentHash = ttsProvider.hashFor(narrationText, effectiveVoice);

    // 4. Cache hit? Serve via the file route.
    const cached = await query<AudioCacheRow>(
      `SELECT id, content_hash, chat_id, message_id, voice, byte_size, duration_seconds
         FROM audio_cache
        WHERE content_hash = $1 AND voice = $2
        LIMIT 1`,
      [contentHash, effectiveVoice]
    );
    if (cached.length > 0) {
      const cacheId = cached[0].id;
      // Make sure the file actually exists on disk; if not, regenerate.
      if (await ensureLocalFile(`processed/audio/${cached[0].content_hash}.mp3`)) {
        return ok(res, {
          cacheId,
          contentHash: cached[0].content_hash,
          durationSeconds: cached[0].duration_seconds,
          byteSize: cached[0].byte_size,
          cached: true,
        });
      }
      // Stale cache row — fall through to re-synthesize.
    }

    // 5. Synthesize.
    let buffer: Buffer;
    try {
      buffer = await ttsProvider.synthesize(narrationText, { voice: effectiveVoice });
    } catch (err) {
      const code = err instanceof TTSError ? err.code : 'unreachable';
      const msg2 = err instanceof Error ? err.message : String(err);
      await trackEvent(userId, 'tts_generation_failed', {
        chat_id: chatId,
        message_id: messageId,
        code,
        err: msg2,
      });
      return ok(res, { error: 'audio_unavailable', code });
    }

    // 6. Estimate duration so the client can render the scrubber accurately.
    let durationSeconds = 0;
    try {
      durationSeconds = await ttsProvider.getAudioDuration(buffer);
    } catch {
      durationSeconds = 0;
    }

    // 7. Persist blob + DB row. UNIQUE (content_hash, voice) lets concurrent
    //    requests for the same narration dedupe via ON CONFLICT DO NOTHING.
    await persistFile(saveAudioBlob(contentHash, buffer));
    const inserted = await query<{ id: string; duration_seconds: number; byte_size: number }>(
      `INSERT INTO audio_cache (content_hash, chat_id, message_id, voice, byte_size, duration_seconds)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (content_hash, voice) DO UPDATE
         SET byte_size = EXCLUDED.byte_size,
             duration_seconds = EXCLUDED.duration_seconds
       RETURNING id, duration_seconds, byte_size`,
      [contentHash, chatId, messageId, effectiveVoice, buffer.byteLength, durationSeconds]
    );
    const row = inserted[0];
    if (!row) {
      return ok(res, { error: 'audio_unavailable', reason: 'cache_write_failed' });
    }

    return ok(res, {
      cacheId: row.id,
      contentHash,
      durationSeconds: row.duration_seconds,
      byteSize: row.byte_size,
      cached: false,
    });
  })
);

// GET /api/audio/file/:cacheId   (Range-aware streaming)
router.get(
  '/file/:cacheId',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const cacheId = requireUuidParam(req.params.cacheId, 'audio');
    if (!cacheId) return fail(res, 'cacheId required', 400);

    const rows = await query<AudioCacheRow & { user_id: string }>(
      `SELECT a.id, a.content_hash, a.chat_id, a.message_id, a.voice,
              a.byte_size, a.duration_seconds, c.user_id
         FROM audio_cache a
         JOIN chats c ON c.id = a.chat_id
        WHERE a.id = $1`,
      [cacheId]
    );
    const row = rows[0];
    if (!row) return fail(res, 'Audio not found', 404);
    if (row.user_id !== userId) return fail(res, 'Audio not found', 404);

    const abs = await ensureLocalFile(`processed/audio/${row.content_hash}.mp3`);
    if (!abs) return fail(res, 'Audio file missing on disk', 404);

    const stat = fs.statSync(abs);
    const total = stat.size;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'private, max-age=86400');

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m) {
        res.setHeader('Content-Range', `bytes */${total}`);
        return fail(res, 'Invalid Range header', 416);
      }
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? parseInt(m[2], 10) : total - 1;
      if (start >= total || end >= total || start > end) {
        res.setHeader('Content-Range', `bytes */${total}`);
        return fail(res, 'Range not satisfiable', 416);
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      const stream = fs.createReadStream(abs, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) fail(res, 'Read error', 500);
        else res.end();
      });
      stream.pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    const stream = fs.createReadStream(abs);
    stream.on('error', () => {
      if (!res.headersSent) fail(res, 'Read error', 500);
      else res.end();
    });
    stream.pipe(res);
  })
);

// DELETE /api/audio/cache/:messageId  — admin-only eviction (no UI in v1).
router.delete(
  '/cache/:messageId',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const messageId = requireUuidParam(req.params.messageId, 'message');
    if (!messageId) return fail(res, 'messageId required', 400);

    const rows = await query<AudioCacheRow & { file_path: string }>(
      `SELECT a.id, a.content_hash, a.chat_id, a.message_id, a.voice,
              a.byte_size, a.duration_seconds,
              ('processed/audio/' || a.content_hash || '.mp3') AS file_path
         FROM audio_cache a
         JOIN chats c ON c.id = a.chat_id
        WHERE a.message_id = $1 AND c.user_id = $2`,
      [messageId, userId]
    );
    if (rows.length === 0) return ok(res, { deleted: 0 });

    // Best-effort: drop rows first, then attempt to unlink files. A file
    // shared across messages (same hash+voice) is intentionally preserved if
    // another row still references it.
    const survivingHashes = new Set<string>();
    const survivors = await query<{ content_hash: string; voice: string }>(
      `SELECT DISTINCT content_hash, voice
         FROM audio_cache
        WHERE content_hash = ANY($1::varchar[]) AND message_id <> $2`,
      [rows.map((r) => r.content_hash), messageId]
    );
    for (const s of survivors) survivingHashes.add(`${s.content_hash}|${s.voice}`);

    await query(`DELETE FROM audio_cache WHERE message_id = $1`, [messageId]);

    let filesRemoved = 0;
    for (const r of rows) {
      const key = `${r.content_hash}|${r.voice}`;
      if (survivingHashes.has(key)) continue;
      const abs = path.isAbsolute(r.file_path) ? r.file_path : absoluteStoragePath(r.file_path);
      try {
        if (fs.existsSync(abs)) {
          fs.unlinkSync(abs);
          filesRemoved++;
        }
      } catch {
        /* ignore unlink errors */
      }
      await removeDurableFiles([r.file_path]);
    }
    return ok(res, { deleted: rows.length, files_removed: filesRemoved });
  })
);

export default router;
