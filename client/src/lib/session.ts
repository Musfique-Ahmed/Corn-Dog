/**
 * Phase 6 — localStorage hint for the dev-only persona switcher.
 *
 * The server doesn't read this — the cookie is the source of truth for
 * who's signed in. This is purely a UX hint so we can pre-fill the sign-in
 * form with the last-used email and surface a "Sign back in as X" prompt
 * after a sign-out. Wrapped in try/catch because localStorage throws in
 * sandboxed contexts (private windows, file:// in some browsers).
 */

const KEY = 'tc_session_email';

export function getHint(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setHint(email: string): void {
  try {
    window.localStorage.setItem(KEY, email);
  } catch {
    /* noop */
  }
}

export function clearHint(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* noop */
  }
}
