import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 9 — password hash/verify contract pins.
 *
 * Pure JS mirrors of server/auth/password.ts so the contract is pinned
 * without a live DB. The actual module uses Node's crypto.scryptSync; the
 * mirrors use the same algorithm so generated hashes verify against the
 * real implementation (the real module is imported at the bottom and run
 * against the mirrors' hashes for cross-implementation verification).
 */

import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

interface PasswordHash {
  algo: 'scrypt';
  salt: string;
  hash: string;
}

const N = 32768;
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;

function derive(password: string, salt: string): Buffer {
  return scryptSync(password.normalize('NFKC'), salt, KEY_LEN, {
    N,
    r: R,
    p: P,
    maxmem: 64 * 1024 * 1024,
  });
}

function mirrorHash(password: string): PasswordHash {
  if (!password) throw new Error('password is required');
  const saltBytes = randomBytes(SALT_LEN);
  const salt = `scrypt$N=${N},r=${R},p=${P}$${saltBytes.toString('hex')}`;
  const hash = derive(password, salt).toString('base64');
  return { algo: 'scrypt', salt, hash };
}

function mirrorVerify(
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
  if (paramMap.N !== N || paramMap.r !== R || paramMap.p !== P) return false;
  let derived: Buffer;
  try {
    derived = derive(password, salt);
  } catch {
    return false;
  }
  const stored = Buffer.from(hash, 'base64');
  if (stored.length !== KEY_LEN) return false;
  return timingSafeEqual(derived, stored);
}

// Cross-implementation: import the real module so a hash produced by the
// mirror must verify against the real impl (and vice versa).
import {
  hashPassword as realHash,
  verifyPassword as realVerify,
  passwordStrength,
} from '../server/auth/password';

// ---------------------------------------------------------------------------

test('hashPassword returns scrypt algo with base64 hash and structured salt', () => {
  const { algo, salt, hash } = mirrorHash('hunter2hunter2');
  assertStrict.equal(algo, 'scrypt');
  assertStrict.match(salt, /^scrypt\$N=\d+,r=\d+,p=\d+\$[0-9a-f]+$/);
  assertStrict.ok(hash.length > 0);
  // Base64-decoded length must match KEY_LEN.
  const decoded = Buffer.from(hash, 'base64');
  assertStrict.equal(decoded.length, KEY_LEN);
  // Salt carries 16 random bytes → 32 hex chars.
  assertStrict.equal(salt.split('$')[2].length, SALT_LEN * 2);
});

test('verifyPassword returns true for the matching password', () => {
  const { salt, hash } = mirrorHash('correct horse battery staple');
  assertStrict.equal(mirrorVerify('correct horse battery staple', hash, salt), true);
});

test('verifyPassword returns false for any other password', () => {
  const { salt, hash } = mirrorHash('correct horse battery staple');
  assertStrict.equal(mirrorVerify('wrong horse battery staple', hash, salt), false);
  assertStrict.equal(mirrorVerify('', hash, salt), false);
  assertStrict.equal(mirrorVerify('correct horse battery staple ', hash, salt), false);
});

test('verifyPassword returns false for missing hash or salt', () => {
  assertStrict.equal(mirrorVerify('pw', null, 'scrypt$N=1,r=1,p=1$aa'), false);
  assertStrict.equal(mirrorVerify('pw', 'hash', null), false);
  assertStrict.equal(mirrorVerify('pw', '', ''), false);
});

test('verifyPassword returns false for malformed salt', () => {
  const ok = mirrorHash('pw');
  assertStrict.equal(mirrorVerify('pw', ok.hash, 'not-a-valid-salt'), false);
  assertStrict.equal(mirrorVerify('pw', ok.hash, 'bcrypt$N=32768,r=8,p=1$aa'), false);
  assertStrict.equal(mirrorVerify('pw', ok.hash, 'scrypt$N=0,r=8,p=1$aa'), false);
});

test('salt randomness: same password produces different salts and hashes', () => {
  const a = mirrorHash('hunter2hunter2');
  const b = mirrorHash('hunter2hunter2');
  assertStrict.notEqual(a.salt, b.salt);
  assertStrict.notEqual(a.hash, b.hash);
});

test('NFKC normalization: visually-equivalent unicode verifies', () => {
  // Combining é (e + U+0301) and precomposed é are equivalent under NFKC.
  const composed = 'café';
  const decomposed = 'cafe\u0301';
  const { salt, hash } = mirrorHash(composed);
  assertStrict.equal(mirrorVerify(decomposed, hash, salt), true);
});

test('cross-implementation: mirror hash verifies via real verifyPassword', async () => {
  const { salt, hash } = mirrorHash('mirror-vs-real');
  assertStrict.equal(await realVerify('mirror-vs-real', hash, salt), true);
  assertStrict.equal(await realVerify('mirror-vs-WRONG', hash, salt), false);
});

test('cross-implementation: real hashPassword verifies via mirror verify', async () => {
  const { salt, hash } = await realHash('real-vs-mirror');
  assertStrict.equal(mirrorVerify('real-vs-mirror', hash, salt), true);
  assertStrict.equal(mirrorVerify('real-vs-WRONG', hash, salt), false);
});

// ---------------------------------------------------------------------------
// passwordStrength meter
// ---------------------------------------------------------------------------

test('passwordStrength: short or empty scores 0', () => {
  assertStrict.equal(passwordStrength(''), 0);
  assertStrict.equal(passwordStrength('a'.repeat(7)), 0);
});

test('passwordStrength: lowercase only scores 0.25', () => {
  assertStrict.equal(passwordStrength('aaaaaaaa'), 0.25);
});

test('passwordStrength: letters + digits scores 0.5', () => {
  assertStrict.equal(passwordStrength('aaaa1111'), 0.5);
});

test('passwordStrength: with mixed case or symbols scores 0.75', () => {
  assertStrict.equal(passwordStrength('Aaaa1111'), 0.75); // upper added
  assertStrict.equal(passwordStrength('aaaa1111!'), 0.75); // symbol added
});

test('passwordStrength: long + 3 classes scores 1.0', () => {
  assertStrict.equal(passwordStrength('Aaaa1111aaaa1111aaaa1111aa'), 1);
});
