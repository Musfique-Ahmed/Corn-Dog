import { Router } from 'express';
import { asyncRouter, wrap } from '../utils/asyncHandler';
import { requireUser } from '../middleware/currentUser';
import { notificationBus } from '../notifications/bus';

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

    notificationBus.subscribe(user.id, res);
    // The connection stays open until the client closes it; do NOT call
    // res.end() here.
  })
);

export default router;