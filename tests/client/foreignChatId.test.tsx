import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import React from 'react';

import { SessionProvider } from '@/context/SessionContext';
import { NotificationProvider } from '@/context/NotificationContext';
import { CohortProvider } from '@/context/CohortContext';
import { AudiobookProvider } from '@/components/audiobook/AudiobookContext';
import { ToastProvider } from '@/components/common/Toaster';
import { AppInner } from '@/App';
import { ApiError } from '@/lib/api';

/**
 * F4-T18 — a chat id that this session cannot read.
 *
 * **The defect.** The chat page's create-or-load effect had no
 * `try`/`catch`, and the intelligence panel was handed the chat id
 * **straight out of the URL**. Two consequences, both observed in a
 * browser:
 *
 *   1. A request for a chat the session does not own answers **404** —
 *      deliberately, so the answer does not confirm that the chat
 *      exists. The effect had no handler for it, so the rejection
 *      escaped as an **unhandled rejection**: the browser reported
 *      `ApiError: Chat not found` on the page-error channel, and no
 *      user-facing code path ever saw it.
 *
 *   2. The panel requested the chat's resources **for itself**, in
 *      parallel with the chat page's own request — a second request
 *      for a fact the page had already loaded, taken at a different
 *      moment, so the two copies could disagree.
 *
 * The trigger is ordinary: a link to a chat in another account, or an
 * id left in the address bar after a persona switch.
 *
 * **The properties pinned here:**
 *
 *   1. An unreadable chat does not raise an unhandled rejection — the
 *      page falls back to a chat this session *can* read.
 *   2. The intelligence panel is given the chat the page resolved, not
 *      the chat the URL asked for. It never asks about a chat the
 *      session cannot read.
 *   3. The panel does not fetch the chat's resources a second time
 *      when the page has already loaded them.
 *   4. A chat the session *can* read is still loaded normally.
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
  user: { id: 'u-1', email: 'teacher@example.test', name: 'Teacher', role: 'teacher' as const },
  role: 'teacher' as const,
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
  email: 'teacher@example.test',
  name: 'Teacher',
  role: 'teacher' as const,
  subjects: [],
};

/**
 * The routes a signed-in teacher's page load touches.
 *
 * The double models the server's actual behaviour for a chat the caller
 * does not own:
 *
 *   - `GET /chats` answers with the chats this session owns.
 *   - The endpoints for a chat it does not own answer **404**, which is
 *     the server's deliberate answer — so the answer does not confirm
 *     that the chat exists.
 *   - `POST /chats` creates a chat, and it then appears in the list —
 *     so the fallback path is exercised the way it is in the server.
 *
 * `listedButUnreadable` models the **race** the browser actually
 * showed: the chat list was answered under one session and the chat's
 * messages under the next, so the list named a chat the new session
 * could not read. That is how the unhandled rejection was reached.
 */
function teacherRoutes(
  options: {
    /** The chats `GET /chats` answers with. */
    listed?: Array<{ id: string; title: string; mode: string }>;
    /**
     * Whether the **listed** chats' endpoints answer 404.
     *
     * This models the race: the list was answered under one session,
     * and the chat's own endpoints under the next — so the chat named
     * by the URL is in the list but cannot be read.
     */
    listedButUnreadable?: boolean;
  } = {}
): Record<string, RouteHandler> {
  const { listed, listedButUnreadable = false } = options;
  // The chats this session owns. `POST /chats` adds to it.
  const own = listed ?? [{ id: 'chat-own', title: 'My Chat', mode: 'study' }];

  const unreadable = (body: unknown) => ({
    status: 404,
    body: { ok: false, error: 'Chat not found', ...(body as object) },
  });

  return {
    '/auth/whoami': () => ({ status: 200, body: SIGNED_IN }),
    '/profile': () => ({ status: 200, body: PROFILE }),
    '/preferences': () => ({ status: 200, body: PREFS }),
    '/resources': () => ({ status: 200, body: [] }),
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
    '/chats': (init) => {
      if (init?.method === 'POST') {
        const created = { id: 'chat-new', title: 'New Chat', mode: 'study' };
        own.push(created);
        return { status: 200, body: created };
      }
      return { status: 200, body: own };
    },
    '/chats/chat-own/messages': () =>
      listedButUnreadable ? unreadable({}) : { status: 200, body: [] },
    '/chats/chat-own/resources': () =>
      listedButUnreadable ? unreadable({}) : { status: 200, body: [] },
    '/chats/chat-new/messages': () => ({ status: 200, body: [] }),
    '/chats/chat-new/resources': () => ({ status: 200, body: [] }),
    // A chat that is in the list but cannot be read — the race.
    '/chats/chat-raced/messages': () => unreadable({}),
    '/chats/chat-raced/resources': () => unreadable({}),
    // The chat named by the URL — another account's chat.
    '/chats/chat-foreign/messages': () => unreadable({}),
    '/chats/chat-foreign/resources': () => unreadable({}),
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
    '/analytics/usage': () => ({ status: 200, body: { totals: {}, daily: [] } }),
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
  };
}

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

/**
 * Lets every pending effect settle.
 *
 * The assertions are about what the application *asked for* and about
 * rejections that escaped, so the test has to wait for the round of
 * effects to finish before it looks. `act` wraps the wait so the state
 * updates those effects cause are flushed inside the test rather than
 * after it.
 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 100));
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  // A deep link to a chat in another account.
  window.location.hash = '#/chat/chat-foreign';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// 1. A chat named by the URL that this session cannot read
// ---------------------------------------------------------------------------

describe('a chat this session cannot read', () => {
  it('does not raise an unhandled rejection', async () => {
    // Vitest fails the test if an unhandled rejection escapes. The
    // effect used to let one out, and the browser reported it as
    // `ApiError: Chat not found`.
    const rejections: unknown[] = [];
    const onRejection = (e: PromiseRejectionEvent) => {
      rejections.push(e.reason);
      e.preventDefault();
    };
    window.addEventListener('unhandledrejection', onRejection);
    try {
      renderApp(teacherRoutes());
      await waitFor(() => {
        expect(screen.getByTestId('route-announcer')).toBeInTheDocument();
      });
      // Let every effect settle before asserting.
      await settle();
      expect(rejections).toEqual([]);
    } finally {
      window.removeEventListener('unhandledrejection', onRejection);
    }
  });

  it('falls back to a chat the session can read', async () => {
    const { calls } = renderApp(teacherRoutes());

    // The URL named a chat that is not in this session's list, so the
    // page creates one of its own — and that is the chat it shows.
    await waitFor(() => {
      expect(calls).toContain('/chats');
    });
    await settle();

    // The foreign chat's endpoints were never asked about: the page
    // knew from the list that the chat was not this session's.
    expect(calls).not.toContain('/chats/chat-foreign/messages');
    expect(calls).not.toContain('/chats/chat-foreign/resources');
  });
});

// ---------------------------------------------------------------------------
// 2. The race: the list is answered under one session, the chat under
//    the next
// ---------------------------------------------------------------------------

describe('a chat that becomes unreadable mid-load', () => {
  // The chat named by the URL IS in the list — the list was answered
  // under the previous session's cookie — but its own endpoints are
  // answered under the next one, so they refuse. This is the case the
  // browser actually showed.
  function racedRoutes() {
    return teacherRoutes({
      listed: [{ id: 'chat-raced', title: 'Raced Chat', mode: 'study' }],
      listedButUnreadable: true,
    });
  }

  beforeEach(() => {
    window.location.hash = '#/chat/chat-raced';
  });

  it('does not raise an unhandled rejection', async () => {
    const rejections: unknown[] = [];
    const onRejection = (e: PromiseRejectionEvent) => {
      rejections.push(e.reason);
      e.preventDefault();
    };
    window.addEventListener('unhandledrejection', onRejection);
    try {
      renderApp(racedRoutes());
      await waitFor(() => {
        expect(screen.getByTestId('route-announcer')).toBeInTheDocument();
      });
      await settle();
      expect(rejections).toEqual([]);
    } finally {
      window.removeEventListener('unhandledrejection', onRejection);
    }
  });

  it('falls back to a chat the session can read', async () => {
    // The chat named by the URL was in the list, so the page committed
    // to it — and then the server refused it. The page must not stay
    // on a chat it cannot read; it has to end up on one it can.
    const { calls } = renderApp(racedRoutes());

    await waitFor(() => {
      expect(calls).toContain('/chats/chat-raced/messages');
    });
    await settle();

    // A chat was created, and its contents were loaded — that is the
    // chat the page ended up showing.
    expect(calls).toContain('/chats/chat-new/messages');
  });
});

// ---------------------------------------------------------------------------
// 3. The panel is given the resolved chat, not the requested one
// ---------------------------------------------------------------------------

describe('the intelligence panel', () => {
  it('never asks about a chat the session cannot read', async () => {
    const { calls } = renderApp(teacherRoutes());

    await waitFor(() => {
      expect(calls).toContain('/chats');
    });
    await settle();

    expect(calls).not.toContain('/chats/chat-foreign/resources');
  });

  it('does not fetch the chat resources a second time', async () => {
    window.location.hash = '#/chat/chat-own';
    const { calls } = renderApp(teacherRoutes());

    await waitFor(() => {
      expect(calls).toContain('/chats/chat-own/resources');
    });
    await settle();

    // The chat page loaded them once. The panel used to load them
    // again for itself — two requests for one fact.
    const count = calls.filter((c) => c === '/chats/chat-own/resources').length;
    expect(count).toBe(1);
  });

  it('treats a chat it cannot read as a chat with no resources', async () => {
    // The panel asks for the chat's resources when it has not been
    // given them. A 404 is the server's answer to "this chat is not
    // yours" — it is not a failure the panel should raise, and it must
    // not become an unhandled rejection.
    //
    // The panel is mounted on its own here, because that is the unit
    // that owns the request.
    const rejections: unknown[] = [];
    const onRejection = (e: PromiseRejectionEvent) => {
      rejections.push(e.reason);
      e.preventDefault();
    };
    window.addEventListener('unhandledrejection', onRejection);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const api = (await import('@/lib/api')).api;
      vi.spyOn(api, 'listResources').mockResolvedValue([] as any);
      vi.spyOn(api, 'practiceStats').mockResolvedValue({} as any);
      vi.spyOn(api, 'usage').mockResolvedValue({} as any);
      vi.spyOn(api, 'learningBalance').mockResolvedValue({} as any);
      vi.spyOn(api, 'insights').mockResolvedValue([] as any);
      vi.spyOn(api, 'getChatResources').mockRejectedValue(
        new ApiError('Chat not found', 404, { ok: false, error: 'Chat not found' })
      );

      const { IntelligencePanel } = await import(
        '@/components/intelligence/IntelligencePanel'
      );
      render(<IntelligencePanel chatId="chat-foreign" />);

      await settle();

      // No rejection escaped...
      expect(rejections).toEqual([]);
      // ...the panel is still on screen, showing no resources...
      expect(screen.getByLabelText('Intelligence panel')).toBeInTheDocument();
      expect(screen.getByText(/no resources selected/i)).toBeInTheDocument();
      // ...and the failure was **not** reported as an error. "This chat
      // is not yours" is not something the user did wrong and not
      // something they can act on, so it is not logged as a fault.
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('unhandledrejection', onRejection);
      vi.restoreAllMocks();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. A chat the session can read is unaffected
// ---------------------------------------------------------------------------

describe('a chat this session can read', () => {
  it('is loaded, and its resources are fetched once', async () => {
    window.location.hash = '#/chat/chat-own';
    const { calls } = renderApp(teacherRoutes());

    await waitFor(() => {
      expect(calls).toContain('/chats/chat-own/messages');
    });
    await settle();

    expect(calls.filter((c) => c === '/chats/chat-own/resources').length).toBe(1);
    expect(calls).not.toContain('/chats/chat-foreign/messages');
  });
});
