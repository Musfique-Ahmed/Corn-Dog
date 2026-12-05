import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 9 — signup / login contract pins.
 *
 * Mirrors the route-layer logic (validation + role enforcement + dup
 * detection) so the behaviour is pinned without a live DB. The hash +
 * verify pieces are imported from server/auth/password.ts directly so
 * the real crypto path is exercised.
 */

import {
  hashPassword,
  verifyPassword,
  type PasswordHash,
} from '../server/auth/password';

type Role = 'student' | 'teacher' | 'admin';

interface StoredUser {
  email: string;
  name: string;
  role: Role;
  hash: PasswordHash | null; // null for legacy personas
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function isValidEmail(email: string): boolean {
  return EMAIL_RE.test(email) && email.length <= 254;
}

class DuplicateEmailError extends Error {
  constructor(email: string) {
    super(`email already registered: ${email}`);
    this.name = 'DuplicateEmailError';
  }
}

/**
 * Mirror of createUserWithPassword minus the DB round-trip. Pure store
 * + the real hash + the role coercion rule.
 */
async function createUser(
  store: StoredUser[],
  input: { email: string; name: string; password: string; role?: Role }
): Promise<StoredUser> {
  const email = String(input.email ?? '').trim().toLowerCase();
  const name = String(input.name ?? '').trim();
  const password = String(input.password ?? '');
  if (!isValidEmail(email)) throw new Error('invalid email format');
  if (!name || name.length > 120) throw new Error('name must be 1-120 characters');
  if (password.length < 8) throw new Error('password must be at least 8 characters');
  if (store.some((u) => u.email === email)) throw new DuplicateEmailError(email);
  // SECURITY: route always stores role='student' regardless of body.role.
  const user: StoredUser = {
    email,
    name,
    role: 'student',
    hash: null,
  };
  user.hash = await hashPassword(password);
  store.push(user);
  return user;
}

async function login(
  store: StoredUser[],
  email: string,
  password: string
): Promise<StoredUser> {
  const e = String(email ?? '').trim().toLowerCase();
  const u = store.find((x) => x.email === e);
  if (!u || !u.hash) return undefined as unknown as StoredUser;
  if (!(await verifyPassword(password, u.hash.hash, u.hash.salt))) {
    return undefined as unknown as StoredUser;
  }
  return u;
}

function freshStore(): StoredUser[] {
  return [
    // Legacy persona: no password, role pinned to teacher for the test.
    { email: 'legacy@trustcal.local', name: 'Legacy', role: 'teacher', hash: null },
  ];
}

// ---------------------------------------------------------------------------

test('createUser: happy path creates a student', async () => {
  const store = freshStore();
  const u = await createUser(store, {
    email: 'new@trustcal.local',
    name: 'New Student',
    password: 'hunter2hunter2',
  });
  assertStrict.equal(u.role, 'student');
  assertStrict.equal(u.email, 'new@trustcal.local');
  assertStrict.equal(u.name, 'New Student');
  assertStrict.ok(u.hash);
  assertStrict.equal(u.hash!.algo, 'scrypt');
});

test('createUser: role=teacher in body is silently forced to student', async () => {
  const store = freshStore();
  const u = await createUser(store, {
    email: 'sneaky@trustcal.local',
    name: 'Sneaky',
    password: 'hunter2hunter2',
    role: 'teacher',
  });
  assertStrict.equal(u.role, 'student');
});

test('createUser: role=admin in body is silently forced to student', async () => {
  const store = freshStore();
  const u = await createUser(store, {
    email: 'sneaky2@trustcal.local',
    name: 'Sneaky',
    password: 'hunter2hunter2',
    role: 'admin',
  });
  assertStrict.equal(u.role, 'student');
});

test('createUser: duplicate email throws DuplicateEmailError', async () => {
  const store = freshStore();
  await createUser(store, { email: 'dup@trustcal.local', name: 'A', password: 'hunter2hunter2' });
  await assertStrict.rejects(
    () => createUser(store, { email: 'dup@trustcal.local', name: 'B', password: 'hunter2hunter2' }),
    (err: Error) => err instanceof DuplicateEmailError
  );
});

test('createUser: duplicate email is case-insensitive', async () => {
  const store = freshStore();
  await createUser(store, { email: 'mixed@trustcal.local', name: 'A', password: 'hunter2hunter2' });
  await assertStrict.rejects(
    () => createUser(store, { email: 'MIXED@TrustCal.local', name: 'B', password: 'hunter2hunter2' }),
    DuplicateEmailError
  );
});

test('createUser: invalid email format rejected', async () => {
  const store = freshStore();
  for (const bad of ['', 'no-at-sign', '@no-local', 'no-domain@', 'spaces in@email.com']) {
    await assertStrict.rejects(() => createUser(store, { email: bad, name: 'X', password: 'hunter2hunter2' }), /invalid email format/);
  }
});

test('createUser: short password rejected', async () => {
  const store = freshStore();
  for (const bad of ['', 'a', '1234567']) {
    await assertStrict.rejects(() => createUser(store, { email: 'a@b.co', name: 'X', password: bad }), /password must be at least 8 characters/);
  }
});

test('createUser: empty / oversized name rejected', async () => {
  const store = freshStore();
  await assertStrict.rejects(() => createUser(store, { email: 'a@b.co', name: '', password: 'hunter2hunter2' }), /name must be 1-120 characters/);
  await assertStrict.rejects(() => createUser(store, { email: 'a@b.co', name: 'x'.repeat(121), password: 'hunter2hunter2' }), /name must be 1-120 characters/);
});

test('login: happy path returns the stored user', async () => {
  const store = freshStore();
  await createUser(store, { email: 'login@trustcal.local', name: 'L', password: 'hunter2hunter2' });
  const u = await login(store, 'login@trustcal.local', 'hunter2hunter2');
  assertStrict.ok(u);
  assertStrict.equal(u.email, 'login@trustcal.local');
});

test('login: wrong password returns nothing', async () => {
  const store = freshStore();
  await createUser(store, { email: 'login@trustcal.local', name: 'L', password: 'hunter2hunter2' });
  const u = await login(store, 'login@trustcal.local', 'hunter2WRONG');
  assertStrict.strictEqual(u, undefined);
});

test('login: unknown email returns nothing', async () => {
  const store = freshStore();
  const u = await login(store, 'nobody@trustcal.local', 'whatever1234');
  assertStrict.strictEqual(u, undefined);
});

test('login: legacy persona (no password) cannot be logged in', async () => {
  const store = freshStore();
  const u = await login(store, 'legacy@trustcal.local', 'whatever1234');
  assertStrict.strictEqual(u, undefined);
});

test('round-trip: signup then login is consistent', async () => {
  const store = freshStore();
  const created = await createUser(store, {
    email: 'rt@trustcal.local',
    name: 'Round Trip',
    password: 'hunter2hunter2',
  });
  const logged = await login(store, 'rt@trustcal.local', 'hunter2hunter2');
  assertStrict.equal(logged.email, created.email);
  assertStrict.equal(logged.role, created.role);
});

test('round-trip: signup-then-login works after a duplicate email attempt fails', async () => {
  const store = freshStore();
  await createUser(store, { email: 'rt@trustcal.local', name: 'A', password: 'hunter2hunter2' });
  await assertStrict.rejects(
    () => createUser(store, { email: 'rt@trustcal.local', name: 'B', password: 'hunter2hunter2' }),
    DuplicateEmailError
  );
  // The original user is still valid.
  const logged = await login(store, 'rt@trustcal.local', 'hunter2hunter2');
  assertStrict.ok(logged);
});