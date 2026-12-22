import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { SessionProvider, useSession } from '@/context/SessionContext';
import { SignInPage } from '@/pages/SignInPage';

/**
 * F4-T2 — signing in lands the user in the application.
 *
 * The defect: the sign-in page made the authentication request itself
 * and then navigated.
 *
 *     const sess = await api.auth.login(email, password);
 *     navigateForRole(sess.role);
 *
 * There was no session **refresh**. The application's root renders the
 * sign-in form whenever the session's user is null, and the session's
 * user is only ever set by the refresh. So the navigation happened —
 * the URL changed, the role was chosen — and the page the user landed
 * on was **the sign-in form again**.
 *
 * The sign-in worked. The application simply never learned about it.
 *
 * The properties pinned here:
 *
 *   1. A successful sign-in shows the application shell, not the
 *      sign-in form.
 *   2. A successful sign-up shows the application shell.
 *   3. The shell shows the signed-in user's name and role.
 *   4. A teacher lands on the teacher surface.
 */

/**
 * A route handler.
 */
type RouteHandler = (init?: RequestInit) => { status: number; body?: unknown };

/**
 * Installs a fetch double that answers by path.
 */
function stubFetchByPath(routes: Record<string, RouteHandler>) {
  const calls: string[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    const path = url.replace('/api', '');
    calls.push(path);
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

/**
 * A signed-in session for a teacher.
 */
const TEACHER_SESSION = {
  user: {
    id: 'u-1',
    email: 'teacher@example.test',
    name: 'Dr Teacher',
    role: 'teacher' as const,
  },
  role: 'teacher' as const,
  cohorts: [],
};

/**
 * A signed-in session for a student.
 */
const STUDENT_SESSION = {
  user: {
    id: 'u-2',
    email: 'student@example.test',
    name: 'Student One',
    role: 'student' as const,
  },
  role: 'student' as const,
  cohorts: [],
};

/**
 * A stand-in for the application shell.
 *
 * The real `AppInner` fetches the profile and the preferences before
 * it renders anything, which would make every test here wait on three
 * more endpoints for no gain. What matters is that the shell appears
 * **instead of** the sign-in form, and what it shows.
 */
function ApplicationShell() {
  const { user, role } = useSession();
  if (!user) return null;
  return (
    <div data-testid="app-shell">
      <span data-testid="shell-user-name">{user.name}</span>
      <span data-testid="shell-user-role">{role}</span>
    </div>
  );
}

/**
 * Renders the sign-in page inside the real provider, with a shell
 * beside it.
 *
 * **The initial `bootstrap` answers "not signed in".** This matters more
 * than it looks. If the initial lookup answered with a signed-in
 * session, the provider would already hold a user before the sign-in
 * was attempted, the shell would already be on screen, and a test
 * that asserted "the shell appeared after signing in" would pass
 * whether or not the sign-in refreshed anything. The assertion would
 * be satisfied by the *mount*, not by the *fix*.
 *
 * So the session starts signed out, the sign-in is what makes it
 * signed in, and only the refresh after the sign-in can say so.
 */
function renderApp(routes: Record<string, RouteHandler>) {
  const stub = stubFetchByPath(routes);
  const view = render(
    <SessionProvider>
      <SignInPage />
      <ApplicationShell />
    </SessionProvider>
  );
  return { ...view, calls: stub.calls };
}

/**
 * The routes a sign-in test needs.
 *
 * The `bootstrap` handler answers "not signed in" **until** the
 * authentication has happened, and a signed-in session afterwards.
 *
 * The state is held in the closure rather than in a module-scoped
 * flag, so two tests can never see each other's authentication.
 */
function signInRoutes(session: unknown): {
  routes: Record<string, RouteHandler>;
  login: RouteHandler;
  signup: RouteHandler;
} {
  let authenticated = false;

  const bootstrap: RouteHandler = () =>
    authenticated
      ? { status: 200, body: session }
      : { status: 401, body: { ok: false, error: 'not signed in' } };

  // The authentication succeeds **and** sets the cookie, so the
  // refresh that follows finds a session.
  const login: RouteHandler = () => {
    authenticated = true;
    return { status: 200, body: session };
  };

  const signup: RouteHandler = login;

  const routes: Record<string, RouteHandler> = {
    '/auth/dev-enabled': () => ({ status: 200, body: { dev_enabled: false } }),
    '/auth/bootstrap': bootstrap,
    '/auth/login': login,
    '/auth/sign-up': signup,
  };

  return { routes, login, signup };
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.location.hash = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AC-2.1 — a successful sign-in shows the application
// ---------------------------------------------------------------------------

describe('a successful sign-in', () => {
  it('shows the application shell and not the sign-in form', async () => {
    const user = userEvent.setup();
    renderApp(signInRoutes(TEACHER_SESSION).routes);

    await user.type(screen.getByTestId('login-email'), 'teacher@example.test');
    await user.type(screen.getByTestId('login-password'), 'correct-horse');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    });
  });

  it('refreshes the session after signing in', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp(signInRoutes(TEACHER_SESSION).routes);

    await user.type(screen.getByTestId('login-email'), 'teacher@example.test');
    await user.type(screen.getByTestId('login-password'), 'correct-horse');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    });

    // The bootstrap lookup ran **after** the login — the refresh is what
    // makes the session known.
    const loginIndex = calls.indexOf('/auth/login');
    const bootstrapIndexes = calls
      .map((c, i) => (c === '/auth/bootstrap' ? i : -1))
      .filter((i) => i >= 0);
    expect(bootstrapIndexes.length).toBeGreaterThan(1);
    expect(bootstrapIndexes[bootstrapIndexes.length - 1]).toBeGreaterThan(loginIndex);
  });

  it('shows the signed-in user\'s name and role', async () => {
    const user = userEvent.setup();
    renderApp({
      '/auth/dev-enabled': () => ({ status: 200, body: { dev_enabled: false } }),
      '/auth/login': () => ({ status: 200, body: TEACHER_SESSION }),
      '/auth/bootstrap': () => ({ status: 200, body: TEACHER_SESSION }),
    });

    await user.type(screen.getByTestId('login-email'), 'teacher@example.test');
    await user.type(screen.getByTestId('login-password'), 'correct-horse');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('shell-user-name')).toHaveTextContent('Dr Teacher');
    });
    expect(screen.getByTestId('shell-user-role')).toHaveTextContent('teacher');
  });
});

// ---------------------------------------------------------------------------
// AC-2.2 — a successful sign-up shows the application
// ---------------------------------------------------------------------------

describe('a successful sign-up', () => {
  it('shows the application shell', async () => {
    const user = userEvent.setup();
    renderApp(signInRoutes(STUDENT_SESSION).routes);

    await user.click(screen.getByRole('tab', { name: /sign up/i }));
    await user.type(screen.getByTestId('signup-name'), 'Student One');
    await user.type(screen.getByTestId('signup-email'), 'student@example.test');
    await user.type(screen.getByTestId('signup-password'), 'password123');
    await user.click(screen.getByTestId('signup-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    });
    expect(screen.getByTestId('shell-user-name')).toHaveTextContent('Student One');
  });

  it('refreshes the session after signing up', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp(signInRoutes(STUDENT_SESSION).routes);

    await user.click(screen.getByRole('tab', { name: /sign up/i }));
    await user.type(screen.getByTestId('signup-name'), 'Student One');
    await user.type(screen.getByTestId('signup-email'), 'student@example.test');
    await user.type(screen.getByTestId('signup-password'), 'password123');
    await user.click(screen.getByTestId('signup-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    });

    const signupIndex = calls.indexOf('/auth/sign-up');
    const bootstrapIndexes = calls
      .map((c, i) => (c === '/auth/bootstrap' ? i : -1))
      .filter((i) => i >= 0);
    expect(bootstrapIndexes[bootstrapIndexes.length - 1]).toBeGreaterThan(signupIndex);
  });
});

// ---------------------------------------------------------------------------
// AC-2.4 — the role chooses the surface
// ---------------------------------------------------------------------------

describe('the role-based navigation', () => {
  it('sends a teacher to the teacher surface', async () => {
    const user = userEvent.setup();
    renderApp(signInRoutes(TEACHER_SESSION).routes);

    await user.type(screen.getByTestId('login-email'), 'teacher@example.test');
    await user.type(screen.getByTestId('login-password'), 'correct-horse');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(window.location.hash).toBe('#/teacher/dashboard');
    });
  });

  it('sends a student to the practice surface', async () => {
    const user = userEvent.setup();
    renderApp(signInRoutes(STUDENT_SESSION).routes);

    await user.type(screen.getByTestId('login-email'), 'student@example.test');
    await user.type(screen.getByTestId('login-password'), 'correct-horse');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(window.location.hash).toBe('#/practice');
    });
  });
});

// ---------------------------------------------------------------------------
// A failed sign-in leaves the user on the form
// ---------------------------------------------------------------------------

describe('a failed sign-in', () => {
  it('does not show the application shell', async () => {
    const user = userEvent.setup();
    // The authentication itself fails, so the session stays signed
    // out. The routes come from `signInRoutes` with the login
    // replaced, so the *refresh* would still work if the sign-in were
    // to succeed — and this test is about the sign-in failing.
    const { routes } = signInRoutes(TEACHER_SESSION);
    routes['/auth/login'] = () => ({
      status: 401,
      body: { ok: false, error: 'invalid credentials' },
    });
    renderApp(routes);

    await user.type(screen.getByTestId('login-email'), 'teacher@example.test');
    await user.type(screen.getByTestId('login-password'), 'wrong-password');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByText('Invalid email or password.')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// The document's early bootstrap request answers the first lookup only
// ---------------------------------------------------------------------------

describe('the early bootstrap request', () => {
  const w = window as unknown as { __trustcalBootstrap?: Promise<unknown> };

  afterEach(() => {
    delete w.__trustcalBootstrap;
  });

  function SessionErrorProbe() {
    return <span data-testid="session-error">{useSession().sessionError ?? 'none'}</span>;
  }

  /** What `BOOTSTRAP_SCRIPT` leaves on `window` for an anonymous visitor. */
  function stubEarly401() {
    const early = Promise.reject(
      Object.assign(new Error('bootstrap failed with status 401'), { status: 401 })
    );
    early.catch(() => {});
    w.__trustcalBootstrap = early;
  }

  it('is not replayed by the refresh after signing in', async () => {
    stubEarly401();
    const user = userEvent.setup();
    renderApp(signInRoutes(TEACHER_SESSION).routes);

    await user.type(screen.getByTestId('login-email'), 'teacher@example.test');
    await user.type(screen.getByTestId('login-password'), 'correct-horse');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('shell-user-name')).toHaveTextContent('Dr Teacher');
    });
  });

  it('reports a 401 as signed out, not as a failed lookup', async () => {
    stubEarly401();
    const { calls } = stubFetchByPath(signInRoutes(TEACHER_SESSION).routes);
    render(
      <SessionProvider>
        <SessionErrorProbe />
      </SessionProvider>
    );

    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId('session-error')).toHaveTextContent('none');
    // The early answer was used; no second request was made.
    expect(calls).not.toContain('/auth/bootstrap');
  });
});
