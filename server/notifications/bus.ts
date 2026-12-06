import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';

/**
 * Phase 8 — per-user SSE notification bus.
 *
 * Backed by Node's EventEmitter. The bus is per-process, which is fine for
 * the single-instance dev/single-tenant posture this repo is sized for.
 *
 * Wire shape (one event per announcement):
 *
 *   id: <announcement uuid>
 *   event: announcement
 *   data: { id, cohort_id, title, body, created_at }
 *
 * Keep-alive is a `: ping` comment every 25s — Express doesn't auto-flush
 * the response otherwise, and intermediate proxies (nginx, cloudflare) may
 * silently drop idle connections around 30–60s.
 *
 * Subscriber lifecycle: the route handler calls `removeListener` when
 * the client closes the connection so we don't leak.
 */

export interface NotificationEvent {
  id: string;
  type: 'announcement';
  cohort_id: string;
  title: string;
  body: string;
  created_at: string;
}

interface Subscriber {
  id: string;
  userId: string;
  res: Response;
  /**
   * Releases this subscriber's resources.
   *
   * The keep-alive interval, the emitter listener, and the registry
   * entries. The bus calls this itself during a shutdown, because a
   * notification stream is deliberately long-lived and would otherwise
   * keep the drain waiting on a stream that is never going to end.
   */
  cleanup: () => void;
}

interface BusSubscription {
  userId: string;
  handler: (event: NotificationEvent) => void;
}

class NotificationBus {
  private emitter = new EventEmitter();
  private subs = new Map<string, Subscriber>();
  // Track the handler reference so cleanup can remove the exact listener
  // from EventEmitter. Without this, .off() with a fresh () => {} never
  // matches the original handler and the subscriber keeps receiving events.
  private handlers = new Map<string, BusSubscription>();

  constructor() {
    // Don't crash on too many listeners — we'll see actual leaks via tests.
    this.emitter.setMaxListeners(0);
  }

  publish(event: NotificationEvent, cohortMemberIds: string[]): void {
    for (const id of cohortMemberIds) {
      this.emitter.emit(`user:${id}`, event);
    }
  }

  subscribe(userId: string, res: Response): string {
    const subId = randomUUID();

    const handler = (event: NotificationEvent) => {
      writeSseEvent(res, event);
    };

    // Keep-alive: silent comment. 0x3A is `:` so EventSource ignores it.
    const ping = setInterval(() => {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        // socket gone; cleanup happens via req.on('close')
      }
    }, 25_000);

    let released = false;
    const cleanup = () => {
      if (released) return;
      released = true;
      clearInterval(ping);
      const h = this.handlers.get(subId);
      if (h) {
        this.emitter.off(`user:${h.userId}`, h.handler);
      }
      this.handlers.delete(subId);
      this.subs.delete(subId);
    };

    const sub: Subscriber = { id: subId, userId, res, cleanup };
    this.subs.set(subId, sub);

    this.handlers.set(subId, { userId, handler });
    this.emitter.on(`user:${userId}`, handler);

    res.on('close', cleanup);
    res.on('error', cleanup);
    return subId;
  }

  /**
   * Releases one subscriber.
   *
   * The route calls this when the client disconnects. The bus's own
   * `res.on('close')` handler covers the response going away, but the
   * request-level signal is the authoritative one — a client that
   * disconnects without the response emitting `close` would otherwise
   * keep the keep-alive interval running and the emitter listener
   * attached for the lifetime of the process.
   *
   * Releasing an unknown id is a no-op, so this is safe to call twice.
   */
  unsubscribe(subId: string): void {
    this.subs.get(subId)?.cleanup();
  }

  /** For tests: how many subscribers are currently attached. */
  size(): number {
    return this.subs.size;
  }

  /**
   * F3-T3 — ends every subscriber's response.
   *
   * Called during the shutdown drain. A notification stream is
   * deliberately long-lived: it holds its response open indefinitely,
   * waiting for the next announcement. Without this, the drain would
   * wait on a stream that is never going to end on its own.
   */
  shutdown(): void {
    // The entries are removed by the cleanup itself, so the map is
    // copied before it is walked.
    for (const sub of Array.from(this.subs.values())) {
      try {
        // Tell the client the stream ended, so its EventSource knows
        // the server is going away rather than waiting on a socket
        // that will be cut.
        sub.res.write('event: shutdown\ndata: {"reason":"server_shutdown"}\n\n');
        sub.res.end();
      } catch {
        // The socket is already gone; the cleanup below still runs.
      }
      // The subscriber's own cleanup releases the keep-alive interval,
      // the emitter listener, and the registry entries.
      sub.cleanup();
    }
  }
}

function writeSseEvent(res: Response, event: NotificationEvent): void {
  // EventSource expects: `event: <name>\ndata: <json>\n\n`
  const data = JSON.stringify({
    id: event.id,
    cohort_id: event.cohort_id,
    title: event.title,
    body: event.body,
    created_at: event.created_at,
  });
  res.write(`event: ${event.type}\n`);
  res.write(`id: ${event.id}\n`);
  res.write(`data: ${data}\n\n`);
}

export const notificationBus = new NotificationBus();