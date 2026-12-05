import test from 'node:test';
import assertStrict from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AIProvider, EmbeddingProvider } from '../server/ai/ollama';
import { AiError, AiTimeoutError, withDeadline } from '../server/ai/errors';
import { config } from '../server/config';

/**
 * F3-T2 — a stalled dependency cannot hold a request forever.
 *
 * The model client had no deadline. `OLLAMA_TIMEOUT_MS` was configured
 * and read by nothing, so a runtime that accepted a request and never
 * answered held the caller's request open indefinitely — the page spun
 * until the browser gave up, and the failure arrived as an anonymous
 * `AbortError` indistinguishable from a connection refusal.
 *
 * The tests here cover:
 *
 *   1. A stalled runtime is abandoned at the configured time.
 *   2. The configured timeout is the one applied.
 *   3. A caller's own cancellation abandons the upstream call.
 *   4. An exceeded call is identified as a timeout, not an unknown
 *      fault.
 *   5. The streaming path is bounded too — including a runtime that
 *      accepts the request and then stops sending deltas.
 *   6. The embedding path is bounded, and its model resolution is
 *      cached.
 *
 * The suite must not depend on a live model runtime, so the "stalled"
 * runtime is a local HTTP server that accepts the request and never
 * answers. The server is bound to 127.0.0.1 on an ephemeral port, and
 * the sockets it holds are destroyed when the test ends, so a stalled
 * request cannot leak a handle.
 */

// ---------------------------------------------------------------------------
// A model runtime that never answers
// ---------------------------------------------------------------------------

interface StalledRuntime {
  baseUrl: string;
  /** The requests the runtime received. */
  requests: Array<{ url: string; method: string }>;
  /** The sockets the runtime is holding open. */
  close: () => Promise<void>;
}

/**
 * How long the stalled runtime holds a request open before it gives up
 * on it.
 *
 * The runtime must eventually let go, or a regression that removes the
 * deadline leaves the test runner waiting on a socket that never
 * closes — the test would hang rather than fail. The runtime's own
 * limit is well above every deadline under test (250 ms, 1.2 s) and
 * well below the runner's, so a regression surfaces as "the call was
 * abandoned after N ms" rather than as a hang.
 */
const RUNTIME_GIVE_UP_MS = 4_000;

/**
 * Starts an HTTP server that accepts every request and never answers.
 *
 * The request bodies are consumed (so the socket does not stall on a
 * half-sent body) and then the response is simply never written. After
 * `RUNTIME_GIVE_UP_MS` the runtime destroys the socket, which ends the
 * client's request.
 */
async function startStalledRuntime(): Promise<StalledRuntime> {
  const requests: Array<{ url: string; method: string }> = [];
  const sockets = new Set<import('node:net').Socket>();

  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? '', method: req.method ?? '' });
    // Drain the body; never write a response.
    req.on('data', () => {});
    req.on('end', () => {
      /* deliberately no res.end() — this is the stall */
    });
    // Eventually give up, so a client waiting on this request is
    // released rather than held forever.
    const giveUp = setTimeout(() => {
      res.destroy();
    }, RUNTIME_GIVE_UP_MS);
    if (typeof (giveUp as { unref?: () => void }).unref === 'function') {
      (giveUp as { unref: () => void }).unref();
    }
    res.on('close', () => clearTimeout(giveUp));
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        // `closeAllConnections` tears down the sockets the pending
        // requests are holding. Without it `server.close()` waits for
        // them, and a stalled request would keep the process alive
        // after the test had already finished.
        server.closeAllConnections?.();
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/**
 * Starts an HTTP server that answers `/api/show` with a body carrying
 * the given capabilities, and counts how many times it was asked.
 */
async function startShowRuntime(
  capabilities: string[]
): Promise<{ baseUrl: string; showCalls: () => number; close: () => Promise<void> }> {
  let calls = 0;
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      if (req.url?.includes('/api/show')) {
        calls++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ capabilities }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    showCalls: () => calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

// ---------------------------------------------------------------------------
// The deadline helper
// ---------------------------------------------------------------------------

test('the deadline aborts the signal when the time passes', async () => {
  const deadline = withDeadline(undefined, 30);
  try {
    assertStrict.equal(deadline.signal.aborted, false);
    assertStrict.equal(deadline.timedOut(), false);
    await new Promise((r) => setTimeout(r, 60));
    assertStrict.equal(deadline.signal.aborted, true, 'the deadline did not abort');
    assertStrict.equal(deadline.timedOut(), true, 'the deadline was not recorded');
  } finally {
    deadline.dispose();
  }
});

test('the deadline does not report a timeout when the caller cancelled', async () => {
  const controller = new AbortController();
  const deadline = withDeadline(controller.signal, 5_000);
  try {
    controller.abort();
    await new Promise((r) => setTimeout(r, 20));
    assertStrict.equal(deadline.signal.aborted, true, "the caller's cancel did not propagate");
    assertStrict.equal(
      deadline.timedOut(),
      false,
      "the caller's cancellation was reported as a timeout"
    );
  } finally {
    deadline.dispose();
  }
});

test('the deadline is already aborted when the caller arrives aborted', () => {
  const controller = new AbortController();
  controller.abort();
  const deadline = withDeadline(controller.signal, 5_000);
  try {
    assertStrict.equal(deadline.signal.aborted, true);
    assertStrict.equal(deadline.timedOut(), false);
  } finally {
    deadline.dispose();
  }
});

// ---------------------------------------------------------------------------
// The model client
// ---------------------------------------------------------------------------

/**
 * The ceiling a stalled call must not exceed.
 *
 * Without a deadline the call hangs until the test runner's own
 * five-minute limit, which turns a mutation check into a five-minute
 * wait. The bound here is generous compared with the deadlines under
 * test (250 ms, 1.2 s) and tight compared with the runner's limit, so
 * a regression fails in seconds and says which call overran.
 */
const STALL_CEILING_MS = 8_000;

/**
 * Races a call against a ceiling and reports how it settled.
 *
 * The point is that the *test* must not depend on the implementation
 * returning. A regression that removes the deadline leaves the fetch
 * pending forever; if the test simply awaited it, the assertion would
 * never run and the process would hang rather than fail. Racing against
 * an independent timer makes the failure legible: the call is reported
 * as unsettled, with the elapsed time.
 */
async function settleWithin<T>(
  call: Promise<T>,
  ceilingMs: number
): Promise<
  | { kind: 'settled'; value: T; elapsedMs: number }
  | { kind: 'rejected'; error: unknown; elapsedMs: number }
  | { kind: 'unsettled'; elapsedMs: number }
> {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const ceiling = new Promise<'unsettled'>((resolve) => {
    timer = setTimeout(() => resolve('unsettled'), ceilingMs);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
  });
  try {
    const outcome = await Promise.race([
      call.then(
        (value) => ({ kind: 'settled' as const, value }),
        (error: unknown) => ({ kind: 'rejected' as const, error })
      ),
      ceiling.then(() => ({ kind: 'unsettled' as const })),
    ]);
    if (outcome.kind === 'unsettled') {
      return { kind: 'unsettled', elapsedMs: Date.now() - started };
    }
    return { ...outcome, elapsedMs: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

test('a stalled model call is abandoned after the configured time', { timeout: STALL_CEILING_MS },
  async () => {
  const runtime = await startStalledRuntime();
  const timeoutMs = 250;
  const provider = new AIProvider(runtime.baseUrl, timeoutMs);
  try {
    const outcome = await settleWithin(
      provider.generate([{ role: 'user', content: 'hello' }]),
      STALL_CEILING_MS
    );
    assertStrict.equal(
      outcome.kind,
      'rejected',
      `the stalled call did not fail within ${STALL_CEILING_MS}ms`
    );
    assertStrict.ok(
      outcome.error instanceof AiTimeoutError,
      `the stalled call raised ${outcome.error?.constructor?.name} rather than an AiTimeoutError`
    );
    // The lower bound has a generous tolerance. Node's timers can fire
    // somewhat early — measured at 52 ms early on a loaded machine —
    // and the deadline's timer starts before the request is even sent,
    // so the elapsed time is systematically a little under the
    // nominal deadline. The lower bound is not the meaningful
    // assertion; the upper bound is.
    assertStrict.ok(
      outcome.elapsedMs >= timeoutMs / 2,
      `the call was abandoned after ${outcome.elapsedMs}ms, well before the ${timeoutMs}ms deadline`
    );
    // The upper bound is the assertion that carries the weight: a
    // call that ended *late* is the defect this test exists to catch.
    // The lower bound is deliberately loose — a timer may fire a
    // little early, and under the full suite's concurrent load the
    // whole machine is busy.
    assertStrict.ok(
      outcome.elapsedMs < timeoutMs + 3_000,
      `the call was abandoned after ${outcome.elapsedMs}ms, well past the ${timeoutMs}ms deadline`
    );
    assertStrict.equal(runtime.requests.length, 1, 'the runtime did not receive the request');
  } finally {
    await runtime.close();
  }
});

test('the configured timeout is the one applied', { timeout: STALL_CEILING_MS },
  async () => {
  const runtime = await startStalledRuntime();
  try {
    // A short deadline must abandon well before a long one would.
    const short = new AIProvider(runtime.baseUrl, 120);
    const shortOutcome = await settleWithin(
      short.generate([{ role: 'user', content: 'x' }]),
      STALL_CEILING_MS
    );
    assertStrict.equal(
      shortOutcome.kind,
      'rejected',
      'the short-deadline call did not fail'
    );

    const long = new AIProvider(runtime.baseUrl, 1_200);
    const longOutcome = await settleWithin(
      long.generate([{ role: 'user', content: 'x' }]),
      STALL_CEILING_MS
    );
    assertStrict.equal(
      longOutcome.kind,
      'rejected',
      'the long-deadline call did not fail'
    );

    assertStrict.ok(
      shortOutcome.elapsedMs < longOutcome.elapsedMs - 300,
      `the configured timeout did not change the abandonment time ` +
        `(short=${shortOutcome.elapsedMs}ms, long=${longOutcome.elapsedMs}ms)`
    );
  } finally {
    await runtime.close();
  }
});

test('the provider reports the configured timeout on the provider', () => {
  const provider = new AIProvider('http://127.0.0.1:1', 4_321);
  assertStrict.equal(provider.requestTimeoutMs, 4_321);
});

test('the default provider uses the configured model timeout', () => {
  // `OLLAMA_TIMEOUT_MS` was configured and read by nothing. The default
  // provider must now carry it.
  const provider = new AIProvider('http://127.0.0.1:1');
  assertStrict.equal(
    provider.requestTimeoutMs,
    config.ollama.requestTimeoutMs,
    'the default provider does not use the configured timeout'
  );
});

test("a caller's cancellation abandons the upstream call", async () => {
  const runtime = await startStalledRuntime();
  // A deadline far longer than the test: the call must end because the
  // caller cancelled, not because the deadline passed.
  const provider = new AIProvider(runtime.baseUrl, 30_000);
  const controller = new AbortController();
  try {
    const call = provider.generate([{ role: 'user', content: 'hello' }], {
      signal: controller.signal,
    });
    await new Promise((r) => setTimeout(r, 50));
    controller.abort();
    const started = Date.now();
    await assertStrict.rejects(call, (err: unknown) => {
      assertStrict.ok(err instanceof AiError, 'the cancellation was not an AiError');
      assertStrict.notEqual(
        err.code,
        'timeout',
        "the caller's cancellation was reported as a timeout"
      );
      assertStrict.equal(err.code, 'aborted');
      return true;
    });
    assertStrict.ok(
      Date.now() - started < 5_000,
      'the cancellation did not abandon the upstream call promptly'
    );
  } finally {
    await runtime.close();
  }
});

test('an exceeded call is identified as a timeout rather than an unknown fault', async () => {
  const runtime = await startStalledRuntime();
  const provider = new AIProvider(runtime.baseUrl, 150);
  try {
    await assertStrict.rejects(
      () => provider.generate([{ role: 'user', content: 'hello' }]),
      (err: unknown) => {
        assertStrict.ok(err instanceof AiError);
        assertStrict.equal(err.code, 'timeout');
        assertStrict.equal(err.isTimeout, true);
        assertStrict.ok(err instanceof AiTimeoutError);
        assertStrict.equal((err as AiTimeoutError).timeoutMs, 150);
        return true;
      }
    );
  } finally {
    await runtime.close();
  }
});

test('a refused runtime is reported as unreachable, not as a timeout', async () => {
  // Port 1 is an address nothing listens on: the connection is refused
  // outright, which is a different operational fact from a stall.
  const provider = new AIProvider('http://127.0.0.1:1', 5_000);
  await assertStrict.rejects(
    () => provider.generate([{ role: 'user', content: 'hello' }]),
    (err: unknown) => {
      assertStrict.ok(err instanceof AiError);
      assertStrict.equal(err.code, 'unreachable');
      assertStrict.notEqual(err.code, 'timeout');
      return true;
    }
  );
});

test('the streaming call is bounded when the runtime never answers', { timeout: STALL_CEILING_MS },
  async () => {
  const runtime = await startStalledRuntime();
  const provider = new AIProvider(runtime.baseUrl, 200);
  try {
    const outcome = await settleWithin(
      (async () => {
        for await (const _chunk of provider.generateStream([
          { role: 'user', content: 'hello' },
        ])) {
          void _chunk;
        }
      })(),
      STALL_CEILING_MS
    );
    assertStrict.equal(
      outcome.kind,
      'rejected',
      `the stalled stream did not fail within ${STALL_CEILING_MS}ms`
    );
    assertStrict.ok(
      outcome.error instanceof AiTimeoutError,
      `the stalled stream raised ${outcome.error?.constructor?.name} rather than an AiTimeoutError`
    );
    assertStrict.ok(
      outcome.elapsedMs >= 170,
      `the stream was abandoned after ${outcome.elapsedMs}ms, before the 200ms deadline`
    );
  } finally {
    await runtime.close();
  }
});

test('the streaming call is bounded when the runtime stops sending deltas', { timeout: STALL_CEILING_MS },
  async () => {
  // A runtime that answers with headers and then goes quiet — the
  // failure mode a deadline around the initial fetch alone would miss.
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write('{"message":{"content":"partial"},"done":false}\n');
      // Never end the response — until the runtime gives up.
      const giveUp = setTimeout(() => res.destroy(), RUNTIME_GIVE_UP_MS);
      if (typeof (giveUp as { unref?: () => void }).unref === 'function') {
        (giveUp as { unref: () => void }).unref();
      }
      res.on('close', () => clearTimeout(giveUp));
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  const { port } = server.address() as AddressInfo;

  const provider = new AIProvider(`http://127.0.0.1:${port}`, 250);
  try {
    const outcome = await settleWithin(
      (async () => {
        for await (const _chunk of provider.generateStream([
          { role: 'user', content: 'hello' },
        ])) {
          void _chunk;
        }
      })(),
      STALL_CEILING_MS
    );
    assertStrict.equal(
      outcome.kind,
      'rejected',
      `the stalled stream did not fail within ${STALL_CEILING_MS}ms`
    );
    assertStrict.ok(
      outcome.error instanceof AiTimeoutError,
      `the stalled stream raised ${outcome.error?.constructor?.name} rather than an AiTimeoutError`
    );
    assertStrict.ok(
      outcome.elapsedMs >= 200,
      `the stream was abandoned after ${outcome.elapsedMs}ms, before the 250ms deadline`
    );
  } finally {
    server.closeAllConnections?.();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a caller's cancellation ends the streaming call", async () => {
  const runtime = await startStalledRuntime();
  const provider = new AIProvider(runtime.baseUrl, 30_000);
  const controller = new AbortController();
  try {
    const consumed = (async () => {
      for await (const _chunk of provider.generateStream(
        [{ role: 'user', content: 'hello' }],
        { signal: controller.signal }
      )) {
        void _chunk;
      }
    })();
    await new Promise((r) => setTimeout(r, 50));
    controller.abort();
    await assertStrict.rejects(consumed, (err: unknown) => {
      assertStrict.ok(err instanceof AiError);
      assertStrict.notEqual(err.code, 'timeout');
      return true;
    });
  } finally {
    await runtime.close();
  }
});

// ---------------------------------------------------------------------------
// The embedding client
// ---------------------------------------------------------------------------

test('the embedding call is bounded when the runtime never answers', { timeout: STALL_CEILING_MS },
  async () => {
  // The runtime answers the model-resolution probe (so the provider gets
  // as far as the embedding call) and then stalls on the embedding
  // itself.
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      if (req.url?.includes('/api/show')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ capabilities: ['embedding'] }));
        return;
      }
      // The embedding request stalls — until the runtime gives up.
      const giveUp = setTimeout(() => res.destroy(), RUNTIME_GIVE_UP_MS);
      if (typeof (giveUp as { unref?: () => void }).unref === 'function') {
        (giveUp as { unref: () => void }).unref();
      }
      res.on('close', () => clearTimeout(giveUp));
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  const { port } = server.address() as AddressInfo;

  const provider = new EmbeddingProvider(`http://127.0.0.1:${port}`, 250);
  try {
    const outcome = await settleWithin(
      provider.embedText('some text'),
      STALL_CEILING_MS
    );
    assertStrict.equal(
      outcome.kind,
      'rejected',
      `the stalled embedding did not fail within ${STALL_CEILING_MS}ms`
    );
    assertStrict.ok(
      outcome.error instanceof AiTimeoutError,
      `the stalled embedding raised ${outcome.error?.constructor?.name} rather than an AiTimeoutError`
    );
    assertStrict.ok(
      outcome.elapsedMs >= 200,
      'the embedding call was abandoned before the deadline'
    );
  } finally {
    server.closeAllConnections?.();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('the embedding model resolution is cached across a batch', async () => {
  const runtime = await startShowRuntime(['embedding']);
  const provider = new EmbeddingProvider(runtime.baseUrl, 2_000);
  try {
    // The first call resolves the model. The second must not pay the
    // round trip again.
    await provider.resolveModel();
    assertStrict.equal(runtime.showCalls(), 1, 'the model was not resolved');
    await provider.resolveModel();
    await provider.resolveModel();
    assertStrict.equal(
      runtime.showCalls(),
      1,
      `the model resolution was repeated ${runtime.showCalls()} times instead of being cached`
    );
  } finally {
    await runtime.close();
  }
});

test('the embedding model cache can be invalidated explicitly', async () => {
  const runtime = await startShowRuntime(['embedding']);
  const provider = new EmbeddingProvider(runtime.baseUrl, 2_000);
  try {
    await provider.resolveModel();
    assertStrict.equal(runtime.showCalls(), 1);
    provider.invalidateModelCache();
    await provider.resolveModel();
    assertStrict.equal(
      runtime.showCalls(),
      2,
      'the invalidated cache was not re-resolved'
    );
  } finally {
    await runtime.close();
  }
});
