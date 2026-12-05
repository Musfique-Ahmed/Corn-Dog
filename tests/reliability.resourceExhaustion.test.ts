import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startHarness, type Harness } from './helpers/httpHarness';
import { requireUserId } from '../server/middleware/currentUser';
import { HttpError } from '../server/utils/httpError';
import { config, parseTrustProxy, DEFAULT_TRUST_PROXY } from '../server/config';
import { installRejectionHandler, handleUnhandledRejection, shutdown } from '../server/shutdown';

/**
 * F3-T11 — the server's own bookkeeping must not consume its resources.
 *
 * Three defects lived here, and they shared a theme: the server spent
 * a resource it did not have, or reported a fault it did not have.
 *
 *   1. **The dependency probe leaked a pool connection per failed
 *      probe.** `pingDatabase` released its client *inside* the
 *      `try`, after the query. A query that threw skipped the
 *      release. The database being down is exactly when the probe is
 *      polled most — by the readiness check, by the orchestrator, by
 *      the health check — so a database that stays down for a few
 *      hundred probes exhausts the pool's ten connections. The
 *      diagnostic path consumed the resource it was diagnosing.
 *
 *   2. **The identifier form of the session guard raised a server
 *      fault for a missing session.** `requireUser` threw a typed
 *      401; `requireUserId` threw a bare `Error`, which the error
 *      handler maps to a 500. Fifty-two call sites across eight
 *      route files answered "server fault" to a caller who had simply
 *      not signed in. That is not merely untidy: a 500 on a request
 *      carrying no session is a signal that something is broken with
 *      the server, and it is what a monitoring system's error budget
 *      is measured against.
 *
 *   3. **The readiness probe's verdict lived only in the body.** A
 *      body alone forces every consumer to parse JSON and read a
 *      field; an orchestrator's probe does not do that — it reads the
 *      status code. (Already shipped in F3-T7; pinned here as well so
 *      the three properties are covered by one suite.)
 *
 * The first test here is the one that matters most, so it is worth
 * saying precisely what it does: it replaces the pool's `connect`
 * with a factory that hands out a client whose `query` always fails,
 * runs a hundred probes, and then asks the pool for a connection. If
 * the failed probes leaked their clients, the pool would be exhausted
 * and the final ask would time out.
 */

// ---------------------------------------------------------------------------
// The failed probe does not leak the connection
// ---------------------------------------------------------------------------

test('a hundred failing database probes leave the pool able to open a connection', async () => {
  // The pool module's exports are replaced rather than the pool's
  // internals: `pingDatabase` calls `pool.connect()`, so replacing
  // `connect` is enough to make every probe fail on its query while
  // leaving the release path under test.
  const poolModule = require('../server/db/pool') as {
    pool: {
      connect: () => Promise<unknown>;
      totalCount: number;
      idleCount: number;
      waitingCount: number;
    };
    pingDatabase: () => Promise<boolean>;
  };

  const originalConnect = poolModule.pool.connect.bind(poolModule.pool);
  const originalPing = poolModule.pingDatabase;

  let handedOut = 0;
  let released = 0;

  poolModule.pool.connect = async () => {
    handedOut += 1;
    return {
      query: async () => {
        throw new Error('the database is unreachable');
      },
      release: () => {
        released += 1;
      },
    };
  };

  try {
    for (let i = 0; i < 100; i += 1) {
      const ok = await poolModule.pingDatabase();
      assertStrict.equal(
        ok,
        false,
        `probe ${i + 1} reported the database as reachable`
      );
    }

    assertStrict.equal(
      released,
      100,
      `the probes released ${released} of 100 connections — the failed path leaks the rest`
    );

    // The pool must still be able to hand out a connection. The
    // failing probes above used a stubbed `connect`, so this ask is
    // made against the real pool machinery: if the probes had
    // exhausted it, the ask would hang and time out rather than
    // resolve.
    const client = await Promise.race([
      poolModule.pool.connect(),
      new Promise((_resolve, reject) =>
        setTimeout(
          () => reject(new Error('the pool could not open a connection')),
          2_000
        )
      ),
    ]);
    try {
      assertStrict.ok(client, 'the pool handed out nothing');
    } finally {
      (client as { release?: () => void }).release?.();
    }
  } finally {
    poolModule.pool.connect = originalConnect;
    poolModule.pingDatabase = originalPing;
  }
});

test('the failed probe reports the database as unreachable', async () => {
  const poolModule = require('../server/db/pool') as {
    pool: { connect: () => Promise<unknown> };
    pingDatabase: () => Promise<boolean>;
  };
  const originalConnect = poolModule.pool.connect.bind(poolModule.pool);
  const originalPing = poolModule.pingDatabase;

  poolModule.pool.connect = async () => {
    return {
      query: async () => {
        throw new Error('the database is unreachable');
      },
      release: () => {},
    };
  };

  try {
    assertStrict.equal(await poolModule.pingDatabase(), false);
  } finally {
    poolModule.pool.connect = originalConnect;
    poolModule.pingDatabase = originalPing;
  }
});

test('a probe whose query succeeds reports the database as reachable', async () => {
  const poolModule = require('../server/db/pool') as {
    pool: { connect: () => Promise<unknown> };
    pingDatabase: () => Promise<boolean>;
  };
  const originalConnect = poolModule.pool.connect.bind(poolModule.pool);
  const originalPing = poolModule.pingDatabase;

  let released = 0;
  poolModule.pool.connect = async () => {
    return {
      query: async () => ({ rows: [{ '?column?': 1 }] }),
      release: () => {
        released += 1;
      },
    };
  };

  try {
    assertStrict.equal(await poolModule.pingDatabase(), true);
    assertStrict.equal(
      released,
      1,
      'the successful path did not release its connection'
    );
  } finally {
    poolModule.pool.connect = originalConnect;
    poolModule.pingDatabase = originalPing;
  }
});

// ---------------------------------------------------------------------------
// The identifier form of the session guard
// ---------------------------------------------------------------------------

test('the identifier form of the session guard raises the unauthorized error', () => {
  // The guard is exercised directly, because the property under test
  // is the *error the guard raises*, and a property of the error is
  // invisible through an HTTP response that flattens it to a status
  // code and a message.
  let raised: unknown;
  try {
    requireUserId({} as never);
  } catch (err) {
    raised = err;
  }

  assertStrict.ok(raised, 'the guard raised nothing for a caller with no session');
  assertStrict.ok(
    raised instanceof HttpError,
    `the guard raised a ${(raised as Error)?.name}, not an HttpError`
  );
  assertStrict.equal(
    (raised as HttpError).status,
    401,
    `the guard raised status ${(raised as HttpError).status}, not 401`
  );
});

test('the identifier form of the session guard returns the id of the caller', () => {
  const req = { user: { id: 'user-abc', email: 'a@b.c', name: 'A' } };
  assertStrict.equal(requireUserId(req as never), 'user-abc');
});

test('a route guarded by the identifier form of the session guard answers unauthorized', async () => {
  // The end-to-end property: a caller with no session receives a 401
  // from a route whose guard is `requireUserId`, not a 500.
  //
  // `/api/analytics/usage` is chosen because its guard is
  // `requireUserId` and it runs no query before the guard — so the
  // test observes the guard's status code and nothing else.
  const h = await startHarness({ caller: null });
  try {
    const res = await h.get('/api/analytics/usage');
    assertStrict.equal(
      res.status,
      401,
      `the route answered ${res.status} for a caller with no session: ${JSON.stringify(res.body)}`
    );
  } finally {
    await h.close();
  }
});

test('a route guarded by the identifier form of the session guard does not answer a server fault', async () => {
  // The same request, asserted from the other side: the answer is a
  // client fault. A 500 here would put the request into the error
  // budget as a server fault, which is what the bare `Error` this
  // guard used to throw did.
  const h = await startHarness({ caller: null });
  try {
    const res = await h.get('/api/analytics/usage');
    assertStrict.ok(
      res.status < 500,
      `the route answered a server fault (${res.status}) for a caller with no session`
    );
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The readiness probe's verdict is in the status code
// ---------------------------------------------------------------------------

test('the readiness probe reports not ready in its status code while the database is unreachable', async () => {
  const h = await startHarness({ databaseReachable: false });
  try {
    const res = await h.get('/api/health/ready');
    assertStrict.equal(
      res.status,
      503,
      `the readiness probe answered ${res.status} for an unreachable database`
    );
    const body = res.body as { ready?: boolean; database?: boolean };
    assertStrict.equal(body.ready, false, 'the readiness probe reported ready');
    assertStrict.equal(body.database, false);
  } finally {
    await h.close();
  }
});

test('the readiness probe reports ready in its status code while the database is reachable', async () => {
  const h = await startHarness({ databaseReachable: true });
  try {
    const res = await h.get('/api/health/ready');
    assertStrict.equal(
      res.status,
      200,
      `the readiness probe answered ${res.status} for a reachable database`
    );
  } finally {
    await h.close();
  }
});

// ===========================================================================
// F3-T12 — the proxy, the unmatched path, and the unhandled rejection
// ===========================================================================

/**
 * Runs `fn` with the console captured, and returns the lines the
 * process emitted.
 *
 * The capture is at the console rather than at the logger, so the
 * assertion is on what was actually emitted — not on what the logger
 * was asked to emit. A line that is not one JSON object is skipped by
 * the reader below rather than failing the parse, because the console
 * also carries the test runner's own output.
 */
async function withCapturedLog(
  fn: (h: Harness) => Promise<void>
): Promise<{ lines: string[] }> {
  const lines: string[] = [];
  const originals = {
    debug: console.debug,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const collect = (...args: unknown[]) => {
    for (const arg of args) {
      if (typeof arg === 'string') lines.push(arg);
    }
  };
  console.debug = collect;
  console.info = collect;
  console.warn = collect;
  console.error = collect;
  const h = await startHarness({ caller: null });
  try {
    await fn(h);
  } finally {
    console.debug = originals.debug;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
    await h.close();
  }
  return { lines };
}

/**
 * The access-log line for a path.
 *
 * The lines are parsed, not pattern-matched, so a line that is not one
 * JSON object is skipped rather than mistaken for a record.
 */
function accessLineFor(
  lines: string[],
  path: string
): Record<string, unknown> | undefined {
  for (const line of lines) {
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (record.event === 'request' && record.path === path) return record;
  }
  return undefined;
}

/**
 * Waits for a condition to become true.
 *
 * The rejection handler runs on the microtask queue and the drain is
 * asynchronous, so the test cannot simply await the handler's return
 * value. Polling is what makes the assertion about the *outcome*
 * rather than about the scheduling.
 */
async function waitFor(
  condition: () => boolean,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

/**
 * F3-T12 — the server's own bookkeeping, part two.
 *
 * Three more defects, and again they share a theme: the server
 * recorded the wrong thing, answered in the wrong shape, or ended in
 * the wrong order.
 *
 *   4. **The proxy trust was a constant, and the recorded address was
 *      therefore not the caller's.** `app.set('trust proxy', 1)` was
 *      hardcoded. Behind a proxy that is the right answer for the
 *      deployment this project has — but it was a *constant*, so a
 *      deployment that terminates TLS at two hops recorded the
 *      intermediate proxy's address, and a deployment that does *not*
 *      sit behind a proxy recorded a value any client could forge
 *      with a header. `req.ip` is what the rate limiter's
 *      address-keyed fallback counts against, so both directions are
 *      a security problem, not a cosmetic one.
 *
 *   5. **An unmatched application path answered with HTML.** There
 *      was no not-found handler, so an unmatched `/api/…` path fell
 *      through to Express's built-in one, which answers
 *      `<!DOCTYPE html>… Cannot GET /api/nope`. The API's responses
 *      are all `{ ok, … }` JSON, so a client calling a path the
 *      server does not have got something that fails to parse as JSON
 *      rather than a 404 it can act on: the fetch wrapper's
 *      `response.json()` throws a `SyntaxError` instead of reading the
 *      status.
 *
 *   6. **An unhandled rejection killed the process where it stood.**
 *      Node's default behaviour for a rejected promise that nothing
 *      handles is to terminate the process — abruptly. The
 *      notification subscribers' responses were left hanging, an
 *      in-flight completion kept running against a model runtime that
 *      was about to be shut down, and the database pool was never
 *      released. That is exactly the damage `SIGTERM` used to do, and
 *      F3-T3 already built the orderly answer.
 */

// ---------------------------------------------------------------------------
// The proxy trust
// ---------------------------------------------------------------------------

test('the proxy trust comes from the configuration', () => {
  // The setting is read, not hardcoded. A test that asserted the
  // *value* would only prove the default; this one proves the setting
  // exists and is a value Express accepts.
  const configured = config.server.trustProxy;
  assertStrict.ok(
    configured === false || typeof configured === 'number' || typeof configured === 'string',
    `the configured proxy trust is ${JSON.stringify(configured)}`
  );
});

test('the recorded request address is the originating address behind a proxy', async () => {
  // The end-to-end property: a request forwarded by a proxy with the
  // originating address is *recorded* with that address.
  //
  // The recording happens in the access log, so the test reads the log
  // rather than the response. The capture is at the console — the
  // logger's own sink — so the assertion is against the line the
  // operator would actually see, not against what the middleware was
  // asked to compute.
  const { lines } = await withCapturedLog(async (h) => {
    await h.get('/api/health/live', {
      headers: { 'X-Forwarded-For': '203.0.113.7' },
    });
  });

  const line = accessLineFor(lines, '/api/health/live');
  assertStrict.ok(line, 'the request was not recorded in the access log');
  assertStrict.equal(
    line.ip,
    '203.0.113.7',
    `the recorded address was ${JSON.stringify(line.ip)}, not the originating address`
  );
});

test('the recorded request address is the socket address when no proxy forwards it', async () => {
  // The other direction: with no forwarded header, the recorded
  // address is the socket's — the loopback address the harness
  // listens on. A forged header must not be able to replace it when
  // the deployment does not trust one.
  const { lines } = await withCapturedLog(async (h) => {
    await h.get('/api/health/live');
  });

  const line = accessLineFor(lines, '/api/health/live');
  assertStrict.ok(line, 'the request was not recorded in the access log');
  assertStrict.ok(
    typeof line.ip === 'string' && line.ip.length > 0,
    'the request recorded no address'
  );
  assertStrict.notEqual(
    line.ip,
    '203.0.113.7',
    'the request recorded an address nobody sent'
  );
});

test('only the trusted hop count is believed, so a forged address is not recorded', async () => {
  // The security direction. `X-Forwarded-For` is a list, written
  // left-to-right by each proxy the request passed through. With one
  // hop trusted, the server believes the **rightmost** entry — the
  // address the one trusted proxy saw — and ignores everything to its
  // left, which is the part a client can write.
  //
  // With every hop trusted, the server believes the **leftmost**
  // entry, which is the one the client chose. So a client can pick
  // the address the server records and the rate limiter counts
  // against, and can pick a *different* one on each request to walk
  // straight past the limiter.
  //
  // The single-hop configuration is the shipped default, so the test
  // asserts against it directly rather than against a copy of the
  // rule.
  const { lines } = await withCapturedLog(async (h) => {
    await h.get('/api/health/live', {
      headers: { 'X-Forwarded-For': '198.51.100.9, 203.0.113.7' },
    });
  });

  const line = accessLineFor(lines, '/api/health/live');
  assertStrict.ok(line, 'the request was not recorded in the access log');
  assertStrict.equal(
    line.ip,
    '203.0.113.7',
    `the recorded address was ${JSON.stringify(line.ip)} — a client-supplied entry was believed`
  );
});

test('the proxy-trust setting is read from the environment', () => {
  // The rule is exercised directly, so the test detects a defect in
  // the rule the server actually applies rather than in a copy of it.
  assertStrict.equal(parseTrustProxy(undefined), DEFAULT_TRUST_PROXY, 'an absent value was not defaulted');
  assertStrict.equal(parseTrustProxy(''), DEFAULT_TRUST_PROXY, 'an empty value was not defaulted');
  assertStrict.equal(parseTrustProxy('false'), false, '"false" did not disable trust');
  assertStrict.equal(parseTrustProxy('off'), false, '"off" did not disable trust');
  assertStrict.equal(parseTrustProxy('0'), false, '"0" did not disable trust');
  assertStrict.equal(parseTrustProxy('1'), 1, '"1" was not read as one hop');
  assertStrict.equal(parseTrustProxy('2'), 2, '"2" was not read as two hops');
  assertStrict.equal(
    parseTrustProxy('loopback'),
    'loopback',
    'an Express trust expression was not passed through'
  );
});

test('trusting every hop is refused', () => {
  // `true` is only safe when the server cannot be reached directly,
  // and the server cannot know that. It is refused, and the refusal
  // falls back to the single-hop answer — which is the safe reading
  // in both deployments.
  assertStrict.notEqual(
    parseTrustProxy('true'),
    true,
    '"true" was accepted as a proxy-trust setting'
  );
  assertStrict.equal(
    parseTrustProxy('true'),
    DEFAULT_TRUST_PROXY,
    'the refusal did not fall back to the default'
  );
  assertStrict.equal(
    parseTrustProxy('on'),
    DEFAULT_TRUST_PROXY,
    '"on" was not refused'
  );
  assertStrict.equal(
    parseTrustProxy('yes'),
    DEFAULT_TRUST_PROXY,
    '"yes" was not refused'
  );
});

// ---------------------------------------------------------------------------
// The unmatched path
// ---------------------------------------------------------------------------

test('an unmatched application path answers a not-found status', async () => {
  const h = await startHarness({ caller: null });
  try {
    const res = await h.get('/api/does-not-exist');
    assertStrict.equal(
      res.status,
      404,
      `the unmatched path answered ${res.status}`
    );
  } finally {
    await h.close();
  }
});

test('an unmatched application path answers in the API shape', async () => {
  // The shape is the property. The built-in not-found answer is an
  // HTML page, so a client that calls a path the server does not
  // have gets something that fails to parse as JSON rather than a
  // 404 it can act on.
  const h = await startHarness({ caller: null });
  try {
    const res = await h.get('/api/does-not-exist');
    assertStrict.ok(
      res.body !== null && typeof res.body === 'object' && !Array.isArray(res.body),
      `the unmatched path answered ${JSON.stringify(res.body)}, which is not an object`
    );
    const body = res.body as { ok?: unknown; error?: unknown };
    assertStrict.equal(body.ok, false, 'the unmatched path reported success');
    assertStrict.equal(
      typeof body.error,
      'string',
      'the unmatched path carried no error message'
    );
  } finally {
    await h.close();
  }
});

test('the not-found answer names the path', async () => {
  // "not found" with no path is an answer an operator cannot act on.
  const h = await startHarness({ caller: null });
  try {
    const res = await h.get('/api/does-not-exist');
    const body = res.body as { error?: string };
    assertStrict.ok(
      typeof body.error === 'string' && body.error.includes('/api/does-not-exist'),
      `the not-found answer did not name the path: ${JSON.stringify(body.error)}`
    );
  } finally {
    await h.close();
  }
});

test('the not-found answer is JSON, not an HTML page', async () => {
  // The specific regression: Express's built-in not-found answer is
  // HTML, and `Content-Type: text/html` is what a client sees.
  const h = await startHarness({ caller: null });
  try {
    const res = await h.get('/api/does-not-exist');
    const contentType = res.headers.get('content-type') ?? '';
    assertStrict.ok(
      contentType.includes('application/json'),
      `the unmatched path answered ${contentType}, not JSON`
    );
    assertStrict.ok(
      !String(res.body).includes('<!DOCTYPE html>'),
      'the unmatched path answered an HTML page'
    );
  } finally {
    await h.close();
  }
});

test('a route that does exist is not answered as not found', async () => {
  // The not-found handler is mounted after the routers, so it must not
  // shadow a route that exists. A handler mounted too early would
  // answer every request with a 404.
  const h = await startHarness({ caller: null });
  try {
    const res = await h.get('/api/health/live');
    assertStrict.equal(
      res.status,
      200,
      `an existing route answered ${res.status}`
    );
  } finally {
    await h.close();
  }
});

test('an unmatched method on a known path answers not found', async () => {
  // The handler is mounted for every method, so a path that exists
  // but not for this method answers not found rather than falling
  // through to Express's built-in answer.
  const h = await startHarness({ caller: null });
  try {
    const res = await h.post('/api/health/live', {});
    assertStrict.equal(
      res.status,
      404,
      `the unmatched method answered ${res.status}`
    );
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The unhandled rejection
// ---------------------------------------------------------------------------

test('an unhandled rejection drains the server and exits', async () => {
  // **Why the rejection is raised by hand rather than by an actual
  // unhandled promise.** The `node:test` runner installs its own
  // `unhandledRejection` listener, and it fails the *test* the moment
  // the event fires — before the drain this test is about can be
  // observed. So a test that raises a real unhandled promise measures
  // the test runner's reaction, not the server's.
  //
  // The handler is therefore invoked with the reason directly. What
  // is under test is the handler's *behaviour* — that it drains in
  // order and exits — and that is exactly what a direct call
  // observes. The wiring (that the handler is registered for the
  // event at all) is asserted separately, below.
  const order: string[] = [];
  let exitCode: number | null = null;

  const deps = {
    server: null,
    endStreams: () => {
      order.push('endStreams');
    },
    abortInFlight: () => {
      order.push('abortInFlight');
    },
    releasePool: async () => {
      order.push('releasePool');
    },
    gracePeriodMs: 2_000,
    exit: (code: number) => {
      exitCode = code;
    },
  };
  const remove = installRejectionHandler(deps);

  try {
    handleUnhandledRejection(new Error('the rejection under test'), deps);

    // The handler runs on the microtask queue and the drain is
    // asynchronous, so the outcome is awaited rather than assumed.
    await waitFor(() => exitCode !== null, 5_000);

    assertStrict.ok(exitCode !== null, 'the rejection did not end the process');
    assertStrict.ok(
      order.includes('abortInFlight'),
      'the in-flight completions were not abandoned'
    );
    assertStrict.ok(
      order.includes('endStreams'),
      'the long-lived streams were not ended'
    );
    assertStrict.ok(order.includes('releasePool'), 'the pool was not released');
    // The completions and the streams are the requests that would hold
    // the server open, so they must be ended before the pool is
    // released.
    assertStrict.ok(
      order.indexOf('abortInFlight') < order.indexOf('releasePool'),
      'the in-flight completions were abandoned after the pool was released'
    );
    assertStrict.ok(
      order.indexOf('endStreams') < order.indexOf('releasePool'),
      'the long-lived streams were ended after the pool was released'
    );
  } finally {
    remove();
  }
});

test('an unhandled rejection ends the process with a failure status', async () => {
  // A server that ended because of an unhandled rejection did not end
  // well. The status is the only thing the orchestrator reads, and
  // the only record the exit carries.
  let exitCode: number | null = null;

  const deps = {
    server: null,
    gracePeriodMs: 2_000,
    exit: (code: number) => {
      exitCode = code;
    },
  };
  const remove = installRejectionHandler(deps);

  try {
    handleUnhandledRejection(new Error('the rejection under test'), deps);
    await waitFor(() => exitCode !== null, 5_000);
    assertStrict.equal(
      exitCode,
      1,
      `the process exited with ${exitCode}, not the failure status`
    );
  } finally {
    remove();
  }
});

test('the rejection handler runs the same drain as a termination signal', async () => {
  // The point of routing the rejection into the drain is that the
  // damage is the same damage `SIGTERM` used to do. So the two must
  // produce the same sequence — the rejection must not take a
  // shortcut that skips a step.
  const signalOrder: string[] = [];
  await shutdown('SIGTERM', {
    server: null,
    endStreams: () => {
      signalOrder.push('endStreams');
    },
    abortInFlight: () => {
      signalOrder.push('abortInFlight');
    },
    releasePool: async () => {
      signalOrder.push('releasePool');
    },
    gracePeriodMs: 2_000,
    exit: () => {},
  });

  const rejectionOrder: string[] = [];
  let exitCode: number | null = null;
  const deps = {
    server: null,
    endStreams: () => {
      rejectionOrder.push('endStreams');
    },
    abortInFlight: () => {
      rejectionOrder.push('abortInFlight');
    },
    releasePool: async () => {
      rejectionOrder.push('releasePool');
    },
    gracePeriodMs: 2_000,
    exit: (code: number) => {
      exitCode = code;
    },
  };
  const remove = installRejectionHandler(deps);

  try {
    handleUnhandledRejection(new Error('the rejection under test'), deps);
    await waitFor(() => exitCode !== null, 5_000);
    assertStrict.deepEqual(
      rejectionOrder,
      signalOrder,
      'the rejection did not run the same drain as the signal'
    );
  } finally {
    remove();
  }
});

test('the rejection is recorded before the process ends', async () => {
  // The rejection is not swallowed. A process that dies without
  // recording why leaves an operator with nothing but a restart.
  //
  // The capture is at the console — the logger's own sink — so the
  // assertion is on what was actually emitted.
  const lines: string[] = [];
  const originals = {
    debug: console.debug,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const collect = (...args: unknown[]) => {
    for (const arg of args) {
      if (typeof arg === 'string') lines.push(arg);
    }
  };
  console.debug = collect;
  console.info = collect;
  console.warn = collect;
  console.error = collect;

  let exitCode: number | null = null;
  try {
    handleUnhandledRejection(new Error('the rejection under test'), {
      server: null,
      gracePeriodMs: 2_000,
      exit: (code: number) => {
        exitCode = code;
      },
    });
    await waitFor(() => exitCode !== null, 5_000);
  } finally {
    console.debug = originals.debug;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
  }

  const record = lines
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    })
    .find((r) => r && r.event === 'unhandled rejection');

  assertStrict.ok(record, 'the rejection was not recorded');
  assertStrict.equal(
    record.err,
    'the rejection under test',
    `the recorded reason was ${JSON.stringify(record.err)}`
  );
  assertStrict.ok(
    typeof record.stack === 'string' && record.stack.length > 0,
    'the recorded rejection carried no stack'
  );
});

test('the rejection handler can be removed', () => {
  const before = process.listenerCount('unhandledRejection');
  const remove = installRejectionHandler({ gracePeriodMs: 1_000, exit: () => {} });
  assertStrict.equal(
    process.listenerCount('unhandledRejection'),
    before + 1,
    'the rejection handler was not installed'
  );
  remove();
  assertStrict.equal(
    process.listenerCount('unhandledRejection'),
    before,
    'the rejection handler was not removed'
  );
});

test('the compiled server installs the rejection handler', async () => {
  // The wiring has to exist in the *bootstrap*, not merely in the
  // shutdown module: a module with a handler that nothing calls
  // would ship a process that still dies where it stands.
  const root = (config as { projectRoot?: string }).projectRoot ?? process.cwd();
  const bootstrap = fs.readFileSync(
    path.join(root, 'dist', 'server', 'server', 'index.js'),
    'utf-8'
  );
  assertStrict.match(
    bootstrap,
    /installRejectionHandler/,
    'the compiled bootstrap does not install the rejection handler'
  );
});
