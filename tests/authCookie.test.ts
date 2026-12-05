import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { signSession, verifySession, buildSetCookie, buildClearCookie, SESSION_COOKIE_NAME } from '../server/auth/cookie';

/**
 * Phase 6 — auth cookie contract pins.
 *
 * Pins:
 *  - signSession/verifySession round-trip works for any userId that passes
 *    the format check (UUID-ish: hex digits + dashes, 8+ chars).
 *  - Tampered cookie (flipped last byte) fails verification.
 *  - Expired cookie fails verification.
 *  - Empty / non-string / malformed cookies return null.
 *  - buildSetCookie includes the expected flags (HttpOnly, SameSite=Lax,
 *    Path=/, Max-Age=...).
 *  - buildClearCookie sets Max-Age=0.
 *  - SESSION_COOKIE_NAME === 'tc_uid' (matches server/index.ts cookieParser).
 */

const ALICE_ID = 'abcd1234-5678-9abc-def0-1234567890ab';
const BOB_ID = 'bbcd1234-5678-9abc-def0-1234567890bb';

test('signSession/verifySession: round-trip returns the original userId', () => {
  const cookie = signSession(ALICE_ID);
  assertStrict.equal(verifySession(cookie), ALICE_ID);
});

test('verifySession: tampered signature returns null', () => {
  const cookie = signSession(BOB_ID);
  const parts = cookie.split('|');
  // Flip a character in the *middle* of the signature.
  //
  // The last character must not be the one flipped: a 32-byte SHA-256
  // digest encodes into 43 base64url characters, and the final
  // character carries only two significant bits — the other four are
  // padding that the decoder discards. Flipping between two characters
  // whose padding bits differ therefore decodes to the *same* bytes,
  // and the signature still verifies. The tamper has to touch a
  // character that carries real bits.
  const sig = parts[2];
  const mid = Math.floor(sig.length / 2);
  parts[2] = sig.slice(0, mid) + (sig[mid] === 'a' ? 'b' : 'a') + sig.slice(mid + 1);
  const tampered = parts.join('|');
  assertStrict.equal(verifySession(tampered), null);
});

test('verifySession: every single-character tamper of the signature is refused', () => {
  // The padding-bit issue above means one tampered character is not
  // always enough. This walks *every* position and flips the character
  // to two different alternatives, so at least one alternative must
  // change the decoded bytes — and every alternative that does change
  // them must be refused.
  const cookie = signSession(BOB_ID);
  const parts = cookie.split('|');
  const sig = parts[2];
  const decode = (s: string) =>
    Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + '==', 'base64');

  for (let i = 0; i < sig.length; i++) {
    for (const replacement of ['a', 'b', 'Z']) {
      if (replacement === sig[i]) continue;
      const candidate = sig.slice(0, i) + replacement + sig.slice(i + 1);
      // A change that does not alter the decoded bytes is not a
      // tamper at all — the base64 padding makes it a no-op.
      if (decode(candidate).equals(decode(sig))) continue;
      parts[2] = candidate;
      assertStrict.equal(
        verifySession(parts.join('|')),
        null,
        `a signature tampered at position ${i} was accepted`
      );
    }
  }
});

test('verifySession: tampered userId returns null', () => {
  const cookie = signSession(ALICE_ID);
  const parts = cookie.split('|');
  // Replace with a different valid UUID-shaped id — signature won't match.
  parts[0] = 'cccc1234-5678-9abc-def0-1234567890cc';
  const tampered = parts.join('|');
  assertStrict.equal(verifySession(tampered), null);
});

test('verifySession: tampered expiresAt (in the past) returns null', () => {
  const cookie = signSession(ALICE_ID, 60_000);
  const parts = cookie.split('|');
  parts[1] = String(Date.now() - 1000);
  const tampered = parts.join('|');
  assertStrict.equal(verifySession(tampered), null);
});

test('verifySession: empty input → null', () => {
  assertStrict.equal(verifySession(''), null);
  assertStrict.equal(verifySession(undefined), null);
  assertStrict.equal(verifySession(null), null);
});

test('verifySession: non-string garbage → null', () => {
  assertStrict.equal(verifySession('not-a-real-cookie'), null);
  assertStrict.equal(verifySession('one|two'), null); // missing signature
  assertStrict.equal(verifySession('a|b|c|d'), null); // extra field
});

test('verifySession: rejects userId with illegal characters', () => {
  // The format check requires hex-ish characters. "alice" has 'i' and 'l'.
  assertStrict.equal(verifySession('alice|123|sig'), null);
});

test('verifySession: rejects whitespace in userId', () => {
  // "  abcd..." — whitespace isn't in [0-9a-f-].
  const cookie = signSession(ALICE_ID);
  const parts = cookie.split('|');
  parts[0] = '   abcd1234-5678-9abc-def0-1234567890ab';
  const tampered = parts.join('|');
  assertStrict.equal(verifySession(tampered), null);
});

test('buildSetCookie: includes expected flags and the cookie name', () => {
  const header = buildSetCookie(ALICE_ID);
  assertStrict.match(header, new RegExp(`^${SESSION_COOKIE_NAME}=`));
  assertStrict.match(header, /HttpOnly/);
  assertStrict.match(header, /SameSite=Lax/);
  assertStrict.match(header, /Path=\//);
  assertStrict.match(header, /Max-Age=\d+/);
});

test('buildClearCookie: sets Max-Age=0', () => {
  const header = buildClearCookie();
  assertStrict.match(header, new RegExp(`^${SESSION_COOKIE_NAME}=;`));
  assertStrict.match(header, /Max-Age=0/);
});

test('SESSION_COOKIE_NAME: pins the cookie name (matches cookieParser usage)', () => {
  assertStrict.equal(SESSION_COOKIE_NAME, 'tc_uid');
});

test('verifySession: different payloads produce different signatures (different ids)', () => {
  const a = signSession(ALICE_ID);
  const b = signSession(BOB_ID);
  // Both should verify to their respective userIds.
  assertStrict.equal(verifySession(a), ALICE_ID);
  assertStrict.equal(verifySession(b), BOB_ID);
  // Cross-verification: alice's cookie should NOT verify as bob.
  assertStrict.notEqual(verifySession(a), BOB_ID);
  assertStrict.notEqual(verifySession(b), ALICE_ID);
});
