import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import React from 'react';

import {
  NotificationProvider,
  useNotifications,
  POLL_INTERVAL_MS,
} from '@/context/NotificationContext';
import { SessionProvider } from '@/context/SessionContext';

/**
 * F4-T10 — one mechanism owns the unread announcement count.
 *
 * **The defect.** Two components each owned a copy of the count and
 * each polled for it:
 *
 *   - `client/src/components/sidebar/Sidebar.tsx` fetched
 *     `api.announcements.unreadCount()` on a 30-second timer.
 *   - `client/src/components/common/Bell.tsx` fetched the same
 *     endpoint on the same 30-second timer, *and* opened its own SSE
 *     stream to `/api/notifications/stream`.
 *
 * So the count was requested twice per interval, and the SSE stream
 * was a second, independent path to the same number. Two copies of
 * one number is two things that can disagree.
 *
 * **The properties pinned here:**
 *
 *   1. With the stream connected, the count is **not** requested on a
 *      timer at all — the server pushes it.
 *   2. With the stream disconnected, the timer **does** refresh it.
 *   3. Only one mechanism owns the count: the two readers (the bell
 *      and the sidebar) read the same number, and there is one
 *      request per refresh — not one per reader.
 *   4. A new announcement on the stream refreshes the count.
 *   5. The Inbox page's `trustcal:refresh-unread` event still
 *      refreshes it.
 *   6. Neither the bell nor the sidebar owns a timer of its own.
 */

/**
 * A stand-in for the browser's `EventSource`.
 *
 * The real one reconnects on its own; this one lets the test decide
 * when the connection opens, when it fails, and when the server
 * pushes an event.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];

  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static readonly CONNECTING = 0;

  url: string;
  readyState: number = FakeEventSource.CONNECTING;
  onerror: ((e: unknown) => void) | null = null;
  onopen: ((e: unknown) => void) | null = null;

  private listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, handler: (e: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    (this.listeners.get(type) as Set<(e: unknown) => void>).add(handler);
  }

  removeEventListener(type: string, handler: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(handler);
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }

  /** The connection succeeded. */
  open(): void {
    this.readyState = FakeEventSource.OPEN;
    this.emit('open', {});
    this.emit('ready', {});
  }

  /** The connection failed. */
  fail(): void {
    this.readyState = FakeEventSource.CLOSED;
    this.emit('error', {});
  }

  /** The server pushed an event. */
  emit(type: string, data: unknown): void {
    for (const handler of this.listeners.get(type) ?? []) {
      handler(data);
    }
  }

  /** The most recent instance. */
  static last(): FakeEventSource {
    const es = FakeEventSource.instances[FakeEventSource.instances.length - 1];
    if (!es) throw new Error('no EventSource was created');
    return es;
  }
}

/**
 * The reader — a stand-in for the bell and the sidebar, both of which
 * read the count from the context.
 */
function Reader({ label }: { label: string }) {
  const { count, connected } = useNotifications();
  return (
    <div>
      <span data-testid={`${label}-count`}>{count}</span>
      <span data-testid={`${label}-connected`}>{String(connected)}</span>
    </div>
  );
}

const unreadCount = vi.fn(async (): Promise<{ count: number }> => ({ count: 3 }));

/**
 * The context reaches the count through `@/lib/api`, so that module is
 * mocked. The mock is installed before the provider is imported, which
 * is why every test imports it inside `act`.
 */
vi.mock('@/lib/api', () => ({
  api: {
    announcements: {
      unreadCount: () => unreadCount(),
    },
    auth: {
      bootstrap: async () => ({
        user: { id: 'u-1', email: 'student@example.test', name: 'Student One', role: 'student' },
        role: 'student',
        cohorts: [],
      }),
    },
  },
}));

beforeEach(() => {
  FakeEventSource.instances = [];
  unreadCount.mockClear();
  unreadCount.mockResolvedValue({ count: 3 });

  vi.stubGlobal(
    'EventSource',
    FakeEventSource as unknown as typeof EventSource
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * Mounts the provider with two readers.
 *
 * F4-T17 — the count and the stream are **session-scoped**: the server
 * answers `/api/announcements/unread-count` and
 * `/api/notifications/stream` with 401 when there is no session. The
 * provider therefore opens the stream and reads the count only while
 * there is a signed-in user, so this test supplies one.
 *
 * Without a session the provider opens nothing, and every assertion
 * here would fail for a reason that has nothing to do with the count.
 */
function mount() {
  return render(
    <SessionProvider>
      <NotificationProvider>
        <Reader label="bell" />
        <Reader label="sidebar" />
      </NotificationProvider>
    </SessionProvider>
  );
}

describe('the notification count', () => {
  it('is read once, not once per reader', async () => {
    await act(async () => {
      mount();
    });

    await waitFor(() => {
      expect(screen.getByTestId('bell-count')).toHaveTextContent('3');
    });

    // Two readers, one request. The defect was one request per
    // reader, because each reader had its own copy of the count.
    expect(unreadCount).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('sidebar-count')).toHaveTextContent('3');
  });

  it('gives both readers the same number', async () => {
    await act(async () => {
      mount();
    });

    await waitFor(() => {
      expect(screen.getByTestId('bell-count')).toHaveTextContent('3');
    });

    // Two copies of one number are two things that can disagree.
    expect(screen.getByTestId('bell-count').textContent).toBe(
      screen.getByTestId('sidebar-count').textContent
    );
  });

  it('is not requested on a timer while the stream is connected', async () => {
    vi.useFakeTimers();

    await act(async () => {
      mount();
    });

    // The stream connects.
    await act(async () => {
      FakeEventSource.last().open();
    });

    expect(screen.getByTestId('bell-connected')).toHaveTextContent('true');

    const callsAfterConnect = unreadCount.mock.calls.length;

    // Advance well past the polling interval.
    await act(async () => {
      vi.advanceTimersByTime(POLL_INTERVAL_MS * 3);
    });

    // The stream is the fast path. Polling while it is up is a second
    // mechanism doing the same job — the thing this task exists to
    // remove.
    expect(unreadCount.mock.calls.length).toBe(callsAfterConnect);
  });

  it('is requested on a timer while the stream is disconnected', async () => {
    vi.useFakeTimers();

    await act(async () => {
      mount();
    });

    const callsBeforeFailure = unreadCount.mock.calls.length;

    // The stream drops.
    await act(async () => {
      FakeEventSource.last().fail();
    });

    expect(screen.getByTestId('bell-connected')).toHaveTextContent('false');

    await act(async () => {
      vi.advanceTimersByTime(POLL_INTERVAL_MS);
    });

    // The timer takes over, so the badge does not freeze.
    expect(unreadCount.mock.calls.length).toBeGreaterThan(callsBeforeFailure);
  });

  it('stops the timer when the stream comes back', async () => {
    vi.useFakeTimers();

    await act(async () => {
      mount();
    });

    await act(async () => {
      FakeEventSource.last().fail();
    });

    await act(async () => {
      vi.advanceTimersByTime(POLL_INTERVAL_MS);
    });

    const callsWhileDown = unreadCount.mock.calls.length;

    // The stream reconnects — EventSource does this on its own.
    await act(async () => {
      FakeEventSource.last().open();
    });

    expect(screen.getByTestId('bell-connected')).toHaveTextContent('true');

    await act(async () => {
      vi.advanceTimersByTime(POLL_INTERVAL_MS * 3);
    });

    expect(unreadCount.mock.calls.length).toBe(callsWhileDown);
  });

  it('is refreshed when the server pushes an announcement', async () => {
    vi.useFakeTimers();

    await act(async () => {
      mount();
    });

    await act(async () => {
      FakeEventSource.last().open();
    });

    const callsBefore = unreadCount.mock.calls.length;

    await act(async () => {
      FakeEventSource.last().emit('announcement', {});
    });

    expect(unreadCount.mock.calls.length).toBe(callsBefore + 1);
  });

  it('is refreshed when the Inbox page asks for it', async () => {
    vi.useFakeTimers();

    await act(async () => {
      mount();
    });

    const callsBefore = unreadCount.mock.calls.length;

    await act(async () => {
      window.dispatchEvent(new CustomEvent('trustcal:refresh-unread'));
    });

    expect(unreadCount.mock.calls.length).toBe(callsBefore + 1);
  });

  it('opens exactly one stream', async () => {
    await act(async () => {
      mount();
    });

    // Two readers, one stream. The bell used to open its own.
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.last().url).toBe('/api/notifications/stream');
  });
});

describe('the components that read the count', () => {
  it('carry no timer of their own', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = process.cwd();

    for (const file of [
      'client/src/components/common/Bell.tsx',
      'client/src/components/sidebar/Sidebar.tsx',
    ]) {
      const source = fs.readFileSync(path.join(root, file), 'utf-8');

      // Neither reader may open a timer, open a stream, or fetch the
      // count for itself. The context owns all three.
      expect(source, `${file} sets an interval`).not.toMatch(/setInterval/);
      expect(source, `${file} opens a stream`).not.toMatch(/EventSource/);
      expect(source, `${file} fetches the count`).not.toMatch(
        /announcements\.unreadCount/
      );
    }
  });

  it('both read the count from the context', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = process.cwd();

    for (const file of [
      'client/src/components/common/Bell.tsx',
      'client/src/components/sidebar/Sidebar.tsx',
    ]) {
      const source = fs.readFileSync(path.join(root, file), 'utf-8');
      expect(source, `${file} does not use the context`).toMatch(
        /useNotifications\(\)/
      );
    }
  });
});
