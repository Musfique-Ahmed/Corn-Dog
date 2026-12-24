import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/apiCore';
import * as sessionHint from '@/lib/session';
import type { AuthSession, Role, UserPreferences } from '@shared/types';

/**
 * Phase 6 — global session state.
 *
 * On mount we call `GET /api/auth/bootstrap`. The server returns either a
 * fully populated `AuthSession` (cookie present) or the single-user
 * fallback that resolves the user from `TRUSTCAL_DEFAULT_USER_EMAIL`.
 * `signIn(email)` POSTs `/api/auth/sign-in` which sets the `tc_uid`
 * cookie; `signOut()` clears it.
 *
 * `cohorts` is an array of `{ ...Cohort, member_role }` per the wire
 * shape on `AuthSession`. Components decide whether to render teacher
 * navigation, the bell, etc. based on `role`.
 */

export interface SessionState {
  user: AuthSession['user'] | null;
  role: Role | null;
  cohorts: AuthSession['cohorts'];
  loading: boolean;
  /**
   * The preferences, as the bootstrap request returned them.
   *
   * The bootstrap request answers with the session, the profile and the
   * preferences in one response, so the preferences arrive with the
   * session rather than in a second round trip behind it. They are
   * carried here so the application root does not have to ask for them
   * again.
   */
  prefs: UserPreferences | null;
  signIn: (email: string) => Promise<void>;
  /**
   * F4-T2 — signs in with a password and refreshes the session.
   *
   * The refresh is part of the call on purpose. The sign-in page
   * used to make the authentication request itself and then navigate:
   *
   *     const sess = await api.auth.login(email, password);
   *     navigateForRole(sess.role);
   *
   * — with no refresh. The application's root renders the sign-in form
   * whenever the session's user is null (`client/src/App.tsx`), and
   * the session's user is only set by `refresh()`. So the navigation
   * happened and the page the user landed on was **the sign-in form
   * again**, not the application. The sign-in worked; the application
   * simply never learned about it.
   *
   * Putting the refresh inside the context means a caller cannot
   * forget it: there is one path that signs in, and it leaves the
   * session in place.
   */
  signInWithPassword: (email: string, password: string) => Promise<AuthSession>;
  /**
   * F4-T2 — signs up and refreshes the session.
   *
   * The same reasoning as `signInWithPassword`.
   */
  signUp: (input: { name: string; email: string; password: string; code?: string }) => Promise<AuthSession>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  /**
   * F4-T12 — the message shown when the session could not be confirmed.
   *
   * `null` when there is nothing to report. This is **not** the same
   * as "signed out": a signed-out user has no session to confirm, so
   * there is nothing to report; a user whose session lookup failed
   * still has a session, and the failure is what is reported.
   */
  sessionError: string | null;
}

/**
 * The session context itself.
 *
 * F4-T13 — exported so a test can supply a session state directly,
 * rather than mounting the whole provider and driving the server's
 * responses through it. The provider is still the only thing that
 * *writes* the state; this export only makes the context
 * providable.
 */
export const SessionContext = createContext<SessionState>({
  user: null,
  role: null,
  cohorts: [],
  loading: true,
  prefs: null,
  signIn: async () => {},
  signInWithPassword: async () => {
    throw new Error('not implemented');
  },
  signUp: async () => {
    throw new Error('not implemented');
  },
  signOut: async () => {},
  refresh: async () => {},
  sessionError: null,
});

export function useSession(): SessionState {
  return useContext(SessionContext);
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthSession['user'] | null>(null);
  const [cohorts, setCohorts] = useState<AuthSession['cohorts']>([]);
  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  /**
   * F4-T12 — the message shown when the session could not be
   * confirmed.
   */
  const [sessionError, setSessionError] = useState<string | null>(null);

  /**
   * F4-T12 — the message a failed session lookup reports.
   *
   * It says the session could not be *confirmed*, which is the truth:
   * the lookup failed, so the application does not know whether the
   * session is valid. It does not say the user is signed out, because
   * a failure is not a sign-out.
   */
  const SESSION_UNCONFIRMED =
    'Your session could not be confirmed. You are still signed in — retry, or sign in again if the problem persists.';

  const refresh = useCallback(async () => {
    try {
      /*
       * `bootstrap` rather than `whoami`.
       *
       * It answers with the same session **plus** the profile and the
       * preferences, so the client's first paint needs one round trip
       * instead of three made in series. The measurements that motivated
       * it: the session lookup landed at 4.4s and the profile pair at
       * 5.0s on a throttled mobile connection, and the page's largest
       * contentful paint could not happen before them.
       */
      const sess = await api.auth.bootstrap();
      setUser(sess.user);
      setCohorts(sess.cohorts ?? []);
      setPrefs(sess.preferences ?? null);
      // A successful lookup clears any earlier report of a failure.
      setSessionError(null);
    } catch (err) {
      // F4-T12 — a failed session lookup is not a signed-out user.
      //
      // The catch used to clear the user on *any* failure, so a
      // transient fault — the server restarting, the network
      // dropping, a timeout — signed the user out and showed them
      // the sign-in form. The session cookie was still valid; the
      // application simply could not read it.
      //
      // Only an **unauthorized** answer means there is no session.
      // Every other failure keeps the user signed in and reports the
      // failure, because signing a user out because the server was
      // briefly unreachable loses their work.
      if (err instanceof ApiError && err.status === 401) {
        // No session. The application renders the sign-in form.
        setUser(null);
        setCohorts([]);
        setSessionError(null);
        return;
      }
      // The lookup failed. Keep whatever session is in place, and say
      // so.
      setSessionError(SESSION_UNCONFIRMED);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await refresh();
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const signIn = useCallback(async (email: string) => {
    await api.auth.signIn(email);
    sessionHint.setHint(email);
    await refresh();
  }, [refresh]);

  /**
   * F4-T2 — signs in with a password and refreshes the session.
   *
   * The refresh is what makes the application appear. Without it the
   * session's user stays null and the application's root keeps
   * rendering the sign-in form — the defect this replaces.
   *
   * The session is set from the **refreshed** session rather than
   * from the authentication response, so the state the application
   * ends up with is the state the server reports. The two agree, and
   * using the refreshed one means there is a single source of truth
   * for "who is signed in".
   */
  const signInWithPassword = useCallback(
    async (email: string, password: string): Promise<AuthSession> => {
      const sess = await api.auth.login(email, password);
      sessionHint.setHint(sess.user.email);
      await refresh();
      return sess;
    },
    [refresh]
  );

  /**
   * F4-T2 — signs up and refreshes the session.
   *
   * The same reasoning as `signInWithPassword`.
   */
  const signUp = useCallback(
    async (input: { name: string; email: string; password: string; code?: string }): Promise<AuthSession> => {
      const sess = await api.auth.signup(input);
      sessionHint.setHint(sess.user.email);
      await refresh();
      return sess;
    },
    [refresh]
  );

  const signOut = useCallback(async () => {
    try {
      await api.auth.signOut();
    } catch {
      /* even if the server fails to clear, drop local state */
    }
    sessionHint.clearHint();
    setUser(null);
    setCohorts([]);
    setPrefs(null);
    setSessionError(null);
  }, []);

  const role: Role | null = user ? (user as { role?: Role }).role ?? null : null;

  const value = useMemo<SessionState>(
    () => ({
      user,
      role,
      cohorts,
      loading,
      prefs,
      signIn,
      signInWithPassword,
      signUp,
      signOut,
      refresh,
      sessionError,
    }),
    [user, role, cohorts, loading, prefs, signIn, signInWithPassword, signUp, signOut, refresh, sessionError]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
