import { config } from '../config';

/**
 * F2-T4 — the permitted-origin list.
 *
 * One list governs two decisions, so they cannot drift apart:
 *
 *   1. Which origins receive a credentialed cross-origin response.
 *   2. Which origins may make a state-changing request.
 *
 * The list comes from configuration (`TRUSTCAL_ALLOWED_ORIGINS`, a
 * comma-separated list). An origin is compared exactly — scheme, host
 * and port — because a prefix match would let
 * `https://app.example.com.evil.test` pass a check meant for
 * `https://app.example.com`.
 */

/**
 * The origins the application permits.
 *
 * Read from the configuration on every call rather than captured once,
 * so a test that changes the configuration sees the change.
 */
export function allowedOrigins(): string[] {
  const configured = (config as { allowedOrigins?: string[] }).allowedOrigins;
  return Array.isArray(configured) ? configured : [];
}

/**
 * Whether an origin is on the list.
 *
 * An absent or empty origin is not on the list. A request with no
 * origin is a same-origin request or a non-browser caller, and it is
 * not granted a cross-origin response — but it is also not *refused*;
 * the cross-origin grant simply does not apply to it.
 */
export function isAllowedOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false;
  return allowedOrigins().includes(origin);
}
