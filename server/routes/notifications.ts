import { Router } from 'express';
import { asyncRouter, wrap } from '../utils/asyncHandler';
import { requireUser } from '../middleware/currentUser';
import { notificationBus } from '../notifications/bus';
import { isServerless } from '../utils/background';

const router = asyncRouter();

/**
 * Phase 8 — SSE notification stream.
 *
 * GET /api/notifications/stream — text/event-stream. The browser opens an
 * EventSource to this URL and receives one `announcement` event per cohort
 * announcement targeted at the signed-in user's cohorts.
 *
 * Why SSE and not WebSocket: announcements are server-pushed one-way
 * messages; SSE is simpler, auto-reconnects, and survives HTTP/2.
 */

router.get(
  '/stream',
  wrap(async (req, res) => {
    const user = requireUser(req);
    // The bus lives in one process, so on a serverless host an announcement
    // would usually be published where nobody is listening, while every open
    // tab kept an instance running. A 204 tells the browser not to
    // reconnect, and the client polls instead.
    if (isServerless()) {
      res.status(204).end();
      return;
    }
    // Set SSE headers BEFORE writing anything.
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // Disable proxy buffering (nginx) so events arrive promptly.
    res.setHeader('X-Accel-Buffering', 'no');
    // Flush headers to the client immediately.
    (res as unknown as { flushHeaders?: () => void }).flushHeaders?.();
    // Send a hello event so the client confirms the stream is open.
    res.write(`event: ready\ndata: {"user_id":"${user.id}"}\n\n`);

    const subId = notificationBus.subscribe(user.id, res);

    /**
     * Release the subscription when the client goes away.
     *
     * `req.on('close')` is the authoritative signal that the connection
     * is finished — it fires when the socket closes, whether the client
     * closed it or the network dropped it. Without it a subscriber that
     * lost its client keeps its keep-alive interval running and its
     * emitter listener attached, so the subscriber is never released and
     * the socket is never ended.
     *
     * The response is ended as well, so the socket does not linger in
     * the keep-alive pool waiting for a request that will never come.
     */
    const release = () => {
      notificationBus.unsubscribe(subId);
      if (!res.writableEnded) res.end();
    };
    req.on('close', release);
    res.on('close', release);
  })
);

export default router;