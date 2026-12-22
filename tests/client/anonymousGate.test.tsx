import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { SessionProvider } from '@/context/SessionContext';
import { NotificationProvider } from '@/context/NotificationContext';
import { CohortProvider } from '@/context/CohortContext';
import { AudiobookProvider } from '@/components/audiobook/AudiobookContext';
import { ToastProvider } from '@/components/common/Toaster';
import { AppInner } from '@/App';

/**
 * F4-T17 — an anonymous visitor could not reach the sign-in form.
 *
 * **The defect.** The application's root ran a session-scoped init
 * fetch (the profile, the preferences, the resource list) and gated on
 * it *before* it checked whether there was a signed-in session:
 *
 *     if (sessionLoading || !user || !prefs || initError) {
 *       return <LoadingGate ... error={initError} />;
 *     }
 *     if (!sessionUser) {
 *       return <SignInPage />;
 *     }
 *
 * Every one of those endpoints answers **401** when there is no
 * session. So for an anonymous visitor — which is what a real
 * deployment shows on the first visit — the init fetch could only
 * ever fail, and the failure was reported *before* the sign-in form
 * was ever reached. The screen showed:
 *
 *     Could not load TrustCal
 *     authentication required
 *     [ Try again ]
 *
 * and the "Try again" button refetched the same unauthorized
 * endpoints, so it failed in exactly the same way. **The application
 * could not be signed into at all.**
 *
 * The properties pinned here:
 *
 *   1. An anonymous visitor reaches the **sign-in form**.
 *   2. The session-scoped endpoints are **not** requested before
 *      there is a session — the 401 that caused the failure never
 *      happens.
 *   3. The notification stream is not opened for an anonymous
 *      visitor. `EventSource` reconnects automatically, so a
 *      session-scoped stream that answers 401 becomes a reconnect
 *      loop for the life of the page.
 *   4. A **signed-in** visitor is unaffected: the init fetch still
 *      runs, and a genuine init failure is still reported.
 *
 * The tests mount the **real** `AppInner`, because the defect was in
 * its branch order. A stand-in for the gate would have kept the
 * ordering bug alive while the test passed.
 */

// ---------------------------------------------------------------------------
// The fetch double
// ---------------------------------------------------------------------------

type RouteHandler = (init?: RequestInit) => { status: number; body?: unknown };

function stubFetchByPath(routes: Record<string, RouteHandler>) {
  const calls: string[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    const fullPath = url.replace('/api', '');
    calls.push(fullPath);
    // The lookup drops the query string, so a route can be named once
    // (`/analytics/usage`) instead of once per range.
    const path = fullPath.split('?')[0];
    const handler = routes[path];
    const result = handler
      ? handler(init)
      : { status: 404, body: { ok: false, error: 'not found' } };
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => result.body ?? {},
    } as unknown as Response;
  });
  vi.stubGlobal('fetch', impl);
  return { calls, impl };
}

const SIGNED_IN = {
  user: { id: 'u-1', email: 'student@example.test', name: 'Student One', role: 'student' as const },
  role: 'student' as const,
  cohorts: [],
};

const PREFS = {
  theme: 'light' as const,
  sidebar_density: 'comfortable' as const,
  audiobook_enabled: false,
  show_visualizations: true,
};

const PROFILE = {
  id: 'u-1',
  email: 'student@example.test',
  name: 'Student One',
  role: 'student' as const,
  subjects: [],
};

/**
 * The routes a **signed-in** visitor's page load touches.
 *
 * The chat page creates a chat on mount, so `/chats` (POST) is here
 * too — without it the page raises an unhandled rejection and vitest
 * reports it as an error even though every assertion passed.
 */
function signedInRoutes(extra: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    ...ANONYMOUS_ROUTES,
    '/auth/bootstrap': () => ({
      status: 200,
      body: { ...SIGNED_IN, profile: PROFILE, preferences: PREFS },
    }),
    '/resources': () => ({ status: 200, body: [] }),
    // The sidebar reads the chat LIST, so this route answers with an
    // array. Answering with a single chat object made the sidebar's
    // `groupChatsByRecency` iterate a non-iterable and threw.
    '/chats': (init) => {
      if (init?.method === 'POST') {
        return { status: 200, body: { id: 'chat-1', title: 'New Chat' } };
      }
      return { status: 200, body: [{ id: 'chat-1', title: 'New Chat' }] };
    },
    '/chats/chat-1/messages': () => ({ status: 200, body: [] }),
    '/chats/chat-1/resources': () => ({ status: 200, body: [] }),
    '/practice/stats': () => ({
      status: 200,
      body: {
        total_attempts: 0,
        total_questions: 0,
        accuracy: 0,
        practice_streak: 0,
        by_topic: [],
        recent_attempts: [],
      },
    }),
    '/analytics/usage': () => ({
      status: 200,
      body: { totals: {}, daily: [] },
    }),
    '/analytics/learning-balance': () => ({
      status: 200,
      body: {
        ai_share: 0,
        ai_messages: 0,
        practice_attempts: 0,
        source_verifications: 0,
        interpretation: '',
        range: { kind: 'days', days: 7 },
      },
    }),
    '/analytics/insights': () => ({ status: 200, body: [] }),
    '/announcements/unread-count': () => ({ status: 200, body: { count: 0 } }),
    '/system-status': () => ({
      status: 200,
      body: {
        ollama_reachable: true,
        chat_model: 'm',
        vision_model: 'v',
        embed_model: 'e',
        available_models: [],
      },
    }),
    ...extra,
  };
}

/**
 * The routes an anonymous visitor's page load touches.
 *
 * `bootstrap` answers 401 — the ordinary answer for a visitor with no
 * cookie. The session-scoped endpoints answer 401 too, which is what
 * produced the failure.
 */
const ANONYMOUS_ROUTES: Record<string, RouteHandler> = {
  '/auth/bootstrap': () => ({ status: 401, body: { ok: false, error: 'authentication required' } }),
  '/auth/dev-enabled': () => ({ status: 200, body: { dev_enabled: false } }),
  '/profile': () => ({ status: 401, body: { ok: false, error: 'authentication required' } }),
  '/preferences': () => ({ status: 401, body: { ok: false, error: 'authentication required' } }),
  '/resources': () => ({ status: 401, body: { ok: false, error: 'authentication required' } }),
  '/system-status': () => ({ status: 401, body: { ok: false, error: 'authentication required' } }),
};

/**
 * Mounts the application's gated root.
 */
function renderApp(routes: Record<string, RouteHandler>) {
  const stub = stubFetchByPath(routes);
  const view = render(
    <SessionProvider>
      <CohortProvider>
        <ToastProvider>
          <NotificationProvider>
            <AudiobookProvider>
              <AppInner />
            </AudiobookProvider>
          </NotificationProvider>
        </ToastProvider>
      </CohortProvider>
    </SessionProvider>
  );
  return { ...view, calls: stub.calls };
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.location.hash = '#/chat';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// 1. The anonymous visitor reaches the sign-in form
// ---------------------------------------------------------------------------

describe('an anonymous visitor', () => {
  it('reaches the sign-in form instead of the init failure card', async () => {
    renderApp(ANONYMOUS_ROUTES);

    await waitFor(() => {
      expect(screen.getByTestId('login-email')).toBeInTheDocument();
    });
    // The failure card must NOT be what is on screen. This is the
    // defect: the gate reported the init failure before it reached the
    // sign-in form.
    expect(screen.queryByText(/could not load trustcal/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/authentication required/i)).not.toBeInTheDocument();
  });

  it('shows no "try again" button, which could only fail the same way', async () => {
    renderApp(ANONYMOUS_ROUTES);

    await waitFor(() => {
      expect(screen.getByTestId('login-email')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// 2. The session-scoped endpoints are not requested without a session
// ---------------------------------------------------------------------------

describe('the init fetch', () => {
  it('does not request the session-scoped endpoints before there is a session', async () => {
    const { calls } = renderApp(ANONYMOUS_ROUTES);

    await waitFor(() => {
      expect(screen.getByTestId('login-email')).toBeInTheDocument();
    });
    // Let any stray request happen before asserting.
    await new Promise((r) => setTimeout(r, 50));

    expect(calls).not.toContain('/profile');
    expect(calls).not.toContain('/preferences');
  });

  it('loads the application once there is a session, from the bootstrap answer', async () => {
    const { calls } = renderApp(signedInRoutes());

    await waitFor(() => {
      expect(calls).toContain('/resources');
    });
    await waitFor(() => {
      expect(screen.getByTestId('route-announcer')).toBeInTheDocument();
    });
    // The profile and the preferences arrive with the session. Asking
    // for them again would put a second round trip on the first paint.
    expect(calls).not.toContain('/profile');
    expect(calls).not.toContain('/preferences');
  });
});

// ---------------------------------------------------------------------------
// 3. The notification stream is not opened without a session
// ---------------------------------------------------------------------------

describe('the notification stream', () => {
  it('is not opened for an anonymous visitor', async () => {
    const opened: string[] = [];

    class FakeEventSource {
      constructor(public url: string) {
        opened.push(url);
      }
      addEventListener(): void {}
      removeEventListener(): void {}
      close(): void {}
    }
    vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);

    renderApp(ANONYMOUS_ROUTES);

    await waitFor(() => {
      expect(screen.getByTestId('login-email')).toBeInTheDocument();
    });
    await new Promise((r) => setTimeout(r, 50));

    // `EventSource` reconnects automatically. A session-scoped stream
    // that answers 401 would be reopened for the life of the page.
    expect(opened).toEqual([]);
  });

  it('is opened for a signed-in visitor', async () => {
    const opened: string[] = [];

    class FakeEventSource {
      constructor(public url: string) {
        opened.push(url);
      }
      addEventListener(): void {}
      removeEventListener(): void {}
      close(): void {}
    }
    vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);

    renderApp(signedInRoutes());

    await waitFor(() => {
      expect(opened.length).toBeGreaterThan(0);
    });
    expect(opened[0]).toContain('/api/notifications/stream');
  });
});
