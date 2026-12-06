import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * F2-T2 — the per-tier rate limiters.
 *
 * The tests drive the assembled Express application over HTTP, so the
 * shipped middleware — the tier mount points, the key, the refusal
 * response — is what is under test. The allowances are made small
 * through the environment variables the limiter reads, so exhausting
 * one takes a handful of requests rather than a hundred.
 *
 * The limiter's counters live in process memory and are keyed by the
 * tier name and the allowance values, so each test sets its own
 * allowance and therefore gets its own counters.
 */

import { startHarness, harnessUser, type Harness } from './helpers/httpHarness';

/**
 * Sets the allowance for a tier and returns a restore function.
 *
 * The environment is read when the limiter is built, so this must run
 * before `startHarness` — the harness constructs the app, and the app
 * constructs the limiters.
 */
function withTierLimit(
  tier: string,
  limit: number,
  windowMs = 60_000
): () => void {
  const limitKey = `RATE_LIMIT_${tier.toUpperCase()}_LIMIT`;
  const windowKey = `RATE_LIMIT_${tier.toUpperCase()}_WINDOW_MS`;
  const prevLimit = process.env[limitKey];
  const prevWindow = process.env[windowKey];
  process.env[limitKey] = String(limit);
  process.env[windowKey] = String(windowMs);
  return () => {
    if (prevLimit === undefined) delete process.env[limitKey];
    else process.env[limitKey] = prevLimit;
    if (prevWindow === undefined) delete process.env[windowKey];
    else process.env[windowKey] = prevWindow;
  };
}

/**
 * The query answers the exercised routes need.
 *
 * The authentication routes look the user up by email; every attempt
 * after the first fails the password check. The rules here are broad
 * enough that the limiter — not the database — is what refuses the
 * request.
 */
const QUERIES = [
  {
    match: /FROM users WHERE email = \$1/i,
    rowsByUser: (_u: string, params: unknown[]) => [
      {
        id: '00000000-0000-4000-c000-000000000001',
        email: String(params[0]),
        name: 'Test',
        role: 'student',
        password_hash: 'c2NyeXB0J0g9MzI3Njgscj04LHA9MSR4eHl6',
        password_salt: 'scrypt$N=32768,r=8,p=1$00112233445566778899aabbccddeeff',
        password_algo: 'scrypt',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    match: /SELECT \* FROM users WHERE id = \$1/i,
    rows: [],
  },
  {
    // F4-T11 — the session route's cohort lookup *joins* cohort_members;
    // a rule matching "FROM cohort_members" never caught it.
    match: /FROM\s+cohorts\s+c\s+JOIN\s+cohort_members\s+m\s+ON\s+m\.cohort_id\s*=\s*c\.id/i,
    rows: [],
  },
  {
    match: /FROM cohort_members/i,
    rows: [],
  },
  {
    match: /FROM cohorts/i,
    rows: [],
  },
  {
    match: /FROM chats/i,
    rows: [],
  },
];

/** Runs `fn` with a harness, restoring the environment afterwards. */
async function withHarness(
  fn: (h: Harness) => Promise<void>
): Promise<void> {
  const h = await startHarness({ queries: QUERIES });
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

// ---------------------------------------------------------------------------
// The authentication tier
// ---------------------------------------------------------------------------

test('the sign-in allowance is exhausted and the next attempt is refused', async () => {
  const restore = withTierLimit('auth', 3);
  try {
    await withHarness(async (h) => {
      for (let i = 0; i < 3; i++) {
        const res = await h.post('/api/auth/login', {
          email: 'a@b.co',
          password: 'wrong-password',
        });
        assertStrict.notEqual(
          res.status,
          429,
          `attempt ${i + 1} should not have been refused`
        );
      }
      const refused = await h.post('/api/auth/login', {
        email: 'a@b.co',
        password: 'wrong-password',
      });
      assertStrict.equal(refused.status, 429);
    });
  } finally {
    restore();
  }
});

test('the account-creation allowance is exhausted and the next attempt is refused', async () => {
  const restore = withTierLimit('auth', 2);
  try {
    await withHarness(async (h) => {
      for (let i = 0; i < 2; i++) {
        const res = await h.post('/api/auth/sign-up', {
          email: 'new@b.co',
          name: 'New',
          password: 'hunter2hunter2',
        });
        assertStrict.notEqual(
          res.status,
          429,
          `attempt ${i + 1} should not have been refused`
        );
      }
      const refused = await h.post('/api/auth/sign-up', {
        email: 'new@b.co',
        name: 'New',
        password: 'hunter2hunter2',
      });
      assertStrict.equal(refused.status, 429);
    });
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// The generation tier
// ---------------------------------------------------------------------------

test('the generation allowance is exhausted and the next attempt is refused', async () => {
  const restore = withTierLimit('generation', 2);
  try {
    await withHarness(async (h) => {
      h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
      for (let i = 0; i < 2; i++) {
        const res = await h.post('/api/chat/stream', {
          chat_id: '00000000-0000-4000-d000-000000000001',
          message: 'hello',
        });
        assertStrict.notEqual(
          res.status,
          429,
          `attempt ${i + 1} should not have been refused`
        );
      }
      const refused = await h.post('/api/chat/stream', {
        chat_id: '00000000-0000-4000-d000-000000000001',
        message: 'hello',
      });
      assertStrict.equal(refused.status, 429);
    });
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// The ingestion tier
// ---------------------------------------------------------------------------

test('the ingestion allowance is exhausted and the next attempt is refused', async () => {
  const restore = withTierLimit('ingestion', 2);
  try {
    await withHarness(async (h) => {
      h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
      for (let i = 0; i < 2; i++) {
        const res = await h.post('/api/resources/url', {
          url: 'https://example.org/guideline.pdf',
        });
        assertStrict.notEqual(
          res.status,
          429,
          `attempt ${i + 1} should not have been refused`
        );
      }
      const refused = await h.post('/api/resources/url', {
        url: 'https://example.org/guideline.pdf',
      });
      assertStrict.equal(refused.status, 429);
    });
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// One caller's exhaustion does not refuse another
// ---------------------------------------------------------------------------

test("one user's exhaustion does not refuse a second user", async () => {
  const restore = withTierLimit('generation', 2);
  try {
    await withHarness(async (h) => {
      h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
      for (let i = 0; i < 2; i++) {
        await h.post('/api/chat/stream', { chat_id: '00000000-0000-4000-d000-000000000001', message: 'hi' });
      }
      const refused = await h.post('/api/chat/stream', {
        chat_id: '00000000-0000-4000-d000-000000000001',
        message: 'hi',
      });
      assertStrict.equal(refused.status, 429);

      // A different signed-in user has their own allowance.
      h.setCaller(harnessUser('00000000-0000-4000-c000-000000000002', 'student'));
      const allowed = await h.post('/api/chat/stream', {
        chat_id: '00000000-0000-4000-d000-000000000002',
        message: 'hi',
      });
      assertStrict.notEqual(
        allowed.status,
        429,
        'the second user was refused by the first user’s exhaustion'
      );
    });
  } finally {
    restore();
  }
});

test('an exhausted tier does not refuse a different tier', async () => {
  const restoreAuth = withTierLimit('auth', 1);
  const restoreGeneration = withTierLimit('generation', 50);
  try {
    await withHarness(async (h) => {
      h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
      await h.post('/api/auth/login', { email: 'a@b.co', password: 'wrong' });
      const refused = await h.post('/api/auth/login', {
        email: 'a@b.co',
        password: 'wrong',
      });
      assertStrict.equal(refused.status, 429);

      // The generation allowance is untouched.
      const allowed = await h.post('/api/chat/stream', {
        chat_id: '00000000-0000-4000-d000-000000000001',
        message: 'hi',
      });
      assertStrict.notEqual(allowed.status, 429);
    });
  } finally {
    restoreAuth();
    restoreGeneration();
  }
});

// ---------------------------------------------------------------------------
// The refusal carries a retry-after header
// ---------------------------------------------------------------------------

test('a refusal carries a retry-after header', async () => {
  const restore = withTierLimit('auth', 1);
  try {
    await withHarness(async (h) => {
      await h.post('/api/auth/login', { email: 'a@b.co', password: 'wrong' });
      const refused = await h.post('/api/auth/login', {
        email: 'a@b.co',
        password: 'wrong',
      });
      assertStrict.equal(refused.status, 429);
      const retryAfter = refused.headers.get('retry-after');
      assertStrict.notEqual(retryAfter, null, 'no Retry-After header');
      const seconds = Number(retryAfter);
      assertStrict.ok(
        Number.isFinite(seconds) && seconds > 0,
        `Retry-After was ${retryAfter}`
      );
    });
  } finally {
    restore();
  }
});

test('a refusal body reports the delay in seconds', async () => {
  const restore = withTierLimit('auth', 1);
  try {
    await withHarness(async (h) => {
      await h.post('/api/auth/login', { email: 'a@b.co', password: 'wrong' });
      const refused = await h.post('/api/auth/login', {
        email: 'a@b.co',
        password: 'wrong',
      });
      const body = refused.body as { ok?: boolean; error?: string; retry_after_seconds?: number };
      assertStrict.equal(body.ok, false);
      assertStrict.equal(body.error, 'too many requests');
      assertStrict.ok(
        typeof body.retry_after_seconds === 'number' &&
          body.retry_after_seconds > 0,
        'the body does not report the delay'
      );
    });
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// The general allowance
// ---------------------------------------------------------------------------

test('the general allowance is exhausted and the next request is refused', async () => {
  const restore = withTierLimit('general', 3);
  try {
    await withHarness(async (h) => {
      h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
      for (let i = 0; i < 3; i++) {
        const res = await h.get('/api/cohorts');
        assertStrict.notEqual(res.status, 429, `attempt ${i + 1} was refused`);
      }
      const refused = await h.get('/api/cohorts');
      assertStrict.equal(refused.status, 429);
    });
  } finally {
    restore();
  }
});

test('the health probe is never refused by the general allowance', async () => {
  const restore = withTierLimit('general', 1);
  try {
    await withHarness(async (h) => {
      for (let i = 0; i < 5; i++) {
        const res = await h.get('/api/health');
        assertStrict.notEqual(
          res.status,
          429,
          'the health probe was refused by a rate limiter'
        );
      }
    });
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

test('the limiter keys on the signed-in user, not the address', async () => {
  const restore = withTierLimit('general', 2);
  try {
    await withHarness(async (h) => {
      // Two different users from the same address each get their own
      // allowance.
      h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
      await h.get('/api/cohorts');
      await h.get('/api/cohorts');
      const refused = await h.get('/api/cohorts');
      assertStrict.equal(refused.status, 429, 'the first user was not refused');

      h.setCaller(harnessUser('00000000-0000-4000-c000-000000000002', 'student'));
      const allowed = await h.get('/api/cohorts');
      assertStrict.notEqual(
        allowed.status,
        429,
        'the second user was refused by the first user’s exhaustion'
      );
    });
  } finally {
    restore();
  }
});
