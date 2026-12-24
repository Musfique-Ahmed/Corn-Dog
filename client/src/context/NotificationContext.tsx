import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api } from '@/lib/api';
import { useSession } from './SessionContext';

/**
 * F4-T10 — one source for the unread announcement count.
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
 * one number is two things that can disagree: the bell and the
 * sidebar's Inbox row could show different counts, and each request
 * was a separate query the server had to answer.
 *
 * **The fix.** A context owns the count, the stream, and the
 * stream's connection state. Both components read the count from it.
 *
 * **The timer runs only while the stream is down.** The stream is
 * the fast path: the server pushes an `announcement` event the moment
 * one is posted, and the count is refreshed when that arrives.
 * Polling while the stream is connected is a second mechanism doing
 * the same job — the thing this task exists to remove. When the
 * stream drops, the timer takes over so the badge goes stale
 * gracefully rather than freezing at whatever it was.
 */

export interface NotificationState {
  /** The number of unread announcements. */
  count: number;
  /**
   * Whether the server's event stream is currently connected.
   *
   * `null` until the first connection attempt has resolved — the
   * stream has neither connected nor failed yet.
   */
  connected: boolean | null;
  /** Re-reads the count now. */
  refresh: () => void;
}

const NotificationContext = createContext<NotificationState>({
  count: 0,
  connected: null,
  refresh: () => {},
});

export function useNotifications(): NotificationState {
  return useContext(NotificationContext);
}

/** How often the count is re-read while the stream is down. */
export const POLL_INTERVAL_MS = 30_000;

export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const [count, setCount] = useState(0);
  const [connected, setConnected] = useState<boolean | null>(null);

  /**
   * F4-T17 — the notification stream is session-scoped, so it is only
   * opened for a signed-in user.
   *
   * The unread count and the event stream both belong to a user. The
   * server answers `/api/announcements/unread-count` with 401 when
   * there is no session, and `/api/notifications/stream` with 401 as
   * well.
   *
   * The `EventSource` is the worse of the two, because **the browser
   * reconnects it automatically**. An anonymous visitor — which is what
   * a real deployment shows on the first visit — had a stream that was
   * opened, refused with 401, reconnected, refused again, and so on,
   * for as long as the page was open. Each attempt was a request the
   * server had to answer and refuse.
   *
   * The stream is now opened only while there is a session. The
   * unread count is read under the same condition.
   */
  const { user } = useSession();
  const sessionUserId = user?.id ?? null;

  // One request at a time. Two overlapping requests could resolve out
  // of order and leave the badge showing the older number.
  const inFlightRef = useRef(false);

  const refresh = useCallback(() => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    api
      .announcements
      .unreadCount()
      .then((r) => {
        setCount(Number(r?.count ?? 0));
      })
      .catch(() => {
        /* swallow — keep the prior count visible */
      })
      .finally(() => {
        inFlightRef.current = false;
      });
  }, []);

  /**
   * The stream.
   *
   * The stream is opened once. Its `open`, `ready` and `error`
   * events move `connected`, and the timer effect below reads that
   * state — so the stream and the timer never both run.
   */
  useEffect(() => {
    // No session — the stream is session-scoped, and the browser would
    // reconnect it against a 401 for the life of the page.
    if (!sessionUserId) {
      setConnected(null);
      return undefined;
    }
    let es: EventSource | null = null;
    let closed = false;

    try {
      es = new EventSource('/api/notifications/stream');
    } catch {
      // The browser does not support EventSource, or the constructor
      // threw. The timer is the fallback.
      setConnected(false);
      return undefined;
    }

    es.addEventListener('open', () => {
      if (!closed) setConnected(true);
    });

    // The server sends a `ready` event as soon as the stream is
    // established. Some browsers only fire `open` for the HTTP
    // response, so both are handled.
    es.addEventListener('ready', () => {
      if (!closed) setConnected(true);
    });

    es.addEventListener('announcement', () => {
      refresh();
    });

    es.addEventListener('error', () => {
      // EventSource reconnects on its own. Until it does, the timer
      // keeps the badge fresh.
      if (!closed) setConnected(false);
    });

    return () => {
      closed = true;
      if (es) es.close();
    };
  }, [refresh, sessionUserId]);

  /**
   * The timer — the fallback for when the stream is down.
   *
   * It runs only while `connected` is false. While the stream is up,
   * the server pushes the count and there is nothing for a timer to
   * do. This is the whole point of the task: one mechanism owns the
   * count at any moment.
   */
  useEffect(() => {
    if (connected !== false) return undefined;
    // A tab nobody is looking at does not poll: on a host without the
    // stream that would keep the database awake for nothing.
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') refresh();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [connected, refresh]);

  /**
   * The initial read, and the Inbox page's request for a refresh.
   *
   * The Inbox page marks announcements as read and dispatches
   * `trustcal:refresh-unread`. It used to dispatch this event at the
   * Sidebar; now the owner of the count is the one that listens.
   */
  useEffect(() => {
    // The count belongs to a session too — the endpoint answers 401
    // without one.
    if (!sessionUserId) {
      setCount(0);
      return undefined;
    }
    refresh();
    const onRefresh = () => refresh();
    window.addEventListener('trustcal:refresh-unread', onRefresh);
    return () => {
      window.removeEventListener('trustcal:refresh-unread', onRefresh);
    };
  }, [refresh, sessionUserId]);

  const value = useMemo<NotificationState>(
    () => ({ count, connected, refresh }),
    [count, connected, refresh]
  );

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
}
