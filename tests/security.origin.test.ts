import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * F2-T5 — cross-site request rejection.
 *
 * A browser will attach the session cookie to a cross-site form post.
 * The server is the only place that can notice and refuse, and the
 * tests drive the assembled application over HTTP so the shipped
 * middleware is what decides.
 *
 * The refusal has to be complete: a refused request must not change
 * anything. The tests assert on the queries that reached the
 * database, not only on the status code.
 */

import {
  startHarness,
  harnessUser,
  type Harness,
  type QueryAnswer,
} from './helpers/httpHarness';
import { config } from '../server/config';

/**
 * The query answers the exercised routes need.
 *
 * `POST /api/chats` inserts a chat and records an analytics event;
 * `GET /api/auth/whoami` reads the user. The insert is what the
 * "the record is unchanged" assertion looks at.
 */
const QUERIES: QueryAnswer[] = [
  {
    match: /INSERT INTO chats/i,
    rows: [
      {
        id: '00000000-0000-4000-d000-000000000001',
        user_id: '00000000-0000-4000-c000-000000000001',
        title: 'New chat',
        mode: 'study',
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    match: /INSERT INTO analytics_events/i,
    rows: [],
  },
  {
    match: /FROM users WHERE id = \$1/i,
    rows: [
      {
        id: '00000000-0000-4000-c000-000000000001',
        email: 'user-1@trustcal.local',
        name: 'User One',
        role: 'student',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    // F4-T11 — the session route's cohort lookup *joins* cohort_members,
    // so a rule matching "FROM cohort_members" never caught it and the
    // route answered 500. The assertion below only checked that the
    // request was not refused, so the failure stayed invisible.
    match: /FROM\s+cohorts\s+c\s+JOIN\s+cohort_members\s+m\s+ON\s+m\.cohort_id\s*=\s*c\.id/i,
    rows: [],
  },
  {
    match: /FROM cohort_members/i,
    rows: [],
  },
  {
    match: /FROM users WHERE email = \$1/i,
    rows: [],
  },
];

/** A foreign origin — one that is definitely not this application. */
const FOREIGN_ORIGIN = 'https://evil.test';

/**
 * Runs `fn` with the configured origins and environment, restoring
 * both afterwards.
 */
async function withConfig(
  opts: { origins: string[]; env?: string },
  fn: (h: Harness) => Promise<void>
): Promise<void> {
  const previousOrigins = config.allowedOrigins;
  const previousEnv = config.env;
  config.allowedOrigins = opts.origins;
  if (opts.env !== undefined) config.env = opts.env;
  const h = await startHarness({ queries: QUERIES });
  try {
    await fn(h);
  } finally {
    config.allowedOrigins = previousOrigins;
    config.env = previousEnv;
    await h.close();
  }
}

/** The queries that inserted something. */
function inserts(h: Harness): string[] {
  return h.queries
    .filter((q) => /^INSERT/i.test(q.text.trim()))
    .map((q) => q.text);
}

// ---------------------------------------------------------------------------
// A foreign origin is refused
// ---------------------------------------------------------------------------

test('a state change carrying a foreign origin is refused', async () => {
  await withConfig({ origins: [] }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post('/api/chats', { title: 'Cross-site' }, {
      headers: { Origin: FOREIGN_ORIGIN },
    });
    assertStrict.equal(res.status, 403);
  });
});

test('a refused state change leaves the record unchanged', async () => {
  await withConfig({ origins: [] }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    await h.post('/api/chats', { title: 'Cross-site' }, {
      headers: { Origin: FOREIGN_ORIGIN },
    });
    assertStrict.deepEqual(
      inserts(h),
      [],
      'a refused request still wrote to the database'
    );
  });
});

test('the refusal body says the request was refused', async () => {
  await withConfig({ origins: [] }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post('/api/chats', { title: 'Cross-site' }, {
      headers: { Origin: FOREIGN_ORIGIN },
    });
    const body = res.body as { ok?: boolean; error?: string };
    assertStrict.equal(body.ok, false);
    assertStrict.match(body.error ?? '', /cross-origin/);
  });
});

test('a state change carrying a foreign origin is refused for every method', async () => {
  await withConfig({ origins: [] }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const foreign = { headers: { Origin: FOREIGN_ORIGIN } };
    for (const [method, path, body] of [
      ['POST', '/api/chats', { title: 'x' }],
      ['PATCH', '/api/chats/00000000-0000-4000-d000-000000000001', { title: 'x' }],
      ['PUT', '/api/chat/resources', { chat_id: '00000000-0000-4000-d000-000000000001', resource_ids: [] }],
      ['DELETE', '/api/chats/00000000-0000-4000-d000-000000000001', undefined],
    ] as const) {
      const res = await h.request(method, path, { body, ...foreign });
      assertStrict.equal(
        res.status,
        403,
        `${method} ${path} was not refused (status ${res.status})`
      );
    }
    assertStrict.deepEqual(inserts(h), []);
  });
});

// ---------------------------------------------------------------------------
// A same-origin state change is applied
// ---------------------------------------------------------------------------

test('a same-origin state change is applied', async () => {
  await withConfig({ origins: [] }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    // The origin that names the host the request was addressed to is
    // the request's own origin.
    const res = await h.post(
      '/api/chats',
      { title: 'Same-origin' },
      { headers: { Origin: h.baseUrl } }
    );
    assertStrict.equal(res.status, 200);
    assertStrict.ok(
      inserts(h).length > 0,
      'the same-origin request did not reach the database'
    );
  });
});

test('a state change from an origin on the allowlist is applied', async () => {
  await withConfig({ origins: ['https://app.example.com'] }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post(
      '/api/chats',
      { title: 'Allowed' },
      { headers: { Origin: 'https://app.example.com' } }
    );
    assertStrict.equal(res.status, 200);
  });
});

// ---------------------------------------------------------------------------
// The referrer is the fallback when there is no origin
// ---------------------------------------------------------------------------

test('a request with no origin and a same-origin referrer is permitted', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post(
      '/api/chats',
      { title: 'Referrer' },
      { headers: { Referer: `${h.baseUrl}/chats` } }
    );
    assertStrict.equal(res.status, 200);
    assertStrict.ok(inserts(h).length > 0);
  });
});

test('a request with neither origin nor referrer is refused in production', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post('/api/chats', { title: 'No headers' });
    assertStrict.equal(res.status, 403);
    assertStrict.deepEqual(inserts(h), []);
  });
});

test('a request with neither origin nor referrer is permitted in development', async () => {
  // A script calling the API directly sends neither header. Outside
  // production that is a legitimate client.
  await withConfig({ origins: [], env: 'development' }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post('/api/chats', { title: 'Script' });
    assertStrict.equal(res.status, 200);
  });
});

test('a request with a foreign referrer is refused in production', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post(
      '/api/chats',
      { title: 'Foreign referrer' },
      { headers: { Referer: 'https://evil.test/page' } }
    );
    assertStrict.equal(res.status, 403);
    assertStrict.deepEqual(inserts(h), []);
  });
});

// ---------------------------------------------------------------------------
// Safe methods are not touched
// ---------------------------------------------------------------------------

test('a safe method is not refused whatever its origin', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.get('/api/auth/whoami', {
      headers: { Origin: FOREIGN_ORIGIN },
    });
    assertStrict.notEqual(res.status, 403);
    // F4-T11 — "not refused" is not "succeeded". The route was answering
    // 500 because its cohort lookup matched no stub rule, and that was
    // invisible while the only assertion was about 403.
    assertStrict.equal(res.status, 200);
  });
});

test('the event stream connects and delivers events', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));

    // The stream is opened by the browser's event-source API, which
    // cannot carry a custom header and sends no origin. If the check
    // touched safe methods, this would never open.
    //
    // The abort controller is what closes the connection at the end of
    // the test. Cancelling the *reader* alone does not close the
    // socket — the response stays open on the server, which keeps the
    // harness's `server.close()` waiting for a connection that never
    // ends, and the test file never finishes.
    const ac = new AbortController();
    const res = await fetch(`${h.baseUrl}/api/notifications/stream`, {
      headers: { Accept: 'text/event-stream' },
      signal: ac.signal,
    });
    assertStrict.equal(res.status, 200);
    assertStrict.match(
      res.headers.get('content-type') ?? '',
      /text\/event-stream/
    );

    // The first event confirms the stream is open.
    const reader = res.body?.getReader();
    assertStrict.ok(reader, 'the stream has no body');
    const chunk = await reader.read();
    const text = new TextDecoder().decode(chunk.value);
    assertStrict.match(text, /event: ready/);
    // The caller's id is echoed back. It is the canonical UUID the
    // caller was created with.
    assertStrict.match(text, /00000000-0000-4000-c000-000000000001/);
    await reader.cancel();
    // Close the connection itself, so the server sees the client go.
    ac.abort();
  });
});

// ---------------------------------------------------------------------------
// The sign-in route
// ---------------------------------------------------------------------------

test('a sign-in carrying a foreign origin is refused', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    const res = await h.post(
      '/api/auth/login',
      { email: 'a@b.co', password: 'hunter2hunter2' },
      { headers: { Origin: FOREIGN_ORIGIN } }
    );
    assertStrict.equal(res.status, 403);
  });
});

test('a refused sign-in sets no session cookie', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    const res = await h.post(
      '/api/auth/login',
      { email: 'a@b.co', password: 'hunter2hunter2' },
      { headers: { Origin: FOREIGN_ORIGIN } }
    );
    assertStrict.equal(res.status, 403);
    const cookie = res.headers.get('set-cookie');
    assertStrict.equal(
      cookie,
      null,
      `a refused sign-in still set a cookie: ${cookie}`
    );
  });
});

test('a sign-up carrying a foreign origin is refused and creates no user', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    const res = await h.post(
      '/api/auth/sign-up',
      { email: 'new@b.co', name: 'New', password: 'hunter2hunter2' },
      { headers: { Origin: FOREIGN_ORIGIN } }
    );
    assertStrict.equal(res.status, 403);
    assertStrict.equal(res.headers.get('set-cookie'), null);
    assertStrict.deepEqual(inserts(h), []);
  });
});

test('a same-origin sign-in is not refused by the check', async () => {
  await withConfig({ origins: [], env: 'production' }, async (h) => {
    const res = await h.post(
      '/api/auth/login',
      { email: 'a@b.co', password: 'hunter2hunter2' },
      { headers: { Origin: h.baseUrl } }
    );
    // The credentials are wrong, so the route answers 401 — but not
    // 403. The origin check let it through.
    assertStrict.equal(res.status, 401);
  });
});
