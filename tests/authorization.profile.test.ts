import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { startHarness, harnessUser, okData } from './helpers/httpHarness';

/**
 * F1 — profile authorization.
 *
 * Two defects are covered here:
 *
 *   1. The profile write built its SQL SET clause from the keys of the
 *      submitted object, so `role`, `email`, `id`, `password_hash`,
 *      `password_salt`, and `password_algo` were all writable through
 *      PATCH /api/profile.
 *
 *   2. The profile read resolved its subject from the default account
 *      rather than from the caller's session, so every caller received
 *      the same user.
 *
 * The tests drive the real Express application over HTTP. The SQL is
 * answered from an in-memory row by the harness, so the shipped query —
 * including its SET clause and its WHERE clause — is what runs.
 */

const ME = harnessUser('11111111-1111-4111-8111-111111111111', 'student', 'me');
const OTHER = harnessUser('22222222-2222-4222-8222-222222222222', 'admin', 'other');

/** The users table as the harness serves it. */
function userRow(u: { id: string; email: string; name: string; role: string }) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    avatar: null,
    university: null,
    academic_year: null,
    study_level: null,
    subjects: null,
    learning_style: null,
    practicing_area: null,
    password_hash: 'hash-abc',
    password_salt: 'salt-abc',
    password_algo: 'scrypt',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

const ME_ROW = userRow(ME);
const OTHER_ROW = userRow(OTHER);

/**
 * Answers the users table. The UPDATE writes the supplied values onto the
 * row for exactly the columns the statement's SET clause names, so a
 * column the statement did not name keeps its previous value — which is
 * what makes the mass-assignment defect observable.
 */
const QUERIES = [
  {
    match: /UPDATE users SET/i,
    rowsByUser: (userId: string, params: unknown[], text: string) => {
      const row = userId === ME.id ? ME_ROW : OTHER_ROW;
      const setClause = text.slice(
        text.indexOf('SET') + 3,
        text.indexOf('WHERE id =')
      );
      const columns = setClause
        .split(',')
        .map((c) => c.trim().split(/\s*=\s*/)[0])
        .filter(Boolean);
      const values = params.slice(0, -1);
      columns.forEach((col, i) => {
        if (values[i] !== undefined) (row as Record<string, unknown>)[col] = values[i];
      });
      return [row];
    },
  },
  {
    match: /SELECT \* FROM users WHERE id = \$1/i,
    rowsByUser: (userId: string) => (userId === ME.id ? [ME_ROW] : [OTHER_ROW]),
  },
];

async function harness(caller: typeof ME | null = ME) {
  return startHarness({ caller, queries: QUERIES });
}

test('a profile update carrying the account role leaves the role unchanged', async () => {
  const h = await harness();
  try {
    const res = await h.patch('/api/profile', { role: 'admin' });
    assertStrict.equal(res.status, 200);
    assertStrict.equal(okData<Record<string, unknown>>(res.body).role, 'student');
  } finally {
    await h.close();
  }
});

test('a profile update setting the display name applies the new display name', async () => {
  const h = await harness();
  try {
    const res = await h.patch('/api/profile', { name: 'New Name' });
    assertStrict.equal(res.status, 200);
    assertStrict.equal(okData<Record<string, unknown>>(res.body).name, 'New Name');
  } finally {
    await h.close();
  }
});

test('a profile update carrying another user identifier leaves that account unchanged', async () => {
  const h = await harness();
  try {
    const res = await h.patch('/api/profile', { id: OTHER.id, name: 'Mine' });
    assertStrict.equal(res.status, 200);
    assertStrict.equal(okData<Record<string, unknown>>(res.body).id, ME.id);
  } finally {
    await h.close();
  }
});

test('a profile update carrying the password hash and salt leaves both unchanged', async () => {
  const h = await harness();
  try {
    const res = await h.patch('/api/profile', {
      password_hash: 'evil',
      password_salt: 'evil',
      password_algo: 'md5',
      name: 'Still Mine',
    });
    assertStrict.equal(res.status, 200);
    const data = okData<Record<string, unknown>>(res.body);
    assertStrict.equal(data.password_hash, 'hash-abc');
    assertStrict.equal(data.password_salt, 'salt-abc');
    assertStrict.equal(data.password_algo, 'scrypt');
    // The entitled field in the same request is still applied.
    assertStrict.equal(data.name, 'Still Mine');
  } finally {
    await h.close();
  }
});

test('a profile update carrying a different email leaves the account email unchanged', async () => {
  const h = await harness();
  try {
    const res = await h.patch('/api/profile', { email: 'attacker@evil.test' });
    assertStrict.equal(res.status, 200);
    assertStrict.equal(okData<Record<string, unknown>>(res.body).email, ME.email);
  } finally {
    await h.close();
  }
});

test('a profile update setting an unsupported practicing area answers a client error naming the field', async () => {
  const h = await harness();
  try {
    const res = await h.patch('/api/profile', { practicing_area: 'atlantis' });
    assertStrict.equal(res.status, 400);
    assertStrict.match((res.body as { error: string }).error, /practicing_area/);
  } finally {
    await h.close();
  }
});

test('the profile endpoint returns the caller own identifier and display name', async () => {
  const h = await harness();
  try {
    const res = await h.get('/api/profile');
    assertStrict.equal(res.status, 200);
    const data = okData<Record<string, unknown>>(res.body);
    assertStrict.equal(data.id, ME.id);
    assertStrict.equal(data.name, ME.name);
  } finally {
    await h.close();
  }
});

test('the profile endpoint answers an unauthorized status for a caller with no session', async () => {
  const h = await harness(null);
  try {
    const res = await h.get('/api/profile');
    assertStrict.equal(res.status, 401);
  } finally {
    await h.close();
  }
});
