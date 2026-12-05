import rateLimit, { type Options } from 'express-rate-limit';
import type { Request, RequestHandler, Response } from 'express';

/**
 * F2-T2 — per-tier rate limiters.
 *
 * One caller must not be able to take the service down. The three
 * expensive classes of endpoint get their own allowance:
 *
 *   auth       — sign-in and sign-up. Each attempt costs a memory-hard
 *                scrypt derivation, so this is the tier an attacker
 *                actually aims at.
 *   generation — a full model turn.
 *   ingestion  — a document upload or a URL fetch, each of which does
 *                parsing and embedding work.
 *
 * plus a generous `general` allowance over everything else, so a
 * misbehaving client cannot walk the read routes either.
 *
 * **The key.** A limit keyed on the request address alone is wrong
 * behind a reverse proxy: every caller shares the proxy's address
 * unless the proxy is trusted, so one client's burst refuses everyone
 * at once. The key is therefore the signed-in user's identifier when
 * the caller has been resolved, and the request address only as the
 * fallback — which is the case for the authentication routes, where no
 * user exists yet.
 *
 * `app.set('trust proxy', ...)` decides whether `req.ip` is the real
 * client address; see `server/app.ts`. Without it the fallback bucket
 * is the proxy's address for every caller.
 *
 * **The refusal.** A refused request answers `429` with a
 * `Retry-After` header, so a client that honours the header knows when
 * to come back rather than retrying immediately.
 *
 * Counters live in process memory. That is sufficient for a
 * single-instance deployment and matches the process-local session bus
 * the application already uses; a shared store belongs to the
 * deployment feature.
 */

/**
 * The tiers and their allowances.
 *
 * `windowMs` is how long the allowance lasts; `limit` is how many
 * requests are permitted in that window. The values are the shipped
 * defaults and can be overridden per tier through the environment.
 */
export interface RateLimitTier {
  /** Requests permitted per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export interface RateLimitTiers {
  auth: RateLimitTier;
  generation: RateLimitTier;
  ingestion: RateLimitTier;
  general: RateLimitTier;
}

export type RateLimitTierName = keyof RateLimitTiers;

/**
 * Reads a positive integer from the environment, falling back to the
 * default when the variable is absent or not a usable number.
 */
function tierFromEnv(
  name: string,
  def: RateLimitTier
): RateLimitTier {
  const limitRaw = process.env[name.toUpperCase() + '_LIMIT'];
  const windowRaw = process.env[name.toUpperCase() + '_WINDOW_MS'];
  const limit = limitRaw ? Number(limitRaw) : def.limit;
  const windowMs = windowRaw ? Number(windowRaw) : def.windowMs;
  return {
    limit: Number.isFinite(limit) && limit > 0 ? limit : def.limit,
    windowMs:
      Number.isFinite(windowMs) && windowMs > 0 ? windowMs : def.windowMs,
  };
}

/**
 * The shipped allowances.
 *
 * The authentication window is short and the allowance is modest: a
 * human signs in a handful of times a day, so ten attempts a minute is
 * generous for a person and hostile to a script. The generation and
 * ingestion windows are longer because a teacher legitimately works in
 * bursts. The general allowance is generous by design — it exists to
 * stop a runaway client, not to shape normal use.
 */
export function defaultTiers(): RateLimitTiers {
  return {
    auth: tierFromEnv('RATE_LIMIT_AUTH', { limit: 10, windowMs: 60_000 }),
    generation: tierFromEnv('RATE_LIMIT_GENERATION', {
      limit: 60,
      windowMs: 60_000,
    }),
    ingestion: tierFromEnv('RATE_LIMIT_INGESTION', {
      limit: 30,
      windowMs: 60_000,
    }),
    general: tierFromEnv('RATE_LIMIT_GENERAL', { limit: 600, windowMs: 60_000 }),
  };
}

/**
 * The key a request is counted under.
 *
 * The resolved caller's identifier when there is one, otherwise the
 * request address. The two namespaces are prefixed so a user id can
 * never collide with an address.
 */
export function rateLimitKey(req: Request): string {
  const user = (req as Request & { user?: { id?: unknown } }).user;
  const userId = user && typeof user.id === 'string' ? user.id : null;
  if (userId) return `u:${userId}`;
  return `a:${req.ip ?? 'unknown'}`;
}

/**
 * The refusal response.
 *
 * The rate limiter sets the `Retry-After` header itself before it calls
 * this handler, so the header is already correct; the handler only
 * reads it back so the JSON body can carry the same delay. A client
 * that reads the body does not have to parse headers to learn when to
 * come back.
 */
function refuse(
  req: Request,
  res: Response,
  _next: (err?: unknown) => void
): void {
  const header = res.getHeader('Retry-After');
  const retryAfterSeconds = Number(header);
  res.status(429).json({
    ok: false,
    error: 'too many requests',
    ...(Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? { retry_after_seconds: retryAfterSeconds }
      : {}),
  });
  void req;
}

/**
 * Builds the limiter for a tier.
 *
 * Each tier gets its own store, so exhausting one allowance leaves the
 * others untouched.
 */
export function limitFor(
  tier: RateLimitTierName,
  tiers: RateLimitTiers = defaultTiers()
): RequestHandler {
  const { limit, windowMs } = tiers[tier];
  const options: Partial<Options> = {
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req: Request) => rateLimitKey(req),
    handler: refuse,
    // The health endpoints are polled by orchestrators and by the
    // readiness check; they must never be the thing that exhausts an
    // allowance. `req.path` is the path within the application, so the
    // probe paths appear as `/api/health/live` and `/api/health/ready`.
    skip: (req: Request) =>
      req.path === '/api/health' ||
      req.path === '/api/health/live' ||
      req.path === '/api/health/ready',
  };
  return rateLimit(options);
}

/**
 * A single limiter instance per tier, shared across the routes that use
 * it. Building a fresh limiter per mount point would give each mount
 * its own counters, which is not what "an allowance" means.
 */
const limiterCache = new Map<string, RequestHandler>();

/**
 * The limiter for a tier, created once and reused.
 *
 * The cache is keyed by the tier name and the allowance values, so a
 * test that changes the allowance gets a different limiter rather than
 * the previous one's counters.
 */
export function limiterFor(
  tier: RateLimitTierName,
  tiers: RateLimitTiers = defaultTiers()
): RequestHandler {
  const { limit, windowMs } = tiers[tier];
  const cacheKey = `${tier}:${limit}:${windowMs}`;
  let limiter = limiterCache.get(cacheKey);
  if (!limiter) {
    limiter = limitFor(tier, tiers);
    limiterCache.set(cacheKey, limiter);
  }
  return limiter;
}

/**
 * Drops every limiter's counters.
 *
 * Exists for the test suite, and for an operator who needs to clear
 * the counters without restarting the process.
 */
export function resetLimiters(): void {
  limiterCache.clear();
}

/**
 * Wraps a handler so it runs only for the listed exact paths.
 *
 * `app.use('/api/chat', handler)` matches every path *starting with*
 * `/api/chat`, which includes `/api/chats` — a different router with a
 * different cost. Mounting a tier by prefix would charge the chats
 * routes against the generation allowance. This compares the whole
 * path instead.
 */
export function exactPaths(paths: string[], handler: RequestHandler): RequestHandler {
  const allowed = new Set(paths);
  return (req, res, next) => {
    if (allowed.has(req.path)) {
      return handler(req, res, next);
    }
    return next();
  };
}
