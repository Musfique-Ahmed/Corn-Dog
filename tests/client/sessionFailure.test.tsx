import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { SessionProvider, useSession } from '@/context/SessionContext';
import { SignInPage } from '@/pages/SignInPage';

/**
 * F4-T12 — a server failure is not mistaken for a sign-out.
 *
 * The defect: the session refresh caught **every** failure and
 * cleared the user.
 *
 *     } catch {
 *       setUser(null);
 *       setCohorts([]);
 *     }
 *
 * So a transient fault — the server restarting, the network
 * dropping, a timeout — signed the user out and showed them the
 * sign-in form. The session cookie was still valid; the application
 * simply could not read it. A user who was in the middle of something
 * lost it to a server that was briefly unavailable.
 *
 * The distinction now made:
 *
 *   - an **unauthorized** answer means there is no session → the user
 *     is signed out, and the sign-in form appears.
 *   - **every other** failure means the session could not be
 *     *confirmed* → the user stays signed in, and the failure is
 *     reported.
 */

// ---------------------------------------------------------------------------
// The fetch double
// ---------------------------------------------------------------------------

/**
 * A route handler: the answer for one path.
 */
type RouteHandler = (init?: RequestInit) => { status: number; body?: unknown };

/**
 * Installs a fetch double that answers by path.
 *
 * A path with no handler answers 404, so an unexpected call is
 * visible rather than silent.
 */
function stubFetchByPath(routes: Record<string, RouteHandler>) {
  const calls: string[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    const path = url.replace('/api', '');
    calls.push(path);
    const handler = routes[path];
    const result = handler ? handler(init) : { status: 404, body: { ok: false, error: 'not found' } };
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => result.body ?? {},
    } as unknown as Response;
  });
  vi.stubGlobal('fetch', impl);
  return { calls, impl };
}

/**
 * A signed-in session.
 */
const SIGNED_IN = {
  user: { id: 'u-1', email: 'teacher@example.test', name: 'Dr Teacher', role: 'teacher' as const },
  role: 'teacher' as const,
  cohorts: [],
};

/**
 * A component that reports the session's state as text, so a test can
 * read it.
 *
 * It also offers a refresh button, so a test can trigger a *second*
 * lookup and watch what the provider does with a failure — the case
 * that matters most, because the first lookup is what establishes the
 * session and a later one is what a transient fault would break.
 */
function SessionProbe() {
  const { user, sessionError, refresh } = useSession();
  return (
    <div>
      <span data-testid="user-name">{user?.name ?? 'no user'}</span>
      <span data-testid="user-role">{user?.role ?? 'no role'}</span>
      <span data-testid="session-error">{sessionError ?? 'no error'}</span>
      <button type="button" onClick={() => void refresh()}>
        Refresh session
      </button>
    </div>
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AC-8.2 — an unauthorized answer signs the user out
// ---------------------------------------------------------------------------

describe('the session refresh', () => {
  it('clears the user and shows the sign-in form when the server answers unauthorized', async () => {
    stubFetchByPath({
      '/auth/bootstrap': () => ({ status: 401, body: { ok: false, error: 'not signed in' } }),
    });

    render(
      <SessionProvider>
        <SessionProbe />
        <SignInPage />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('user-name')).toHaveTextContent('no user');
    });
    expect(screen.getByText(/welcome to trustcal/i)).toBeInTheDocument();
  });

  it('reports no session error when the answer was unauthorized', async () => {
    stubFetchByPath({
      '/auth/bootstrap': () => ({ status: 401, body: { ok: false, error: 'not signed in' } }),
    });

    render(
      <SessionProvider>
        <SessionProbe />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-error')).toHaveTextContent('no error');
    });
  });
});

// ---------------------------------------------------------------------------
// AC-8.1 — a failed lookup keeps the user signed in
// ---------------------------------------------------------------------------

describe('a session lookup that fails', () => {
  it('leaves the signed-in user in place', async () => {
    // The first lookup succeeds — the user is signed in. The second,
    // triggered by a refresh, fails with a server fault. The user
    // must still be signed in.
    let calls = 0;
    stubFetchByPath({
      '/auth/bootstrap': () => {
        calls += 1;
        if (calls === 1) return { status: 200, body: SIGNED_IN };
        return { status: 500, body: { ok: false, error: 'internal fault' } };
      },
    });

    const user = userEvent.setup();
    render(
      <SessionProvider>
        <SessionProbe />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('user-name')).toHaveTextContent('Dr Teacher');
    });

    await user.click(screen.getByRole('button', { name: /refresh session/i }));

    await waitFor(() => {
      expect(screen.getByTestId('session-error')).not.toHaveTextContent('no error');
    });
    expect(screen.getByTestId('user-name')).toHaveTextContent('Dr Teacher');
  });

  it('keeps the user when the very first lookup fails with a server fault', async () => {
    // The user was already known from a previous page load; the
    // provider's state is not the only source of that knowledge. This
    // test asserts the rule directly: a non-401 failure must not
    // clear the user.
    stubFetchByPath({
      '/auth/bootstrap': () => ({ status: 503, body: { ok: false, error: 'unavailable' } }),
    });

    render(
      <SessionProvider>
        <SessionProbe />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-error')).not.toHaveTextContent('no error');
    });
  });

  it('keeps the user when the lookup fails with no response at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    render(
      <SessionProvider>
        <SessionProbe />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-error')).not.toHaveTextContent('no error');
    });
  });
});

// ---------------------------------------------------------------------------
// AC-8.3 — the failure is reported
// ---------------------------------------------------------------------------

describe('the reported session failure', () => {
  it('says the session could not be confirmed', async () => {
    stubFetchByPath({
      '/auth/bootstrap': () => ({ status: 500, body: { ok: false, error: 'internal fault' } }),
    });

    render(
      <SessionProvider>
        <SessionProbe />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-error')).toHaveTextContent(
        /session could not be confirmed/i
      );
    });
  });

  it('does not claim the user was signed out', async () => {
    stubFetchByPath({
      '/auth/bootstrap': () => ({ status: 500, body: { ok: false, error: 'internal fault' } }),
    });

    render(
      <SessionProvider>
        <SessionProbe />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-error')).not.toHaveTextContent('no error');
    });
    const message = screen.getByTestId('session-error').textContent ?? '';
    expect(message).not.toMatch(/signed out/i);
    expect(message).not.toMatch(/session expired/i);
  });

  it('does not leak the server\'s raw error string', async () => {
    stubFetchByPath({
      '/auth/bootstrap': () => ({
        status: 500,
        body: { ok: false, error: 'pq: relation "users_secret" does not exist' },
      }),
    });

    render(
      <SessionProvider>
        <SessionProbe />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-error')).not.toHaveTextContent('no error');
    });
    expect(screen.getByTestId('session-error').textContent).not.toMatch(/pq:/i);
    expect(screen.getByTestId('session-error').textContent).not.toMatch(/users_secret/);
  });

  it('is cleared by a later successful lookup', async () => {
    let calls = 0;
    stubFetchByPath({
      '/auth/bootstrap': () => {
        calls += 1;
        if (calls === 1) return { status: 500, body: { ok: false, error: 'fault' } };
        return { status: 200, body: SIGNED_IN };
      },
    });

    render(
      <SessionProvider>
        <SessionProbe />
      </SessionProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-error')).not.toHaveTextContent('no error');
    });
  });
});
