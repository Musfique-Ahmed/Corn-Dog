import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * F2-T1 — password hashing must not occupy the event loop.
 *
 * Two properties are pinned here, and both are the reason the module was
 * rewritten:
 *
 *  1. **Existing hashes stay verifiable.** The stored format is
 *     `scrypt$N=32768,r=8,p=1$<32 hex chars>` and the *whole* prefixed
 *     string is what gets fed to scrypt as the salt. The synchronous
 *     implementation did the same thing, so a hash written before the
 *     rewrite still verifies after it. The mirror below reproduces the
 *     old synchronous form byte-for-byte; the cross-checks in both
 *     directions are what prove the format did not drift.
 *
 *  2. **The event loop stays free.** scrypt at N=2^15 allocates 64 MiB and
 *     takes tens of milliseconds. Done synchronously, one sign-in attempt
 *     stalls every other request the server is serving. The async form
 *     hands the work to the thread pool, so a timer scheduled alongside a
 *     burst of verifications still fires on schedule.
 */

import {
  hashPassword,
  verifyPassword,
  type PasswordHash,
} from '../server/auth/password';

const N = 32768;
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;

/**
 * The pre-change (synchronous) implementation, reproduced exactly.
 * If this mirror verifies a hash the shipped module produced, the two
 * agree on the wire format.
 */
function legacyHashSync(password: string): PasswordHash {
  const saltBytes = randomBytes(SALT_LEN);
  const salt = `scrypt$N=${N},r=${R},p=${P}$${saltBytes.toString('hex')}`;
  const derived = scryptSync(password.normalize('NFKC'), salt, KEY_LEN, {
    N,
    r: R,
    p: P,
    maxmem: 64 * 1024 * 1024,
  });
  return { algo: 'scrypt', salt, hash: derived.toString('base64') };
}

/** The pre-change verifier, reproduced exactly. */
function legacyVerifySync(
  password: string,
  hash: string | null | undefined,
  salt: string | null | undefined
): boolean {
  if (!password || !hash || !salt) return false;
  const parts = salt.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const paramMap: Record<string, number> = {};
  for (const kv of parts[1].split(',')) {
    const [k, v] = kv.split('=');
    const n = Number(v);
    if (k && Number.isFinite(n) && n > 0) paramMap[k] = n;
  }
  if (!paramMap.N || !paramMap.r || !paramMap.p) return false;
  let derived: Buffer;
  try {
    derived = scryptSync(password.normalize('NFKC'), salt, KEY_LEN, {
      N: paramMap.N,
      r: paramMap.r,
      p: paramMap.p,
      maxmem: 64 * 1024 * 1024,
    });
  } catch {
    return false;
  }
  const stored = Buffer.from(hash, 'base64');
  if (stored.length !== KEY_LEN) return false;
  return timingSafeEqual(derived, stored);
}

// ---------------------------------------------------------------------------
// Stored-format compatibility
// ---------------------------------------------------------------------------

test('a hash written before the async change still verifies', async () => {
  // This is the shape a row signed up under the old synchronous code has.
  const { salt, hash } = legacyHashSync('legacy-password-1');
  assertStrict.equal(await verifyPassword('legacy-password-1', hash, salt), true);
});

test('a hash written before the async change fails a wrong password', async () => {
  const { salt, hash } = legacyHashSync('legacy-password-1');
  assertStrict.equal(await verifyPassword('legacy-password-2', hash, salt), false);
});

test('a hash written by the async path verifies under the legacy verifier', async () => {
  const { salt, hash } = await hashPassword('new-password-1');
  assertStrict.equal(legacyVerifySync('new-password-1', hash, salt), true);
  assertStrict.equal(legacyVerifySync('new-password-2', hash, salt), false);
});

test('the stored salt format is unchanged: scrypt$N=,r=,p=$<hex>', async () => {
  const { salt } = await hashPassword('format-check');
  assertStrict.match(salt, /^scrypt\$N=32768,r=8,p=1\$[0-9a-f]{32}$/);
});

test('the whole prefixed salt string is the salt bytes', async () => {
  // The salt string is fed to scrypt verbatim, prefix included. If the
  // implementation had switched to the hex tail alone, the derivation
  // would differ — so the hash must match the prefixed derivation and
  // must NOT match the tail-only one.
  const { salt, hash } = await hashPassword('prefix-bytes');
  const hexTail = salt.split('$')[2];
  const derive = (s: string) =>
    scryptSync('prefix-bytes'.normalize('NFKC'), s, KEY_LEN, {
      N,
      r: R,
      p: P,
      maxmem: 64 * 1024 * 1024,
    }).toString('base64');

  assertStrict.equal(derive(salt), hash, 'the hash is not derived from the prefixed salt');
  assertStrict.notEqual(derive(hexTail), hash, 'the hash must not be derived from the hex tail alone');
});

// ---------------------------------------------------------------------------
// The event loop stays free
// ---------------------------------------------------------------------------

test('verification does not block the event loop', async () => {
  // The decisive property: a timer scheduled *before* a verification
  // starts must fire *while the verification is still running*.
  //
  // With the asynchronous scrypt, the derivation happens on the thread
  // pool, so the loop turns immediately and the timer fires in ~1 ms
  // while the derivation is still in flight (~70 ms at these cost
  // parameters). With the synchronous scrypt the call would block the
  // loop for the whole derivation, and the timer could not fire until
  // after the verification had already returned.
  const { salt, hash } = await hashPassword('event-loop-check');

  let firedAt: number | null = null;
  const start = Date.now();
  const timer = setTimeout(() => {
    firedAt = Date.now() - start;
  }, 0);

  const pending = verifyPassword('event-loop-check', hash, salt);
  await pending;
  const settledAt = Date.now() - start;
  clearTimeout(timer);

  assertStrict.notEqual(firedAt, null, 'the timer never fired');
  assertStrict.ok(
    firedAt! < settledAt,
    `the timer fired at ${firedAt}ms but the verification settled at ${settledAt}ms — ` +
      'the event loop was blocked for the duration of the derivation'
  );
});

test('hashing does not block the event loop', async () => {
  let firedAt: number | null = null;
  const start = Date.now();
  const timer = setTimeout(() => {
    firedAt = Date.now() - start;
  }, 0);

  const pending = hashPassword('hash-el-1');
  await pending;
  const settledAt = Date.now() - start;
  clearTimeout(timer);

  assertStrict.notEqual(firedAt, null, 'the timer never fired');
  assertStrict.ok(
    firedAt! < settledAt,
    `the timer fired at ${firedAt}ms but the hash settled at ${settledAt}ms — ` +
      'the event loop was blocked for the duration of the derivation'
  );
});

test('a burst of verifications leaves the event loop responsive throughout', async () => {
  // Several sign-in attempts land at once. Each must leave the loop
  // free, so a timer interleaved with the burst fires long before the
  // last verification settles.
  const { salt, hash } = await hashPassword('burst');
  let firedAt: number | null = null;
  const start = Date.now();
  const timer = setTimeout(() => {
    firedAt = Date.now() - start;
  }, 0);

  await Promise.all(
    Array.from({ length: 4 }, () => verifyPassword('burst', hash, salt))
  );
  const settledAt = Date.now() - start;
  clearTimeout(timer);

  assertStrict.notEqual(firedAt, null, 'the timer never fired');
  assertStrict.ok(
    firedAt! < settledAt,
    `the timer fired at ${firedAt}ms but the burst settled at ${settledAt}ms — ` +
      'the event loop was blocked for the duration of the burst'
  );
});

// ---------------------------------------------------------------------------
// Behaviour preserved by the rewrite
// ---------------------------------------------------------------------------

test('verifyPassword returns false for a malformed salt', async () => {
  const { salt, hash } = await hashPassword('malformed');
  assertStrict.equal(await verifyPassword('malformed', hash, 'not-a-salt'), false);
  assertStrict.equal(
    await verifyPassword('malformed', hash, `bcrypt$N=32768,r=8,p=1$${salt.split('$')[2]}`),
    false
  );
  assertStrict.equal(
    await verifyPassword('malformed', hash, 'scrypt$N=0,r=8,p=1$aabbccdd'),
    false
  );
});

test('verifyPassword returns false for missing hash or salt', async () => {
  assertStrict.equal(await verifyPassword('pw', null, 'scrypt$N=1,r=1,p=1$aa'), false);
  assertStrict.equal(await verifyPassword('pw', 'aGFzaA==', null), false);
  assertStrict.equal(await verifyPassword('pw', '', ''), false);
});

test('hashPassword rejects an empty password', async () => {
  await assertStrict.rejects(() => hashPassword(''), /password is required/);
});

test('the same password hashes to a different salt and hash each time', async () => {
  const a = await hashPassword('same-password');
  const b = await hashPassword('same-password');
  assertStrict.notEqual(a.salt, b.salt);
  assertStrict.notEqual(a.hash, b.hash);
  // Both still verify.
  assertStrict.equal(await verifyPassword('same-password', a.hash, a.salt), true);
  assertStrict.equal(await verifyPassword('same-password', b.hash, b.salt), true);
});
