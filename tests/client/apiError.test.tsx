import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { api, ApiError, NetworkError, NO_RESPONSE_MESSAGE } from '@/lib/api';
import { SignInPage } from '@/pages/SignInPage';
import { SessionContext, type SessionState } from '@/context/SessionContext';

/**
 * F4-T3 — the interface says what happened.
 *
 * The defect: the request helper threw a plain `Error` whose message
 * was the server's `error` string, and threw the **status code away**.
 * Two branches in the sign-in page read it —
 *
 *     const status: number | undefined = err?.status;
 *     status === 401 ? 'Invalid email or password.' : (err?.message ?? …)
 *
 * — and a plain `Error` has no `status` property, so `err?.status` was
 * always `undefined`. **Both branches were dead.** The page showed the
 * server's raw string instead of the messages it was written for.
 *
 * The properties pinned here:
 *
 *   1. A wrong password shows the designed message, not the server's
 *      raw string.
 *   2. A duplicate email shows the designed message, not the server's
 *      raw string.
 *   3. The raised failure carries the response's status code.
 *   4. A failure with no server response carries a readable message
 *      that names no internal detail.
 */

// ---------------------------------------------------------------------------
// The fetch double
// ---------------------------------------------------------------------------

/**
 * A response the fetch double will answer with.
 */
interface StubbedResponse {
  /** The status code. */
  status: number;
  /** The body, serialised as JSON. */
  body?: unknown;
  /** Whether the body is not valid JSON. */
  invalidJson?: boolean;
}

/**
 * Installs a fetch double that answers with the given response.
 *
 * The double records the calls, so a test can assert which endpoint
 * was reached as well as what it answered with.
 */
function stubFetch(response: StubbedResponse) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    calls.push({ url, init });
    const text =
      response.invalidJson === true
        ? 'not json at all'
        : JSON.stringify(response.body ?? {});
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => JSON.parse(text),
    } as unknown as Response;
  });
  vi.stubGlobal('fetch', impl);
  return { calls, impl };
}

/**
 * The session state the sign-in page is rendered against.
 *
 * The page needs `signInWithPassword` and `signUp` — those are the
 * calls that reach the server, and therefore the calls whose failures
 * are under test. They are wired to the same `api` calls the real
 * provider makes, so the failure the test stubs is the failure the
 * page sees.
 */
function sessionState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    user: null,
    role: null,
    cohorts: [],
    loading: false,
    prefs: null,
    signIn: async () => {},
    signInWithPassword: (email, password) => api.auth.login(email, password),
    signUp: (input) => api.auth.signup(input),
    signOut: async () => {},
    refresh: async () => {},
    sessionError: null,
    ...overrides,
  };
}

/**
 * Renders the sign-in page against a session state.
 */
function renderSignIn(state: SessionState = sessionState()) {
  return render(
    <SessionContext.Provider value={state}>
      <SignInPage />
    </SessionContext.Provider>
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AC-3.3 — the raised failure carries the status
// ---------------------------------------------------------------------------

describe('the raised failure', () => {
  it('carries the response status code', async () => {
    stubFetch({ status: 401, body: { ok: false, error: 'invalid credentials' } });

    await expect(api.auth.login('student@example.test', 'wrong-password')).rejects.toSatisfy(
      (err: unknown) => {
        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).status).toBe(401);
        return true;
      }
    );
  });

  it('carries a conflict status too', async () => {
    stubFetch({ status: 409, body: { ok: false, error: 'email already registered' } });

    await expect(
      api.auth.signup({ name: 'Student', email: 'taken@example.test', password: 'password123' })
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(409);
      return true;
    });
  });

  it('carries the parsed body', async () => {
    stubFetch({ status: 400, body: { ok: false, error: 'bad request', detail: 'x' } });

    await expect(api.getProfile()).rejects.toSatisfy((err: unknown) => {
      const apiError = err as ApiError;
      expect(apiError.body).toEqual({ ok: false, error: 'bad request', detail: 'x' });
      return true;
    });
  });

  it('is an Error, so the existing catch sites still work', async () => {
    stubFetch({ status: 500, body: { ok: false, error: 'server fault' } });

    await expect(api.getProfile()).rejects.toBeInstanceOf(Error);
  });
});

// ---------------------------------------------------------------------------
// AC-3.4 — a failure with no response
// ---------------------------------------------------------------------------

describe('a failure with no server response', () => {
  it('carries a readable message naming no internal detail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    await expect(api.getProfile()).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(NetworkError);
      const message = (err as Error).message;
      expect(message).toBe(NO_RESPONSE_MESSAGE);
      // The message must not leak the underlying fault's wording.
      expect(message).not.toMatch(/failed to fetch/i);
      expect(message).not.toMatch(/TypeError/i);
      return true;
    });
  });

  it('has no status, so a caller cannot mistake it for a server answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    await expect(api.getProfile()).rejects.toSatisfy((err: unknown) => {
      expect((err as { status?: number }).status).toBeUndefined();
      return true;
    });
  });

  it('reads sensibly when the body is not JSON', async () => {
    stubFetch({ status: 502, invalidJson: true });

    await expect(api.getProfile()).rejects.toSatisfy((err: unknown) => {
      const apiError = err as ApiError;
      expect(apiError.status).toBe(502);
      expect(apiError.message).toBe('Request failed (502)');
      return true;
    });
  });
});

// ---------------------------------------------------------------------------
// AC-3.1 — the invalid-credentials branch is reachable
// ---------------------------------------------------------------------------

describe('the sign-in page', () => {
  it('shows the designed invalid-credentials message for a wrong password', async () => {
    stubFetch({ status: 401, body: { ok: false, error: 'invalid credentials' } });
    const user = userEvent.setup();
    renderSignIn();

    await user.type(screen.getByTestId('login-email'), 'student@example.test');
    await user.type(screen.getByTestId('login-password'), 'wrong-password');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByText('Invalid email or password.')).toBeInTheDocument();
    });
  });

  it('does not show the server\'s raw string for a wrong password', async () => {
    stubFetch({ status: 401, body: { ok: false, error: 'invalid credentials' } });
    const user = userEvent.setup();
    renderSignIn();

    await user.type(screen.getByTestId('login-email'), 'student@example.test');
    await user.type(screen.getByTestId('login-password'), 'wrong-password');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByText('Invalid email or password.')).toBeInTheDocument();
    });
    expect(screen.queryByText('invalid credentials')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// AC-3.2 — the existing-account branch is reachable
// ---------------------------------------------------------------------------

describe('the sign-up page', () => {
  it('shows the designed existing-account message for a duplicate email', async () => {
    stubFetch({ status: 409, body: { ok: false, error: 'email already registered' } });
    const user = userEvent.setup();
    renderSignIn();

    await user.click(screen.getByRole('tab', { name: /sign up/i }));

    await user.type(screen.getByTestId('signup-name'), 'Student');
    await user.type(screen.getByTestId('signup-email'), 'taken@example.test');
    await user.type(screen.getByTestId('signup-password'), 'password123');
    await user.click(screen.getByTestId('signup-submit'));

    await waitFor(() => {
      expect(
        screen.getByText('An account with that email already exists. Try logging in.')
      ).toBeInTheDocument();
    });
  });

  it('does not show the server\'s raw string for a duplicate email', async () => {
    stubFetch({ status: 409, body: { ok: false, error: 'email already registered' } });
    const user = userEvent.setup();
    renderSignIn();

    await user.click(screen.getByRole('tab', { name: /sign up/i }));

    await user.type(screen.getByTestId('signup-name'), 'Student');
    await user.type(screen.getByTestId('signup-email'), 'taken@example.test');
    await user.type(screen.getByTestId('signup-password'), 'password123');
    await user.click(screen.getByTestId('signup-submit'));

    await waitFor(() => {
      expect(
        screen.getByText('An account with that email already exists. Try logging in.')
      ).toBeInTheDocument();
    });
    expect(screen.queryByText('email already registered')).not.toBeInTheDocument();
  });
});
