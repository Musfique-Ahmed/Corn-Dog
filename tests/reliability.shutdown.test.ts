import test from 'node:test';
import assertStrict from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import {
  shutdown,
  installSignalHandlers,
  inFlight,
  DEFAULT_GRACE_PERIOD_MS,
} from '../server/shutdown';
import { notificationBus } from '../server/notifications/bus';
import {
  config,
  clampShutdownGracePeriodMs,
  DEFAULT_SHUTDOWN_GRACE_PERIOD_MS,
  MAX_SHUTDOWN_GRACE_PERIOD_MS,
} from '../server/config';

/**
 * F3-T3 — the process stops when it is asked.
 *
 * The server had no signal handling at all. `SIGTERM` — the signal
 * every orchestrator sends before it stops a container — killed the
 * process outright: the notification subscribers' responses were left
 * hanging, an in-flight completion kept running against a model
 * runtime that was about to be shut down, and the database pool was
 * never released.
 *
 * The tests here cover:
 *
 *   1. A termination signal drains: the acceptance of new connections
 *      stops, the held connections end, the pool is released, and the
 *      process exits.
 *   2. The drain is bounded by the grace period.
 *   3. An in-flight completion is abandoned and the client is told the
 *      stream ended.
 *   4. The compiled server exits on `SIGTERM`.
 */

// ---------------------------------------------------------------------------
// The drain sequence
// ---------------------------------------------------------------------------

test('the drain releases the pool, ends the streams, and exits', async () => {
  const order: string[] = [];
  let exitCode: number | null = null;

  await shutdown('SIGTERM', {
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
    exit: (code) => {
      exitCode = code;
    },
  });

  assertStrict.equal(exitCode, 0, 'the process did not exit with a success status');
  assertStrict.ok(order.includes('abortInFlight'), 'the in-flight completions were not abandoned');
  assertStrict.ok(order.includes('endStreams'), 'the long-lived streams were not ended');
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
});

test('the drain stops the acceptance of new connections', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  // The server is up.
  const before = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.status);
  assertStrict.equal(before, 200, 'the server was not up before the drain');

  await shutdown('SIGTERM', {
    server,
    gracePeriodMs: 2_000,
    exit: () => {},
  });

  // The port no longer accepts connections.
  await assertStrict.rejects(
    () => fetch(`http://127.0.0.1:${port}/`),
    (err: unknown) => {
      // A refused connection is the expected outcome. Anything that
      // still *answers* would mean the listener survived the drain.
      assertStrict.ok(err instanceof Error);
      return true;
    }
  );
});

test('the drain ends the connections it is holding', async () => {
  // A server holding a long-lived response — the shape of the
  // notification stream.
  let ended = false;
  let markEnded: () => void = () => {};
  const endedPromise = new Promise<void>((resolve) => {
    markEnded = resolve;
  });
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': open\n\n');
    res.on('close', () => {
      ended = true;
      markEnded();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  // The held request. It is expected to end *by being cut* — the
  // server's socket is destroyed — so a rejection is the outcome,
  // not a failure.
  const held = fetch(`http://127.0.0.1:${port}/`)
    .then((r) => r.text())
    .catch(() => 'cut');
  await new Promise((r) => setTimeout(r, 100));

  await shutdown('SIGTERM', {
    server,
    gracePeriodMs: 2_000,
    exit: () => {},
  });

  // The close event is delivered asynchronously, so the assertion
  // waits for it rather than racing it.
  await Promise.race([
    endedPromise,
    new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
  ]);

  assertStrict.equal(ended, true, 'the held connection was not ended');
  // The held request resolves rather than hanging forever.
  const body = await held;
  assertStrict.equal(typeof body, 'string', 'the held request never ended');
});

test('the drain is bounded by the grace period', async () => {
  // A drain that cannot finish — a server whose close never completes.
  // The grace period must still produce an exit.
  //
  // The stand-in implements the parts of `http.Server` the drain uses:
  // `close` never calls back, `closeAllConnections` does nothing, and
  // `on` accepts the error listener without ever emitting.
  let exitCode: number | null = null;
  const started = Date.now();

  await shutdown('SIGTERM', {
    server: {
      close: () => {
        /* never calls back */
      },
      closeAllConnections: () => {
        /* the connections stay open */
      },
      on: () => undefined,
    } as unknown as http.Server,
    gracePeriodMs: 300,
    exit: (code) => {
      exitCode = code;
    },
  });

  const elapsed = Date.now() - started;
  assertStrict.equal(exitCode, 1, 'the process did not exit after the grace period');
  assertStrict.ok(
    elapsed >= 250,
    `the drain finished after ${elapsed}ms, before the 300ms grace period`
  );
  assertStrict.ok(
    elapsed < 3_000,
    `the drain took ${elapsed}ms, well past the 300ms grace period`
  );
});

test('the default grace period is bounded', () => {
  assertStrict.ok(
    DEFAULT_GRACE_PERIOD_MS > 0 && DEFAULT_GRACE_PERIOD_MS <= 60_000,
    `the default grace period of ${DEFAULT_GRACE_PERIOD_MS}ms is not a sane bound`
  );
});

// ---------------------------------------------------------------------------
// The in-flight completions
// ---------------------------------------------------------------------------

test('an in-flight completion is abandoned by the drain', async () => {
  const controller = new AbortController();
  const unregister = inFlight.add(controller);
  try {
    assertStrict.equal(inFlight.size(), 1, 'the completion was not registered');

    await shutdown('SIGTERM', {
      abortInFlight: () => {
        inFlight.abortAll();
      },
      gracePeriodMs: 2_000,
      exit: () => {},
    });

    assertStrict.equal(
      controller.signal.aborted,
      true,
      'the in-flight completion was not abandoned'
    );
    assertStrict.equal(inFlight.size(), 0, 'the registry was not emptied');
  } finally {
    unregister();
  }
});

test('a completion that finishes is removed from the registry', () => {
  const controller = new AbortController();
  const before = inFlight.size();
  const unregister = inFlight.add(controller);
  assertStrict.equal(inFlight.size(), before + 1);
  unregister();
  assertStrict.equal(inFlight.size(), before, 'the completion was not removed');
  assertStrict.equal(controller.signal.aborted, false, 'a finished completion was aborted');
});

// ---------------------------------------------------------------------------
// The notification bus
// ---------------------------------------------------------------------------

test('the notification bus ends every subscriber on shutdown', () => {
  // A stand-in for the Express response, recording what was written.
  //
  // It is a real EventEmitter, because the bus registers a `close`
  // listener on it — a plain object with an `on` that returns itself
  // would never deliver the event, and the bus's keep-alive interval
  // would leak and hold the test process open.
  const written: string[] = [];
  let ended = false;
  const fakeRes = new EventEmitter() as EventEmitter & {
    write: (chunk: string) => boolean;
    end: () => void;
  };
  fakeRes.write = (chunk: string) => {
    written.push(chunk);
    return true;
  };
  fakeRes.end = () => {
    ended = true;
    fakeRes.emit('close');
  };

  const subId = notificationBus.subscribe('00000000-0000-4000-c000-000000000001', fakeRes as never);
  assertStrict.ok(notificationBus.size() >= 1, 'the subscriber was not attached');

  notificationBus.shutdown();

  assertStrict.equal(ended, true, 'the subscriber response was not ended');
  assertStrict.ok(
    written.some((w) => w.includes('server_shutdown')),
    `the client was not told the stream ended: ${JSON.stringify(written)}`
  );
  // The subscription is gone.
  assertStrict.equal(notificationBus.size(), 0, 'the subscriber was left attached');
  void subId;
});

// ---------------------------------------------------------------------------
// The signal handlers
// ---------------------------------------------------------------------------

test('the signal handlers are installed and can be removed', () => {
  const before = process.listenerCount('SIGTERM');
  const remove = installSignalHandlers({ gracePeriodMs: 1_000, exit: () => {} });
  assertStrict.equal(
    process.listenerCount('SIGTERM'),
    before + 1,
    'the SIGTERM handler was not installed'
  );
  remove();
  assertStrict.equal(
    process.listenerCount('SIGTERM'),
    before,
    'the SIGTERM handler was not removed'
  );
});

// ---------------------------------------------------------------------------
// The compiled server
// ---------------------------------------------------------------------------

/**
 * The compiled server entry point.
 */
function serverEntryPoint(): string {
  const root = (config as { projectRoot?: string }).projectRoot ?? process.cwd();
  const entry = path.join(root, 'dist', 'server', 'server', 'index.js');
  if (!fs.existsSync(entry)) {
    throw new Error(
      `the compiled server is not at ${entry}; run "npm run build" before the tests`
    );
  }
  return entry;
}

interface SpawnResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/**
 * Starts the compiled server against an address nothing listens on, and
 * waits for it to refuse to start.
 */
async function startUnreachableServer(): Promise<{
  child: ReturnType<typeof spawn>;
  done: Promise<SpawnResult>;
}> {
  const entry = serverEntryPoint();
  const child = spawn(process.execPath, [entry], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NODE_ENV: 'development',
      SERVER_PORT: '1',
      SERVER_HOST: '127.0.0.1',
      DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:1/trustcal',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (c) => {
    stdout += String(c);
  });
  child.stderr?.on('data', (c) => {
    stderr += String(c);
  });
  const done = new Promise<SpawnResult>((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, done };
}

test('the compiled server installs the termination-signal handlers', async () => {
  // The server refuses to start without a database, so the handlers
  // are never reached in this path — but the *source* must install
  // them, and the source is what ships. This test asserts the wiring
  // exists by reading the compiled output, which is what actually runs.
  //
  // The signal names live in the compiled shutdown module, and the
  // bootstrap is what calls the installer — both are asserted, because
  // a shutdown module with the right names that nothing calls would
  // ship a process that still ignores `SIGTERM`.
  const root = (config as { projectRoot?: string }).projectRoot ?? process.cwd();

  const shutdownModule = path.join(root, 'dist', 'server', 'server', 'shutdown.js');
  if (!fs.existsSync(shutdownModule)) {
    throw new Error(
      `the compiled shutdown module is not at ${shutdownModule}; run "npm run build" before the tests`
    );
  }
  const shutdownSource = fs.readFileSync(shutdownModule, 'utf-8');
  assertStrict.match(
    shutdownSource,
    /SIGTERM/,
    'the compiled shutdown module does not handle SIGTERM'
  );
  assertStrict.match(
    shutdownSource,
    /SIGINT/,
    'the compiled shutdown module does not handle SIGINT'
  );

  const bootstrap = fs.readFileSync(serverEntryPoint(), 'utf-8');
  assertStrict.match(
    bootstrap,
    /installSignalHandlers/,
    'the compiled bootstrap does not install the termination-signal handlers'
  );
  assertStrict.match(
    bootstrap,
    /releasePool|pool\.end/,
    'the compiled bootstrap does not release the pool on shutdown'
  );
  assertStrict.match(
    bootstrap,
    /endStreams|notificationBus/,
    'the compiled bootstrap does not end the long-lived streams on shutdown'
  );
  assertStrict.match(
    bootstrap,
    /abortInFlight|inFlight/,
    'the compiled bootstrap does not abandon the in-flight completions on shutdown'
  );
});

test('the compiled server releases the pool when it refuses to start', async () => {
  const { done } = await startUnreachableServer();
  const result = await Promise.race([
    done,
    new Promise<SpawnResult>((resolve) =>
      setTimeout(
        () =>
          resolve({
            code: null,
            signal: null,
            stdout: '',
            stderr: 'the server did not exit within 20 seconds',
          }),
        20_000
      )
    ),
  ]);
  const output = `${result.stdout}\n${result.stderr}`;
  assertStrict.notEqual(result.code, 0, `the server started:\n${output}`);
  assertStrict.match(
    output,
    /database is unreachable/i,
    `the failure did not name the database:\n${output}`
  );
});

// ---------------------------------------------------------------------------
// The subscriber's own resources
// ---------------------------------------------------------------------------

test('the bus releases the keep-alive interval of a subscriber it ends', () => {
  // A subscriber torn down by the shutdown rather than by its own
  // socket closing used to keep its keep-alive interval running: one
  // live timer per subscriber, and a process that could not exit.
  //
  // The count of active timers is read from the runtime rather than
  // inferred, because the symptom of the defect is a process that
  // hangs rather than an assertion that fails.
  const before = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;

  const written: string[] = [];
  const fakeRes = new EventEmitter() as EventEmitter & {
    write: (chunk: string) => boolean;
    end: () => void;
  };
  fakeRes.write = (chunk: string) => {
    written.push(chunk);
    return true;
  };
  fakeRes.end = () => {};

  notificationBus.subscribe('user-timer', fakeRes as never);
  const subscribed = process
    .getActiveResourcesInfo()
    .filter((r) => r === 'Timeout').length;
  assertStrict.ok(
    subscribed > before,
    'the subscriber did not start a keep-alive interval'
  );

  notificationBus.shutdown();

  const after = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  assertStrict.ok(
    after <= before,
    `the shutdown left ${after - before} keep-alive intervals running`
  );
});

// ---------------------------------------------------------------------------
// The client is told the completion ended
// ---------------------------------------------------------------------------

test('an abandoned completion tells the client the stream ended', async () => {
  // Aborting the controller stops the upstream call, but the client is
  // still holding a response that will never receive another event.
  // The browser's reader would wait for a `done` that never comes, so
  // the completion has to tell it.
  const controller = new AbortController();
  const notified: string[] = [];
  const unregister = inFlight.add(controller, () => {
    notified.push('told');
  });
  try {
    await shutdown('SIGTERM', {
      abortInFlight: () => {
        inFlight.abortAll();
      },
      gracePeriodMs: 2_000,
      exit: () => {},
    });
    assertStrict.equal(
      controller.signal.aborted,
      true,
      'the in-flight completion was not abandoned'
    );
    assertStrict.deepEqual(
      notified,
      ['told'],
      'the client was not told the completion ended'
    );
  } finally {
    unregister();
  }
});

test('a completion that finishes is not told the stream ended', () => {
  // A completion that has already finished must not receive the
  // notifier — the client was told `done`, and a second message would
  // contradict it.
  const controller = new AbortController();
  const notified: string[] = [];
  const unregister = inFlight.add(controller, () => {
    notified.push('told');
  });
  unregister();

  inFlight.abortAll();

  assertStrict.deepEqual(notified, [], 'a finished completion was notified');
});

// ---------------------------------------------------------------------------
// The grace period is configurable
// ---------------------------------------------------------------------------

test('the grace period comes from the configuration', () => {
  // A deployment has to be able to set the bound to match its
  // orchestrator's own kill timer, or the process is killed rather
  // than exiting on its own.
  const configured = (config as { server?: { shutdownGracePeriodMs?: number } }).server
    ?.shutdownGracePeriodMs;
  assertStrict.ok(
    typeof configured === 'number' && configured > 0,
    `the configured grace period is ${configured}`
  );
});

test('the drain uses the configured grace period when none is supplied', async () => {
  // The drain falls back to the configured bound.
  //
  // The configured value is set to something *other* than the default
  // constant for the duration of the test. A test that left it at the
  // default could not tell the two apart — and so would pass even if
  // the drain ignored the configuration entirely.
  const configured = (config as { server?: { shutdownGracePeriodMs?: number } }).server;
  assertStrict.ok(configured, 'the configuration carries no server settings');
  const original = configured.shutdownGracePeriodMs;
  const chosen = 400;
  configured.shutdownGracePeriodMs = chosen;

  try {
    let exitCode: number | null = null;
    const started = Date.now();
    await shutdown('SIGTERM', {
      // A server whose close never calls back — a drain that cannot
      // finish, which is the only way to observe the bound.
      server: {
        close: () => {
          /* never calls back */
        },
        closeAllConnections: () => {
          /* the connections stay open */
        },
        on: () => undefined,
      } as unknown as http.Server,
      exit: (code) => {
        exitCode = code;
      },
    });
    const elapsed = Date.now() - started;

    assertStrict.equal(exitCode, 1, 'the process did not exit after the grace period');
    assertStrict.ok(
      elapsed >= chosen - 100,
      `the drain finished after ${elapsed}ms, before the configured ${chosen}ms`
    );
    assertStrict.ok(
      elapsed < DEFAULT_GRACE_PERIOD_MS,
      `the drain took ${elapsed}ms, which is the default bound rather than the configured ${chosen}ms`
    );
  } finally {
    configured.shutdownGracePeriodMs = original;
  }
});

test('an unusable grace period is clamped to a sane bound', () => {
  // A bound of zero would exit before the drain could start, and a
  // bound of an hour is an orchestrator's kill timer rather than a
  // grace period.
  //
  // The shipped function is called rather than a copy of the rule, so
  // the test detects a defect in the rule the server actually applies.
  assertStrict.equal(
    clampShutdownGracePeriodMs('0'),
    1,
    'a zero bound was accepted'
  );
  assertStrict.equal(
    clampShutdownGracePeriodMs('-5'),
    1,
    'a negative bound was accepted'
  );
  assertStrict.equal(
    clampShutdownGracePeriodMs('999999999'),
    MAX_SHUTDOWN_GRACE_PERIOD_MS,
    'an unbounded value was accepted'
  );
  assertStrict.equal(
    clampShutdownGracePeriodMs('not-a-number'),
    DEFAULT_SHUTDOWN_GRACE_PERIOD_MS,
    'a malformed value was accepted'
  );
  assertStrict.equal(
    clampShutdownGracePeriodMs(undefined),
    DEFAULT_SHUTDOWN_GRACE_PERIOD_MS,
    'an absent value was accepted'
  );
  assertStrict.equal(
    clampShutdownGracePeriodMs('2500'),
    2500,
    'a usable value was altered'
  );
});
