import crypto from 'crypto';
import { promisify } from 'util';

/**
 * Phase 9 — password hashing (scrypt).
 *
 * Why scrypt (not bcrypt): Node ships it natively, memory-hard parameters
 * are baked in, and there are no native-compile deps to add to the Docker
 * image. scrypt with N=2^15 is the OWASP-recommended minimum cost as of
 * 2024. We embed the params in the salt-prefix so future rotations are
 * backwards-compatible without schema changes.
 *
 * Wire format:
 *   salt:   "scrypt$N=32768,r=8,p=1$<16 hex bytes>"
 *   hash:   base64(64-byte derived key)
 *
 * verifyPassword accepts the same salt format and recomputes the hash
 * with timing-safe compare.
 *
 * The 8-char minimum password requirement is enforced at the route layer
 * (not here) so this module stays a pure crypto primitive.
 *
 * Both operations run on the thread pool, not the event loop. Each scrypt
 * call at these parameters allocates 64 MiB and takes tens of
 * milliseconds; done synchronously, one sign-in attempt stalls every
 * other request the server is serving. Node's own guidance is that the
 * synchronous form belongs in scripts, not in a request path.
 */

const ALGO = 'scrypt';
const N = 32768; // 2^15
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024; // 64 MiB cap to prevent DoS

/**
 * The asynchronous scrypt, promisified.
 *
 * The salt passed here is the whole prefixed salt string — the same bytes
 * the synchronous form used — so a hash written before the switch to the
 * asynchronous form still verifies.
 */
const scryptAsync = promisify(crypto.scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: crypto.ScryptOptions
) => Promise<Buffer>;

export interface PasswordHash {
  algo: typeof ALGO;
  salt: string;
  hash: string;
}

export async function hashPassword(password: string): Promise<PasswordHash> {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('password is required');
  }
  const saltBytes = crypto.randomBytes(SALT_LEN);
  const salt = `scrypt$N=${N},r=${R},p=${P}$${saltBytes.toString('hex')}`;
  const derived = await scryptAsync(password.normalize('NFKC'), salt, KEY_LEN, {
    N,
    r: R,
    p: P,
    maxmem: SCRYPT_MAXMEM,
  });
  return { algo: ALGO, salt, hash: derived.toString('base64') };
}

/**
 * Constant-time verification. Returns false on:
 *   - missing / malformed salt
 *   - wrong algorithm
 *   - mismatched password
 *
 * Never throws on a bad input — the caller treats `false` as "wrong
 * credentials" without exposing which part was wrong.
 */
export async function verifyPassword(
  password: string,
  hash: string | null | undefined,
  salt: string | null | undefined
): Promise<boolean> {
  if (!password || !hash || !salt) return false;
  const parsed = parseSalt(salt);
  if (!parsed || parsed.algo !== ALGO) return false;
  let derived: Buffer;
  try {
    derived = await scryptAsync(password.normalize('NFKC'), salt, KEY_LEN, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
      maxmem: SCRYPT_MAXMEM,
    });
  } catch {
    return false;
  }
  const stored = Buffer.from(hash, 'base64');
  if (stored.length !== KEY_LEN) return false;
  return crypto.timingSafeEqual(derived, stored);
}

interface ParsedSalt {
  algo: typeof ALGO;
  N: number;
  r: number;
  p: number;
  bytes: Buffer;
}

function parseSalt(salt: string): ParsedSalt | null {
  // scrypt$N=...,r=...,p=...$<hex>
  const parts = salt.split('$');
  if (parts.length !== 3) return null;
  const [algo, params, hex] = parts;
  if (algo !== ALGO) return null;
  const paramMap: Record<string, number> = {};
  for (const kv of params.split(',')) {
    const [k, v] = kv.split('=');
    const n = Number(v);
    if (k && Number.isFinite(n) && n > 0) paramMap[k] = n;
  }
  if (!paramMap.N || !paramMap.r || !paramMap.p) return null;
  const bytes = Buffer.from(hex, 'hex');
  if (bytes.length < 8) return null;
  return {
    algo: ALGO,
    N: paramMap.N,
    r: paramMap.r,
    p: paramMap.p,
    bytes,
  };
}

/**
 * Heuristic password-strength score for the client-side meter.
 * Pure JS — no deps. Returns a score in [0, 1].
 *   0     — too short (< 8)
 *   0.25  — 8+ chars, lowercase only
 *   0.5   — has letters and digits
 *   0.75  — adds symbols OR upper+lower
 *   1.0   — length ≥ 24 with at least 3 classes
 *
 * Not a substitute for server validation. Just UX nudging.
 */
export function passwordStrength(password: string): number {
  if (!password || password.length < 8) return 0;
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  const classes = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  if (password.length >= 24 && classes >= 3) return 1;
  if (classes >= 3) return 0.75;
  if (classes === 2 && (hasUpper || hasSymbol)) return 0.75;
  if (classes === 2) return 0.5;
  return 0.25;
}