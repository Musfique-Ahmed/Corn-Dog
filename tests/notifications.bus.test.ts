import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { EventEmitter } from 'node:events';

/**
 * Phase 8 — notification bus contract pins.
 *
 * Mirrors `NotificationBus` from server/notifications/bus.ts but in a
 * pure-JS form so the publish/subscribe contract is pinned without
 * Express. Verifies:
 *
 *   - publish() delivers to every user subscribed
 *   - publish() does NOT deliver to users not in the recipient set
 *   - multiple subscribers for the same user all receive the event
 *   - bus.size() reflects active subscribers
 *   - cleanup removes the subscriber (off() is called)
 */

interface SubscriberRecord {
  id: string;
  userId: string;
  res: { written: string[]; closed: boolean };
}

interface NotificationEvent {
  id: string;
  type: 'announcement';
  cohort_id: string;
  title: string;
  body: string;
  created_at: string;
}

interface Subscription {
  userId: string;
  handler: (event: NotificationEvent) => void;
}

class TestBus {
  private emitter = new EventEmitter();
  private subs = new Map<string, SubscriberRecord>();
  private handlers = new Map<string, Subscription>();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  publish(event: NotificationEvent, cohortMemberIds: string[]): void {
    for (const id of cohortMemberIds) {
      this.emitter.emit(`user:${id}`, event);
    }
  }

  subscribe(userId: string, res: SubscriberRecord['res']): string {
    const id = `sub_${Math.random().toString(36).slice(2)}`;
    this.subs.set(id, { id, userId, res });
    const handler = (event: NotificationEvent) => {
      // The server's writeSseEvent strips `type` from the data payload
      // (it's redundant with the SSE event name line); the test mirror
      // does the same so the wire shape is pinned here.
      const { type: _omit, ...rest } = event;
      void _omit;
      const data = JSON.stringify(rest);
      res.written.push(`event: ${event.type}\ndata: ${data}\n\n`);
    };
    this.handlers.set(id, { userId, handler });
    this.emitter.on(`user:${userId}`, handler);
    res.closed = false;
    return id;
  }

  unsubscribe(id: string): void {
    const sub = this.subs.get(id);
    const handler = this.handlers.get(id);
    if (!sub || !handler) return;
    this.emitter.off(`user:${handler.userId}`, handler.handler);
    sub.res.closed = true;
    this.subs.delete(id);
    this.handlers.delete(id);
  }

  size(): number {
    return this.subs.size;
  }
}

function mkRes(): { written: string[]; closed: boolean } {
  return { written: [], closed: false };
}

function mkEvent(id = 'a-1'): NotificationEvent {
  return {
    id,
    type: 'announcement',
    cohort_id: 'c1',
    title: 'Test',
    body: 'Body',
    created_at: '2026-01-01T00:00:00Z',
  };
}

test('bus: publish delivers to subscribers', () => {
  const bus = new TestBus();
  const r1 = mkRes();
  bus.subscribe('u1', r1);
  bus.publish(mkEvent(), ['u1']);
  assertStrict.equal(r1.written.length, 1);
  assertStrict.ok(r1.written[0].includes('event: announcement'));
});

test('bus: publish does NOT deliver to non-subscribed users', () => {
  const bus = new TestBus();
  const r1 = mkRes();
  bus.subscribe('u1', r1);
  bus.publish(mkEvent(), ['u2']);
  assertStrict.equal(r1.written.length, 0);
});

test('bus: publish delivers to multiple subscribers for the same user', () => {
  const bus = new TestBus();
  const a = mkRes();
  const b = mkRes();
  bus.subscribe('u1', a);
  bus.subscribe('u1', b);
  bus.publish(mkEvent(), ['u1']);
  assertStrict.equal(a.written.length, 1);
  assertStrict.equal(b.written.length, 1);
});

test('bus: size() reflects active subscribers', () => {
  const bus = new TestBus();
  assertStrict.equal(bus.size(), 0);
  const id = bus.subscribe('u1', mkRes());
  assertStrict.equal(bus.size(), 1);
  bus.unsubscribe(id);
  assertStrict.equal(bus.size(), 0);
});

test('bus: unsubscribe stops further events', () => {
  const bus = new TestBus();
  const r1 = mkRes();
  const id = bus.subscribe('u1', r1);
  bus.unsubscribe(id);
  bus.publish(mkEvent(), ['u1']);
  assertStrict.equal(r1.written.length, 0);
  assertStrict.equal(r1.closed, true);
});

test('bus: cohort-wide publish reaches only members', () => {
  const bus = new TestBus();
  const r1 = mkRes();
  const r2 = mkRes();
  const r3 = mkRes();
  bus.subscribe('u1', r1);
  bus.subscribe('u2', r2);
  bus.subscribe('u3', r3);
  bus.publish(mkEvent(), ['u1', 'u2']);
  assertStrict.equal(r1.written.length, 1);
  assertStrict.equal(r2.written.length, 1);
  assertStrict.equal(r3.written.length, 0);
});

test('bus: data payload is JSON-parseable and preserves fields', () => {
  const bus = new TestBus();
  const r1 = mkRes();
  bus.subscribe('u1', r1);
  bus.publish(
    {
      id: 'a-42',
      type: 'announcement',
      cohort_id: 'c-7',
      title: 'Hello',
      body: 'World',
      created_at: '2026-01-01T00:00:00Z',
    },
    ['u1']
  );
  const match = r1.written[0].match(/^data: (.+)\n\n$/m);
  assertStrict.ok(match, 'data: line should be present');
  const parsed = JSON.parse(match![1]);
  assertStrict.deepEqual(parsed, {
    id: 'a-42',
    cohort_id: 'c-7',
    title: 'Hello',
    body: 'World',
    created_at: '2026-01-01T00:00:00Z',
  });
});