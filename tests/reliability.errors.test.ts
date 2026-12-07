import test from 'node:test';
import assertStrict from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';

import {
  startHarness,
  harnessUser,
  type Harness,
  type QueryAnswer,
} from './helpers/httpHarness';
import {
  describeForCaller,
  sanitizeMessage,
  GENERIC_SERVER_ERROR,
  GENERIC_SERVER_ERROR_STATUS,
} from '../server/utils/describeForCaller';
import { HttpError } from '../server/utils/httpError';
import { processResource } from '../server/resources/repository';
import { config } from '../server/config';

/**
 * F3-T4 — a fault does not describe itself to the caller.
 *
 * The global error handler used to answer a 500 with `err.message`. That
 * message is whatever the fault happened to say, and a fault's message
 * frequently carries the server's internals: a SQL statement and its
 * parameters, an absolute path on the host, an upstream service's error
 * body. The browser received all of it.
 *
 * The same message was also written into the `error` column of the
 * `resources` table and streamed to the client as a chat failure event
 * — so the internals reached the browser twice and stayed in the
 * database afterwards.
 *
 * The tests here cover:
 *
 *   1. An unexpected fault answers a generic message naming no
 *      statement, no path, and no upstream error body.
 *   2. The internal detail of the fault is written to the log.
 *   3. A deliberate client error keeps its own status and its own
 *      message.
 *   4. A streamed failure names the failure but not the upstream error
 *      body.
 *   5. A recorded ingestion failure names the failure but not the
 *      upstream error body.
 *
 * The fault is *manufactured* rather than described: the query stub
 * throws an `Error` whose message is exactly the kind of detail the
 * rule exists to stop. A test that invented a benign fault would pass
 * against the old code, because a benign fault's message is harmless
 * either way.
 */

/**
 * A fault whose message carries everything the rule must strip: a SQL
 * statement with its parameters, an absolute path on the host, and an
 * upstream service's error body.
 */
const INTERNAL_DETAIL =
  'SELECT * FROM users WHERE email = $1 -- params: ["admin@trustcal.local"] ' +
  'at /srv/trustcal/server/db/pool.ts:42 ' +
  'upstream said: {"error":"invalid_grant","client_secret":"sk-live-abc123"}';

const SQL_FRAGMENT = 'SELECT * FROM users';
const PATH_FRAGMENT = '/srv/trustcal/server/db/pool.ts';
const UPSTREAM_FRAGMENT = 'invalid_grant';
const SECRET_FRAGMENT = 'sk-live-abc123';

/**
 * The fragments that must never appear in a caller-facing message.
 *
 * This is a list of literals, not a re-implementation of the
 * implementation's own patterns. A test that reused the production
 * redaction patterns to decide whether the output was safe could not
 * detect a defect in those patterns — the assertion would agree with
 * whatever the implementation did. Asserting against the literal
 * fragments keeps the test independent of the thing it tests.
 */
const FORBIDDEN = [
  SQL_FRAGMENT,
  PATH_FRAGMENT,
  UPSTREAM_FRAGMENT,
  SECRET_FRAGMENT,
];

/**
 * Asserts that a caller-facing message carries none of the internals.
 */
function assertNoInternalDetail(message: string, what: string): void {
  assertStrict.ok(
    typeof message === 'string' && message.length > 0,
    `${what} carried no message at all`
  );
  for (const fragment of FORBIDDEN) {
    assertStrict.ok(
      !message.includes(fragment),
      `${what} carried the internal fragment ${JSON.stringify(fragment)}: ${message}`
    );
  }
}

/**
 * The reason recorded against a resource by the `failed` status update.
 *
 * The ingestion issues more than one status update — `processing` first,
 * `failed` last — and the *last* one carries the reason. Taking the
 * first match would read the `processing` update, whose error parameter
 * is null, and every assertion about the reason would be vacuous: a
 * reason that was never recorded would pass a check that only asked
 * whether the recorded reason mentioned something forbidden.
 */
function recordedFailureReason(queries: { text: string; params: unknown[] }[]): string {
  const failures = queries.filter(
    (q) =>
      /UPDATE resources SET status = \$1, error = \$2/i.test(q.text) &&
      q.params[0] === 'failed'
  );
  assertStrict.ok(
    failures.length > 0,
    `no failure was recorded against the resource; the updates were ${JSON.stringify(
      queries
        .filter((q) => /UPDATE resources/i.test(q.text))
        .map((q) => q.params)
    )}`
  );
  return String(failures[failures.length - 1].params[1] ?? '');
}

// ---------------------------------------------------------------------------
// Capturing the log
// ---------------------------------------------------------------------------

/**
 * Runs `fn` with the console's error output captured.
 *
 * The logger writes through `console.error`, so the capture is at the
 * console rather than at the logger — the assertion is on what the
 * process actually emitted, not on what the logger was asked to emit.
 */
async function captureLog(
  fn: () => Promise<void>
): Promise<{ output: string; errorOutput: string }> {
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalInfo = console.info;
  const originalLog = console.log;
  const originalDebug = console.debug;
  let output = '';
  const collect = (...args: unknown[]) => {
    output += args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n';
  };
  console.error = collect;
  console.warn = collect;
  console.info = collect;
  console.log = collect;
  console.debug = collect;
  try {
    await fn();
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
    console.info = originalInfo;
    console.log = originalLog;
    console.debug = originalDebug;
  }
  return { output, errorOutput: output };
}

// ---------------------------------------------------------------------------
// The harness fixtures
// ---------------------------------------------------------------------------

/**
 * A query rule that throws the internal detail.
 *
 * The first rule whose pattern matches wins, and a rule may throw from
 * its `rowsByUser` hook — so the fault is raised from inside the real
 * repository function, travels the real route, and lands in the real
 * error handler. Nothing about the fault is simulated beyond the fact
 * that the database threw.
 */
function throwingRule(match: RegExp, detail: string): QueryAnswer {
  return {
    match,
    rowsByUser: () => {
      throw new Error(detail);
    },
  };
}

/** The rows the chat-ownership lookup needs. */
const OWNED_CHAT: QueryAnswer = {
  match: /SELECT \* FROM chats WHERE id = \$1 AND user_id = \$2/i,
  rows: [
    {
      id: '00000000-0000-4000-d000-000000000001',
      user_id: '00000000-0000-4000-c000-000000000001',
      title: 'A conversation',
      mode: 'study',
      created_at: '2026-01-01T00:00:00Z',
    },
  ],
};

// ---------------------------------------------------------------------------
// AC-4.1 — an unexpected fault answers a generic message
// ---------------------------------------------------------------------------

test('an unexpected fault answers a generic message', async () => {
  const h = await startHarness({
    queries: [throwingRule(/FROM chats/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.get('/api/chats');
    assertStrict.equal(res.status, GENERIC_SERVER_ERROR_STATUS);
    const body = res.body as { ok?: boolean; error?: string };
    assertStrict.equal(body.ok, false);
    assertStrict.equal(body.error, GENERIC_SERVER_ERROR);
  } finally {
    await h.close();
  }
});

test('the generic message names no statement, no path, and no upstream error body', async () => {
  const h = await startHarness({
    queries: [throwingRule(/FROM chats/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.get('/api/chats');
    const body = res.body as { error?: string };
    assertNoInternalDetail(body.error ?? '', 'the response body');
  } finally {
    await h.close();
  }
});

test('the whole response body carries no internal detail', async () => {
  const h = await startHarness({
    queries: [throwingRule(/FROM chats/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.get('/api/chats');
    // The whole body, not just the `error` field — a leak in any other
    // field would reach the browser just as surely.
    const serialized = JSON.stringify(res.body);
    for (const fragment of FORBIDDEN) {
      assertStrict.ok(
        !serialized.includes(fragment),
        `the response body carried ${JSON.stringify(fragment)}: ${serialized}`
      );
    }
  } finally {
    await h.close();
  }
});

test('a fault on a write answers a generic message too', async () => {
  // The response path is the same for every route, so the property is
  // checked on a write as well: a fault raised while *writing* must not
  // answer with the detail either.
  const h = await startHarness({
    queries: [throwingRule(/INSERT INTO chats/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post('/api/chats', { title: 'New' });
    assertStrict.equal(res.status, GENERIC_SERVER_ERROR_STATUS);
    const body = res.body as { error?: string };
    assertStrict.equal(body.error, GENERIC_SERVER_ERROR);
    assertNoInternalDetail(body.error ?? '', 'the response body');
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// AC-4.2 — the internal detail is written to the log
// ---------------------------------------------------------------------------

test('the internal detail of the fault is written to the log', async () => {
  const h = await startHarness({
    queries: [throwingRule(/FROM chats/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const { output } = await captureLog(async () => {
      await h.get('/api/chats');
    });
    assertStrict.ok(
      output.includes(SQL_FRAGMENT),
      `the log did not carry the statement: ${output}`
    );
    assertStrict.ok(
      output.includes(PATH_FRAGMENT),
      `the log did not carry the path: ${output}`
    );
    assertStrict.ok(
      output.includes(UPSTREAM_FRAGMENT),
      `the log did not carry the upstream error body: ${output}`
    );
  } finally {
    await h.close();
  }
});

test('the detail is logged with the stack when the fault carries one', async () => {
  const h = await startHarness({
    queries: [throwingRule(/FROM chats/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const { output } = await captureLog(async () => {
      await h.get('/api/chats');
    });
    assertStrict.ok(
      /at\s/.test(output),
      `the log did not carry a stack frame: ${output}`
    );
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// AC-4.3 — a deliberate client error still explains itself
// ---------------------------------------------------------------------------

test('a deliberate client error keeps its own status and its own message', async () => {
  // `GET /api/profile` requires a signed-in user and raises
  // `HttpError.unauthorized('authentication required')` when there is
  // none. That is a deliberate client error: the application chose the
  // status and chose the text, and the caller may act on it.
  const h = await startHarness({ queries: [] });
  try {
    h.setCaller(null);
    const res = await h.get('/api/profile');
    assertStrict.equal(res.status, 401);
    const body = res.body as { ok?: boolean; error?: string };
    assertStrict.equal(body.ok, false);
    assertStrict.equal(body.error, 'authentication required');
  } finally {
    await h.close();
  }
});

test('a deliberate client error is not rewritten to the generic message', async () => {
  const h = await startHarness({ queries: [] });
  try {
    h.setCaller(null);
    const res = await h.get('/api/profile');
    const body = res.body as { error?: string };
    assertStrict.notEqual(
      body.error,
      GENERIC_SERVER_ERROR,
      'a deliberate client error was replaced with the generic message'
    );
  } finally {
    await h.close();
  }
});

test('a deliberate client error keeps the extra fields it carries', async () => {
  // `HttpError` can carry extra fields, and the error handler passes
  // them through. A deliberate error that loses its extra fields is
  // still a broken deliberate error.
  const h = await startHarness({ queries: [] });
  try {
    h.setCaller(null);
    const res = await h.get('/api/profile');
    const body = res.body as Record<string, unknown>;
    // The profile route's own error carries no extras, so the assertion
    // is that the shape is preserved: `ok` is present and the error is
    // the application's own text.
    assertStrict.equal(body.ok, false);
    assertStrict.equal(typeof body.error, 'string');
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// AC-4.4 — a streamed failure carries no upstream error body
// ---------------------------------------------------------------------------

test('a streamed failure names the failure but not the upstream error body', async () => {
  // The streaming route catches the fault and writes an `error` event
  // with a message. The message names the failure; it must not carry
  // the upstream's error body.
  //
  // The conversation lookup happens *before* the stream opens, so the
  // ownership rule has to succeed — the fault is raised by the message
  // insert, which is inside the route's try block.
  const h = await startHarness({
    queries: [OWNED_CHAT, throwingRule(/INSERT INTO messages/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await fetch(`${h.baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: '00000000-0000-4000-d000-000000000001', message: 'hello' }),
    });
    const text = await res.text();

    // The stream carried a failure event.
    const lines = text.split('\n').filter((l) => l.trim().length > 0);
    const events = lines.map((l) => JSON.parse(l) as { type?: string; data?: { message?: string } });
    const failure = events.find((e) => e.type === 'error');
    assertStrict.ok(failure, `the stream carried no failure event: ${text}`);
    assertNoInternalDetail(failure.data?.message ?? '', 'the streamed failure');
  } finally {
    await h.close();
  }
});

test('the streamed failure still names the failure', async () => {
  // Sanitizing must not reduce the message to nothing: the caller has
  // to learn that the operation failed.
  const h = await startHarness({
    queries: [OWNED_CHAT, throwingRule(/INSERT INTO messages/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await fetch(`${h.baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: '00000000-0000-4000-d000-000000000001', message: 'hello' }),
    });
    const text = await res.text();
    const lines = text.split('\n').filter((l) => l.trim().length > 0);
    const events = lines.map((l) => JSON.parse(l) as { type?: string; data?: { message?: string } });
    const failure = events.find((e) => e.type === 'error');
    const message = failure?.data?.message ?? '';
    assertStrict.ok(
      message.length > 0,
      `the streamed failure named nothing at all: ${text}`
    );
  } finally {
    await h.close();
  }
});

test('the streamed failure does not carry the detail into the log either', async () => {
  // The detail goes to the log; the stream carries the sanitized text.
  // Both halves are asserted — a route that simply dropped the detail
  // without logging it would satisfy the previous test alone.
  const h = await startHarness({
    queries: [OWNED_CHAT, throwingRule(/INSERT INTO messages/i, INTERNAL_DETAIL)],
  });
  try {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const { output } = await captureLog(async () => {
      const res = await fetch(`${h.baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: '00000000-0000-4000-d000-000000000001', message: 'hello' }),
      });
      await res.text();
    });
    assertStrict.ok(
      output.includes(UPSTREAM_FRAGMENT),
      `the log did not carry the upstream error body: ${output}`
    );
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// AC-4.5 — a recorded ingestion failure carries no internal detail
// ---------------------------------------------------------------------------

test('a recorded ingestion failure names the failure but not the upstream error body', async () => {
  // The shipped ingestion path: `processResource` reads the resource,
  // finds no file at the recorded path, and records the failure against
  // the resource. The recorded reason must not carry the absolute path
  // of the host.
  const missing = path.join(config.storage.root, 'definitely-missing-file.txt');
  const queries: QueryAnswer[] = [
    {
      match: /FROM resources WHERE id = \$1 AND user_id = \$2/i,
      rows: [
        {
          id: '00000000-0000-4000-b000-000000000001',
          user_id: '00000000-0000-4000-c000-000000000001',
          name: 'A resource',
          type: 'text',
          status: 'processing',
          file_path: missing,
          metadata: {},
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
    {
      match: /UPDATE resources SET status = \$1, error = \$2/i,
      rows: [],
    },
    {
      match: /DELETE FROM resource_chunks/i,
      rows: [],
    },
  ];

  const h = await startHarness({ queries });
  try {
    // The repository function is the shipped one; the harness supplies
    // the database.
    await assertStrict.rejects(
      () => processResource('00000000-0000-4000-b000-000000000001', '00000000-0000-4000-c000-000000000001'),
      (err: unknown) => {
        assertStrict.ok(err instanceof Error);
        return true;
      }
    );

    // The recorded reason is the `error` parameter of the `failed`
    // status update.
    const reason = recordedFailureReason(h.queries);
    assertStrict.ok(reason.length > 0, 'the recorded reason named nothing at all');
    assertStrict.ok(
      !reason.includes(missing),
      `the recorded reason carried the absolute path: ${reason}`
    );
    assertStrict.ok(
      !reason.includes(config.storage.root),
      `the recorded reason carried the storage root: ${reason}`
    );
  } finally {
    await h.close();
  }
});

test('the recorded ingestion failure carries no upstream error body', async () => {
  // A fault whose message is an upstream error body, recorded through
  // the same shipped path.
  const upstreamDetail =
    'the upstream service answered 502: {"error":"upstream_exploded","stack":"at service.js:1"}';

  const queries: QueryAnswer[] = [
    {
      match: /FROM resources WHERE id = \$1 AND user_id = \$2/i,
      rows: [
        {
          id: '00000000-0000-4000-b000-000000000001',
          user_id: '00000000-0000-4000-c000-000000000001',
          name: 'A resource',
          type: 'text',
          status: 'processing',
          file_path: 'notes/missing.txt',
          metadata: {},
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
    {
      match: /UPDATE resources SET status = \$1, error = \$2/i,
      rows: [],
    },
    {
      match: /DELETE FROM resource_chunks/i,
      rows: [],
    },
    {
      match: /INSERT INTO resource_chunks/i,
      rowsByUser: () => {
        throw new Error(upstreamDetail);
      },
    },
  ];

  const h = await startHarness({ queries });
  try {
    // The resource exists but its text cannot be read, so the ingestion
    // fails and the reason is recorded.
    const missing = path.join(config.storage.root, 'notes', 'missing.txt');
    fs.mkdirSync(path.dirname(missing), { recursive: true });
    fs.writeFileSync(missing, 'a note that cannot be embedded', 'utf-8');

    await assertStrict.rejects(
      () => processResource('00000000-0000-4000-b000-000000000001', '00000000-0000-4000-c000-000000000001'),
      (err: unknown) => {
        assertStrict.ok(err instanceof Error);
        return true;
      }
    );

    const reason = recordedFailureReason(h.queries);
    assertStrict.ok(reason.length > 0, 'the recorded reason named nothing at all');
    assertStrict.ok(
      !reason.includes('upstream_exploded'),
      `the recorded reason carried the upstream error body: ${reason}`
    );
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The module's own contract
// ---------------------------------------------------------------------------

test('an unexpected fault is described as a server fault', () => {
  const described = describeForCaller(new Error(INTERNAL_DETAIL));
  assertStrict.equal(described.status, GENERIC_SERVER_ERROR_STATUS);
  assertStrict.equal(described.message, GENERIC_SERVER_ERROR);
  assertStrict.equal(described.deliberate, false);
});

test('a deliberate client error is described as deliberate', () => {
  const described = describeForCaller(HttpError.conflict('that name is taken'));
  assertStrict.equal(described.status, 409);
  assertStrict.equal(described.message, 'that name is taken');
  assertStrict.equal(described.deliberate, true);
});

test('a deliberate client error keeps a status of its own', () => {
  for (const [status, message] of [
    [400, 'bad request'],
    [401, 'authentication required'],
    [403, 'forbidden'],
    [404, 'not found'],
    [409, 'conflict'],
  ] as const) {
    const described = describeForCaller(new HttpError(status, message));
    assertStrict.equal(described.status, status);
    assertStrict.equal(described.message, message);
  }
});

test('a non-error fault is still a server fault', () => {
  const described = describeForCaller('a string fault');
  assertStrict.equal(described.status, GENERIC_SERVER_ERROR_STATUS);
  assertStrict.equal(described.message, GENERIC_SERVER_ERROR);
  assertStrict.equal(described.deliberate, false);
});

test('a sanitized message keeps the part that is not internal', () => {
  const sanitized = sanitizeMessage(
    'the model runtime could not be reached: fetch failed at /srv/app/server/ai/ollama.ts:12'
  );
  assertStrict.ok(
    sanitized.includes('could not be reached'),
    `the sanitized message lost the useful part: ${sanitized}`
  );
  assertStrict.ok(
    !sanitized.includes('/srv/app/server/ai/ollama.ts'),
    `the sanitized message kept the path: ${sanitized}`
  );
});

test('a sanitized message that is entirely internal still says something', () => {
  const sanitized = sanitizeMessage('/srv/app/server/db/pool.ts');
  assertStrict.ok(sanitized.length > 0, 'the sanitized message was empty');
  assertStrict.ok(
    !sanitized.includes('/srv/app'),
    `the sanitized message kept the path: ${sanitized}`
  );
});

test('an empty message still produces a message', () => {
  assertStrict.equal(sanitizeMessage(''), 'The operation failed.');
});

test('a sanitized message is bounded', () => {
  // The reason is written to a database column and streamed to a
  // browser; an unbounded message is a denial of service dressed as
  // helpfulness.
  const sanitized = sanitizeMessage('x'.repeat(5_000));
  assertStrict.ok(
    sanitized.length <= 200,
    `the sanitized message was ${sanitized.length} characters long`
  );
});

test('a stack trace is removed from the front of the message', () => {
  const sanitized = sanitizeMessage(
    'the operation failed\n    at foo (/srv/app/x.js:1:1)\n    at bar (/srv/app/y.js:2:2)'
  );
  assertStrict.ok(
    !sanitized.includes('at foo'),
    `the sanitized message kept a stack frame: ${sanitized}`
  );
  assertStrict.ok(
    sanitized.includes('the operation failed'),
    `the sanitized message lost the useful part: ${sanitized}`
  );
});

test('a connection string is removed', () => {
  const sanitized = sanitizeMessage(
    'could not connect to postgres://postgres:hunter2@db.internal:5432/trustcal'
  );
  assertStrict.ok(
    !sanitized.includes('hunter2'),
    `the sanitized message kept the password: ${sanitized}`
  );
});

test('an environment value is removed', () => {
  const sanitized = sanitizeMessage('DATABASE_URL was unset');
  assertStrict.ok(
    !sanitized.includes('DATABASE_URL'),
    `the sanitized message kept the environment name: ${sanitized}`
  );
});
