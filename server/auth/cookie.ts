import crypto from 'crypto';
import { config } from '../config';

/**
 * Phase 6 — HMAC-signed session cookies.
 *
 * The cookie payload is `<userId>.<expiresAtMs>.<base64Hmac>` where the
 * HMAC is computed over `userId|expiresAtMs` with the server's secret.
 * Tampered cookies fail verification and resolveUser() falls back to the
 * single-user default — no auth bypass possible.
 *
 * Why HMAC and not JWT: we don't need alg negotiation, kid rotation, or
 * an asymmetric verifier. A 30-byte secret + Node's `crypto` module is
 * smaller and harder to misconfigure.
 */

const COOKIE_NAME = 'tc_uid';
const DEFAULT_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

function getSecret(): string {
  // Config is the only consumer; if TRUSTCAL_COOKIE_SECRET is missing,
  // generate a process-lifetime secret so dev installs still sign
  // validly without leaking across restarts.
  const fromEnv = (config as { cookieSecret?: string }).cookieSecret;
  if (fromEnv) return fromEnv;
  const fallback = (globalThis as { __TRUSTCAL_COOKIE_SECRET__?: string })
    .__TRUSTCAL_COOKIE_SECRET__;
  if (fallback) return fallback;
  const fresh = crypto.randomBytes(32).toString('hex');
  (globalThis as { __TRUSTCAL_COOKIE_SECRET__?: string }).__TRUSTCAL_COOKIE_SECRET__ = fresh;
  return fresh;
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s: string): Buffer {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function hmac(payload: string): string {
  return b64url(crypto.createHmac('sha256', getSecret()).update(payload).digest());
}

/**
 * Signs a session cookie value for `userId`. Expires in `ttlMs` (default 7d).
 * The format is `userId|expiresAt|signature` so it round-trips through the
 * browser unmodified.
 */
export function signSession(userId: string, ttlMs: number = DEFAULT_TTL_MS): string {
  const expiresAt = Date.now() + ttlMs;
  const payload = `${userId}|${expiresAt}`;
  return `${payload}|${hmac(payload)}`;
}

/**
 * Verifies a session cookie and returns the userId, or null on any failure
 * (tampered, expired, malformed, empty).
 *
 * Constant-time comparison via crypto.timingSafeEqual so an attacker can't
 * probe the signature byte-by-byte.
 */
export function verifySession(value: string | undefined | null): string | null {
  if (!value || typeof value !== 'string') return null;
  const parts = value.split('|');
  if (parts.length !== 3) return null;
  const [userId, expiresAtRaw, sig] = parts;
  if (!userId || !expiresAtRaw || !sig) return null;
  // Reject anything that isn't a UUID-ish shape (no |, no whitespace).
  if (!/^[0-9a-f-]{8,}$/i.test(userId)) return null;
  const expiresAt = Number(expiresAtRaw);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  const expected = hmac(`${userId}|${expiresAt}`);
  const expectedBuf = fromB64url(expected);
  const sigBuf = fromB64url(sig);
  if (expectedBuf.length !== sigBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, sigBuf)) return null;
  return userId;
}

/**
 * Builds the Set-Cookie value for `tc_uid`.
 *
 * F2-T8 — the `Secure` attribute comes from the configuration, which
 * turns it on by default in production and off in development. It used
 * to be read from `TRUSTCAL_COOKIE_SECURE` directly, which meant a
 * production deployment that forgot the variable issued a cookie that
 * could travel over plain HTTP.
 */
export function buildSetCookie(userId: string): string {
  const value = signSession(userId);
  const flags = [
    `${COOKIE_NAME}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(DEFAULT_TTL_MS / 1000)}`,
  ];
  // Secure only when the configuration asks for it — a local
  // development server speaks http and the browser drops a secure
  // cookie on an http origin.
  if ((config as { cookieSecure?: boolean }).cookieSecure) flags.push('Secure');
  return flags.join('; ');
}

/**
 * Clears the cookie by emitting a Set-Cookie with Max-Age=0.
 *
 * F2-T8 — the `Secure` attribute is carried here too, when the
 * configuration asks for it. A browser will not let a plain `Secure`
 * cookie be overwritten by a cookie without the attribute, so a
 * clearing cookie that dropped it would leave the session in place.
 */
export function buildClearCookie(): string {
  const flags = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if ((config as { cookieSecure?: boolean }).cookieSecure) flags.push('Secure');
  return flags.join('; ');
}

export const SESSION_COOKIE_NAME = COOKIE_NAME;
