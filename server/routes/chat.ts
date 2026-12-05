import { Router } from 'express';
import { asyncRouter, wrap, fail } from '../utils/asyncHandler';
import { requireUserId } from '../middleware/currentUser';
import { addMessage } from '../chat/repository';
import { requireOwnedChat } from '../middleware/chatOwnership';
import { runChatTurn } from '../chat/service';
import { trackEvent } from '../analytics/service';
import { inFlight } from '../shutdown';
import { sanitizeMessage, logFault } from '../utils/describeForCaller';

const router = asyncRouter();

/**
 * Streaming RAG chat. POST /api/chat/stream { chat_id, message, options? }
 *
 * Emits NDJSON events of shape:
 *   { type: 'plan' | 'retrieval' | 'answer_start' | 'answer_delta' | 'sources' | 'confidence' | 'done' | 'error', data?: any }
 */
router.post(
  '/stream',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const body = req.body ?? {};
    if (!body.chat_id || !body.message) return fail(res, 'chat_id and message required');

    // Resolve the conversation through the caller before anything is
    // written to it. The check runs before the stream opens, so a caller
    // who does not own the conversation is answered with a status rather
    // than a stream.
    await requireOwnedChat(userId, String(body.chat_id));

    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const ac = new AbortController();
    req.on('close', () => ac.abort());

    const write = (ev: unknown) => {
      res.write(JSON.stringify(ev) + '\n');
    };

    // F3-T3 — the completion is registered, so a shutdown can abandon
    // it. Without this the drain would wait on a model runtime that is
    // itself being torn down.
    //
    // The notifier is what tells the *client* the stream ended. The
    // abort alone is invisible to the browser: its reader would wait
    // for a `done` event that never comes, and the answer would look
    // as though it were still being written.
    const unregister = inFlight.add(ac, () => {
      write({
        type: 'error',
        data: { message: 'The server is shutting down. The answer was not completed.' },
      });
    });

    try {
      await addMessage(body.chat_id, 'user', body.message);
      await trackEvent(userId, 'message_sent', { chat_id: body.chat_id });

      for await (const ev of runChatTurn({
        userId,
        request: body,
        signal: ac.signal,
      })) {
        write(ev);
      }
      await trackEvent(userId, 'ai_response_generated', { chat_id: body.chat_id });
    } catch (err) {
      // F3-T4 — the streamed failure names the failure but not the
      // upstream error body. The fault's own message can carry a SQL
      // statement, a path on the host, or the model runtime's error
      // body; the browser gets none of it.
      logFault(err, { route: 'chat.stream' });
      write({
        type: 'error',
        data: {
          message: sanitizeMessage(err instanceof Error ? err.message : String(err)),
        },
      });
    } finally {
      unregister();
    }
    res.end();
  })
);

/**
 * Non-streaming variant: same NDJSON wire format, just waits for the full
 * answer before sending `answer_delta` lines. Used by features like
 * flashcard generation that need the full response at once.
 *
 * POST /api/chat { chat_id, message, options? }
 */
router.post(
  '/',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const body = req.body ?? {};
    if (!body.chat_id || !body.message) return fail(res, 'chat_id and message required');

    await requireOwnedChat(userId, String(body.chat_id));

    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.flushHeaders?.();

    const ac = new AbortController();
    req.on('close', () => ac.abort());
    const write = (ev: unknown) => res.write(JSON.stringify(ev) + '\n');

    // F3-T3 — the completion is registered, so a shutdown can abandon
    // it, and the client is told the stream ended.
    const unregister = inFlight.add(ac, () => {
      write({
        type: 'error',
        data: { message: 'The server is shutting down. The answer was not completed.' },
      });
    });

    try {
      await addMessage(body.chat_id, 'user', body.message);
      await trackEvent(userId, 'message_sent', { chat_id: body.chat_id });

      for await (const ev of runChatTurn({ userId, request: body, signal: ac.signal })) {
        write(ev);
      }
      await trackEvent(userId, 'ai_response_generated', { chat_id: body.chat_id });
    } catch (err) {
      // F3-T4 — the streamed failure is sanitized, as above.
      logFault(err, { route: 'chat' });
      write({
        type: 'error',
        data: { message: sanitizeMessage(err instanceof Error ? err.message : String(err)) },
      });
    } finally {
      unregister();
    }
    res.end();
  })
);

export default router;
