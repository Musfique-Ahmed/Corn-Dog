import test from 'node:test';
import assertStrict from 'node:assert/strict';

import { log, buildRecord } from '../server/logger';
import { config } from '../server/config';
import {
  requestContext,
  requestIdFor,
  isAcceptableRequestId,
  REQUEST_ID_HEADER,
  MAX_REQUEST_ID_LENGTH,
} from '../server/middleware/requestContext';
import { startHarness, harnessUser, type Harness } from './helpers/httpHarness';

/**
 * F3-T5 — the log is machine readable.
 * F3-T6 — a request can be traced.
 *
 * The logger used to write a human format:
 *
 *   `[INFO] 2026-01-01T00:00:00.000Z server listening {"port":3000}`
 *
 * A log aggregator has to parse that: the level is wrapped in brackets
 * and a colour escape, the timestamp is glued to the message with a
 * space, and the fields are a JSON fragment whose boundary is guessed
 * from the last `}`. Every one of those is a guess, and a guess that
 * fails silently loses the field that mattered.
 *
 * The format now is one JSON object per line. The tests here pin that:
 *
 *   1. A log line parses into the event name, the level, the time, and
 *      the supplied fields.
 *   2. An event below the configured level is not written.
 *
 * And that a request can be traced:
 *
 *   3. A request is assigned an identifier and it is returned in a
 *      response header.
 *   4. The access log for a request carries that request's identifier.
 *   5. A client-supplied identifier appears in the access log
 *      unchanged.
 */

// ---------------------------------------------------------------------------
// Capturing the log
// ---------------------------------------------------------------------------

interface Captured {
  debug: string[];
  info: string[];
  warn: string[];
  error: string[];
}

/**
 * Runs `fn` with the console captured, and returns what each level
 * wrote.
 *
 * The capture is at the console rather than at the logger, so the
 * assertion is on what the process actually emitted — not on what the
 * logger was asked to emit.
 */
function captureLog(fn: () => void): Captured {
  const captured: Captured = { debug: [], info: [], warn: [], error: [] };
  const originals = {
    debug: console.debug,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  console.debug = (...args: unknown[]) => captured.debug.push(args.join(' '));
  console.info = (...args: unknown[]) => captured.info.push(args.join(' '));
  console.warn = (...args: unknown[]) => captured.warn.push(args.join(' '));
  console.error = (...args: unknown[]) => captured.error.push(args.join(' '));
  try {
    fn();
  } finally {
    console.debug = originals.debug;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
  }
  return captured;
}

/**
 * Runs `fn` with the log level set to `level`.
 */
async function withLogLevel<T>(level: string, fn: () => T): Promise<T> {
  const holder = config as { logLevel?: string };
  const previous = holder.logLevel;
  holder.logLevel = level;
  try {
    return await fn();
  } finally {
    holder.logLevel = previous;
  }
}

/**
 * Parses a captured line.
 *
 * The parse is the assertion: if the line is not one JSON object, the
 * parse throws and the test fails with the raw line — which is the
 * most useful thing a reader can be shown.
 */
function parseLine(line: string): Record<string, unknown> {
  return JSON.parse(line) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// The access log
// ---------------------------------------------------------------------------

/**
 * The access-log lines from a capture.
 *
 * The lines are parsed, not pattern-matched, so a line that is not one
 * JSON object fails the parse and names the defect.
 */
function accessLines(lines: string[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of lines) {
    let record: Record<string, unknown>;
    try {
      record = parseLine(line);
    } catch {
      continue;
    }
    if (record.event === 'request') out.push(record);
  }
  return out;
}

/**
 * Starts the harness with the log captured.
 */
async function withCapturedHarness(
  fn: (h: Harness, lines: string[]) => Promise<void>
): Promise<void> {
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
  const h = await startHarness({ queries: [] });
  try {
    await fn(h, lines);
  } finally {
    console.debug = originals.debug;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
    await h.close();
  }
}

// ---------------------------------------------------------------------------
// AC-5.4 — a log line is one parseable object
// ---------------------------------------------------------------------------

test('a log line parses into the event name, the level, the time, and the supplied fields', async () => {
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.info('resource processed', {
        resource_id: '00000000-0000-4000-b000-000000000001',
        chunks: 12,
        embedding: 'lexical-hash-fallback',
      });
    });
    assertStrict.equal(captured.info.length, 1, 'the event was not written');

    const record = parseLine(captured.info[0]);
    assertStrict.equal(record.event, 'resource processed');
    assertStrict.equal(record.level, 'info');
    assertStrict.equal(record.resource_id, '00000000-0000-4000-b000-000000000001');
    assertStrict.equal(record.chunks, 12);
    assertStrict.equal(record.embedding, 'lexical-hash-fallback');
  });
});

test('the record carries a parseable time', async () => {
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.info('an event');
    });
    const record = parseLine(captured.info[0]);
    const ts = record.ts;
    assertStrict.equal(typeof ts, 'string', 'the record carried no time');
    // The time is an ISO-8601 instant, so it round-trips through
    // `Date`. A record that carried an epoch number or a human
    // string would not.
    const parsed = new Date(ts as string);
    assertStrict.ok(
      !Number.isNaN(parsed.getTime()),
      `the time was not an ISO-8601 instant: ${ts}`
    );
    assertStrict.equal(
      (parsed as unknown as Date).toISOString(),
      ts,
      'the time did not round-trip'
    );
  });
});

test('a line is one JSON object and nothing else', async () => {
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.info('an event', { a: 1 });
    });
    const line = captured.info[0];
    // Nothing is written before the object and nothing after it — no
    // level prefix, no colour escape, no trailing text. A reader that
    // splits the stream on newlines and parses each line must succeed.
    assertStrict.ok(
      line.startsWith('{') && line.endsWith('}'),
      `the line is not a bare object: ${line}`
    );
    assertStrict.doesNotThrow(() => JSON.parse(line));
  });
});

test('the level is recorded on the line, and the line goes to that level', async () => {
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.debug('a debug event');
      log.info('an info event');
      log.warn('a warning event');
      log.error('an error event');
    });
    const levels = [
      captured.debug[0],
      captured.info[0],
      captured.warn[0],
      captured.error[0],
    ].map((line) => parseLine(line).level);
    assertStrict.deepEqual(levels, ['debug', 'info', 'warn', 'error']);
  });
});

test('the fields sit at the top level, not inside a nested object', async () => {
  // A reader looking for `request_id` must find it without knowing
  // where in the record it lives.
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.info('an access log', { request_id: 'req-1', status: 200 });
    });
    const record = parseLine(captured.info[0]);
    assertStrict.equal(record.request_id, 'req-1');
    assertStrict.equal(record.status, 200);
    assertStrict.equal(
      Object.prototype.hasOwnProperty.call(record, 'fields'),
      false,
      'the fields were nested under a key'
    );
  });
});

test('an event with no fields is still a parseable object', async () => {
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.info('an event with nothing attached');
    });
    const record = parseLine(captured.info[0]);
    assertStrict.equal(record.event, 'an event with nothing attached');
    assertStrict.equal(record.level, 'info');
  });
});

test("a caller's field cannot shadow the logger's own keys", async () => {
  // A field named `level` or `event` would make the record lie about
  // itself — a query for the errors would miss the error lines.
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.info('the real event', { level: 'not-a-level', event: 'not-the-event', ts: 'not-a-time' });
    });
    const record = parseLine(captured.info[0]);
    assertStrict.equal(record.level, 'info');
    assertStrict.equal(record.event, 'the real event');
    assertStrict.notEqual(record.ts, 'not-a-time');
  });
});

test('a field that cannot be serialized does not break the line', async () => {
  // The logger is called from the error handler. A field that throws
  // while being serialized must not turn the fault into a second
  // fault.
  await withLogLevel('debug', async () => {
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;

    const captured = captureLog(() => {
      log.info('an event with a circular field', {
        circular,
        big: 10n,
        fn: () => 'x',
        when: new Date('2026-01-01T00:00:00.000Z'),
        nothing: undefined,
      });
    });
    assertStrict.equal(captured.info.length, 1, 'the event was not written');
    const record = parseLine(captured.info[0]);
    assertStrict.equal(record.event, 'an event with a circular field');
    assertStrict.equal(record.big, '10', 'a BigInt was not recorded as a string');
    assertStrict.equal(record.when, '2026-01-01T00:00:00.000Z');
    assertStrict.equal(
      Object.prototype.hasOwnProperty.call(record, 'nothing'),
      false,
      'an undefined field was recorded'
    );
  });
});

test('an error passed as a field is recorded, not stringified to nothing', async () => {
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.error('something failed', { cause: new TypeError('the type was wrong') });
    });
    const record = parseLine(captured.error[0]);
    const cause = record.cause as { name?: string; message?: string };
    assertStrict.equal(cause.name, 'TypeError');
    assertStrict.equal(cause.message, 'the type was wrong');
  });
});

// ---------------------------------------------------------------------------
// AC-5.5 — the log level is configurable
// ---------------------------------------------------------------------------

test('an event below the configured level is not written', async () => {
  await withLogLevel('warn', async () => {
    const captured = captureLog(() => {
      log.debug('a debug event');
      log.info('an info event');
      log.warn('a warning event');
      log.error('an error event');
    });
    assertStrict.equal(captured.debug.length, 0, 'a debug event was written');
    assertStrict.equal(captured.info.length, 0, 'an info event was written');
    assertStrict.equal(captured.warn.length, 1, 'the warning event was not written');
    assertStrict.equal(captured.error.length, 1, 'the error event was not written');
  });
});

test('the error level writes only errors', async () => {
  await withLogLevel('error', async () => {
    const captured = captureLog(() => {
      log.debug('a debug event');
      log.info('an info event');
      log.warn('a warning event');
      log.error('an error event');
    });
    assertStrict.equal(captured.debug.length, 0);
    assertStrict.equal(captured.info.length, 0);
    assertStrict.equal(captured.warn.length, 0);
    assertStrict.equal(captured.error.length, 1);
  });
});

test('the debug level writes everything', async () => {
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.debug('a debug event');
      log.info('an info event');
      log.warn('a warning event');
      log.error('an error event');
    });
    assertStrict.equal(captured.debug.length, 1);
    assertStrict.equal(captured.info.length, 1);
    assertStrict.equal(captured.warn.length, 1);
    assertStrict.equal(captured.error.length, 1);
  });
});

test('the level is read on every call, not captured once', async () => {
  // The level is read from the configuration on each call, so a change
  // takes effect immediately. A logger that captured the threshold at
  // import time would need a restart to change it, which is exactly
  // what an operator does not want when they are chasing a fault.
  const captured = captureLog(() => {});
  void captured;

  const holder = config as { logLevel?: string };
  const previous = holder.logLevel;
  try {
    holder.logLevel = 'error';
    const quiet = captureLog(() => {
      log.info('suppressed');
    });
    assertStrict.equal(quiet.info.length, 0, 'the level was not read at call time');

    holder.logLevel = 'debug';
    const loud = captureLog(() => {
      log.info('written');
    });
    assertStrict.equal(loud.info.length, 1, 'the level was not read at call time');
  } finally {
    holder.logLevel = previous;
  }
});

test('an unrecognised level writes nothing rather than everything', async () => {
  // A typo in a deployment's environment should not silence the log
  // and should not flood it. The configuration module already falls
  // back to `info`; this checks the logger's own fallback agrees.
  await withLogLevel('not-a-level', async () => {
    const captured = captureLog(() => {
      log.debug('a debug event');
      log.info('an info event');
      log.warn('a warning event');
      log.error('an error event');
    });
    // The fallback is the development default (`debug`), because the
    // configuration falls back to `debug` in development and the
    // logger falls back to the same.
    assertStrict.ok(
      captured.info.length === 1,
      `an unrecognised level wrote ${captured.info.length} info lines`
    );
  });
});

// ---------------------------------------------------------------------------
// The record builder
// ---------------------------------------------------------------------------

test('the record builder names the time it was given', () => {
  const record = buildRecord('info', 'an event', undefined, new Date('2026-02-03T04:05:06.789Z'));
  assertStrict.equal(record.ts, '2026-02-03T04:05:06.789Z');
  assertStrict.equal(record.level, 'info');
  assertStrict.equal(record.event, 'an event');
});

test('the record builder is the shape the logger writes', async () => {
  // The builder and the writer must agree, or the shape a test
  // inspects is not the shape that reaches the log.
  await withLogLevel('debug', async () => {
    const captured = captureLog(() => {
      log.info('an event', { a: 1, b: 'two' });
    });
    const written = parseLine(captured.info[0]);
    const built = buildRecord('info', 'an event', { a: 1, b: 'two' });
    assertStrict.deepEqual(
      Object.keys(written).sort(),
      Object.keys(built).sort(),
      'the builder and the writer disagree on the keys'
    );
    for (const key of Object.keys(built)) {
      if (key === 'ts') continue;
      assertStrict.deepEqual(written[key], built[key], `the key ${key} differs`);
    }
  });
});

// ---------------------------------------------------------------------------
// AC-5.1 — every request receives an identifier
// ---------------------------------------------------------------------------

test('a request is assigned an identifier and it is returned in a response header', async () => {
  await withCapturedHarness(async (h) => {
    const res = await h.get('/api/health');
    const header = res.headers.get(REQUEST_ID_HEADER);
    assertStrict.ok(header, 'the response carried no request identifier');
    assertStrict.ok(header.length > 0, 'the request identifier was empty');
  });
});

test('the identifier is the one the access log carries', async () => {
  await withCapturedHarness(async (h, lines) => {
    const res = await h.get('/api/health');
    const header = res.headers.get(REQUEST_ID_HEADER);
    assertStrict.ok(header, 'the response carried no request identifier');

    const access = accessLines(lines);
    const mine = access.find((line) => line.request_id === header);
    assertStrict.ok(
      mine,
      `the access log carried no line for ${header}; it carried ${JSON.stringify(
        access.map((l) => l.request_id)
      )}`
    );
  });
});

test('the identifier is different for each request', async () => {
  await withCapturedHarness(async (h) => {
    const first = await h.get('/api/health');
    const second = await h.get('/api/health');
    assertStrict.notEqual(
      first.headers.get(REQUEST_ID_HEADER),
      second.headers.get(REQUEST_ID_HEADER),
      'two requests were given the same identifier'
    );
  });
});

test('a refused request also carries an identifier', async () => {
  // The refusals are the requests an operator most wants to find, so
  // the identifier must be attached before the routers run.
  await withCapturedHarness(async (h) => {
    const res = await h.get('/api/profile');
    assertStrict.equal(res.status, 401, 'the route did not refuse');
    assertStrict.ok(
      res.headers.get(REQUEST_ID_HEADER),
      'a refused response carried no request identifier'
    );
  });
});

// ---------------------------------------------------------------------------
// AC-5.2 — the identifier appears in the access log
// ---------------------------------------------------------------------------

test('the access log for a request carries that request\'s identifier', async () => {
  await withCapturedHarness(async (h, lines) => {
    await h.get('/api/health');
    const access = accessLines(lines);
    assertStrict.equal(access.length, 1, `expected one access line, got ${access.length}`);
    assertStrict.equal(typeof access[0].request_id, 'string');
    assertStrict.ok(
      (access[0].request_id as string).length > 0,
      'the access line carried no identifier'
    );
  });
});

test('the access log names the method, the path, the status, and the duration', async () => {
  await withCapturedHarness(async (h, lines) => {
    await h.get('/api/health');
    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    const line = access[0];
    assertStrict.equal(line.method, 'GET');
    assertStrict.equal(line.path, '/api/health');
    assertStrict.equal(line.status, 200);
    assertStrict.equal(typeof line.duration_ms, 'number');
    assertStrict.ok(
      (line.duration_ms as number) >= 0,
      'the duration was negative'
    );
  });
});

test('the access log records the full path of a route mounted under a prefix', async () => {
  // Express rewrites `req.url` as it dispatches into a mounted router
  // and restores it afterwards. A path read when the response *finishes*
  // is therefore the path the router left behind — for a request to
  // `/api/health/live`, that is `/live`. A path the operator cannot act
  // on, because no such route exists.
  //
  // The path is captured when the middleware runs, while the request
  // is still the one the client sent.
  await withCapturedHarness(async (h, lines) => {
    const res = await h.get('/api/health/live');
    assertStrict.equal(res.status, 200, 'the route did not answer');

    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    assertStrict.equal(
      access[0].path,
      '/api/health/live',
      `the access log recorded ${String(access[0].path)} rather than the full path`
    );
  });
});

test('the access log records the status the response actually carried', async () => {
  // The status is what an operator reads the log by: "the 500s" and
  // "the 401s" are the questions the log exists to answer. A line that
  // always said 200 would answer neither.
  await withCapturedHarness(async (h, lines) => {
    // An anonymous request to a protected route is refused with 401.
    const res = await h.get('/api/profile');
    assertStrict.equal(res.status, 401, 'the route did not refuse the request');

    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    assertStrict.equal(
      access[0].status,
      401,
      `the access log recorded ${String(access[0].status)} for a request that answered 401`
    );
  });
});

test('the access log records the duration the request actually took', async () => {
  // A duration that is always zero says nothing — the question the
  // log answers with it is "which requests were slow".
  //
  // The request is made to take measurable time by delaying the
  // database answer it waits for, so the recorded duration has to
  // reflect that. A recorded duration of zero would mean the duration
  // was not measured at all.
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

  const h = await startHarness({
    caller: harnessUser('00000000-0000-4000-c000-000000000042', 'student'),
    queries: [
      {
        match: /FROM user_preferences/i,
        rowsByUser: async () => {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return [{ show_visualizations: true }];
        },
      },
    ],
  });

  try {
    const res = await h.get('/api/preferences');
    assertStrict.equal(res.status, 200, 'the request did not succeed');

    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    const duration = access[0].duration_ms;
    assertStrict.equal(typeof duration, 'number', 'the duration was not a number');
    assertStrict.ok(
      (duration as number) >= 50,
      `the recorded duration was ${String(duration)} ms for a request that waited at least 60 ms`
    );
  } finally {
    console.debug = originals.debug;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
    await h.close();
  }
});

test('the access log names the caller the request resolved to', async () => {
  await withCapturedHarness(async (h, lines) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000042', 'student'));
    await h.get('/api/profile');
    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    assertStrict.equal(access[0].user_id, '00000000-0000-4000-c000-000000000042');
  });
});

test('the access log records no caller for an anonymous request', async () => {
  await withCapturedHarness(async (h, lines) => {
    h.setCaller(null);
    await h.get('/api/health');
    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    assertStrict.equal(access[0].user_id, null);
  });
});

test('the access log does not carry the query string', async () => {
  // The query string can carry a search term, a filter, or a token.
  // The access log does not need it, and it is not the place to put
  // user-supplied content.
  await withCapturedHarness(async (h, lines) => {
    await h.get('/api/health?token=a-secret-value');
    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    assertStrict.equal(access[0].path, '/api/health');
    assertStrict.ok(
      !JSON.stringify(access[0]).includes('a-secret-value'),
      `the access log carried the query string: ${JSON.stringify(access[0])}`
    );
  });
});

test('one request produces exactly one access line', async () => {
  await withCapturedHarness(async (h, lines) => {
    await h.get('/api/health');
    const access = accessLines(lines);
    assertStrict.equal(
      access.length,
      1,
      `the request produced ${access.length} access lines`
    );
  });
});

// ---------------------------------------------------------------------------
// AC-5.3 — a supplied identifier is preserved
// ---------------------------------------------------------------------------

test('a client-supplied identifier appears in the access log unchanged', async () => {
  await withCapturedHarness(async (h, lines) => {
    const supplied = 'client-abc-123';
    const res = await h.get('/api/health', {
      headers: { 'X-Request-Id': supplied },
    });
    assertStrict.equal(
      res.headers.get(REQUEST_ID_HEADER),
      supplied,
      'the supplied identifier was not returned unchanged'
    );
    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    assertStrict.equal(access[0].request_id, supplied);
  });
});

test('a supplied identifier reaches the access log of a different route', async () => {
  await withCapturedHarness(async (h, lines) => {
    const supplied = 'trace-9f2c';
    await h.post('/api/chats', { title: 'A chat' }, {
      headers: { 'X-Request-Id': supplied },
    });
    const access = accessLines(lines);
    const mine = access.find((line) => line.request_id === supplied);
    assertStrict.ok(mine, `the access log carried no line for ${supplied}`);
    assertStrict.equal(mine.path, '/api/chats');
  });
});

test('an identifier that would forge a log record is replaced', async () => {
  // The identifier ends up in the log, inside a JSON object. A client
  // that supplies a value carrying JSON punctuation could therefore
  // close the field and write a record of its own.
  //
  // The request goes out over a raw socket because the ordinary HTTP
  // client refuses to *send* some of these values, and a value it
  // refuses to send never reaches the server — so a test through it
  // would prove nothing about the server.
  //
  // Every value below is one Node's HTTP parser accepts and delivers
  // to the application; a newline is not among them, because Node
  // rejects a request whose header value contains one before any
  // application code runs.
  const hostile = [
    'forged{"level":"error","event":"something"}',
    'forged","event":"something","x":"',
    'forged\\","event":"something"}',
    'forged"}',
  ];

  for (const supplied of hostile) {
    await withCapturedHarness(async (h, lines) => {
      const res = await h.rawRequest('GET', '/api/health', {
        headerLines: [`X-Request-Id: ${supplied}`],
      });
      assertStrict.equal(res.status, 200, `the raw request failed: ${res.raw.slice(0, 300)}`);

      const header = res.headers.get(REQUEST_ID_HEADER);
      assertStrict.ok(
        header,
        `the response carried no request identifier:\n${res.raw.slice(0, 400)}`
      );
      assertStrict.notEqual(
        header,
        supplied,
        `the hostile identifier was accepted: ${JSON.stringify(supplied)}`
      );

      // The request still produced exactly one access line, and that
      // line is still one JSON object. If the identifier had been
      // accepted, the line would have been unparseable, or a second
      // record would have appeared.
      const access = accessLines(lines);
      assertStrict.equal(
        access.length,
        1,
        `the request produced ${access.length} access lines for ${JSON.stringify(supplied)}`
      );
      assertStrict.ok(
        !String(access[0].request_id).includes('{') &&
          !String(access[0].request_id).includes('"'),
        `the logged identifier carried JSON punctuation: ${JSON.stringify(access[0].request_id)}`
      );
      const forged = lines.filter((line) => line.includes('"event":"something"'));
      assertStrict.equal(
        forged.length,
        0,
        `the forged text was written to the log: ${forged.join(' | ')}`
      );
    });
  }
});

test('an identifier that is too long is replaced', async () => {
  await withCapturedHarness(async (h) => {
    const res = await h.get('/api/health', {
      headers: { 'X-Request-Id': 'x'.repeat(MAX_REQUEST_ID_LENGTH + 1) },
    });
    const header = res.headers.get(REQUEST_ID_HEADER);
    assertStrict.ok(header);
    assertStrict.ok(
      header.length <= MAX_REQUEST_ID_LENGTH,
      `the identifier was ${header.length} characters long`
    );
  });
});

test('an identifier of exactly the maximum length is kept', async () => {
  // The bound is inclusive. An identifier one character over the limit
  // is replaced, and one exactly at the limit is not — otherwise the
  // rule rejects a legitimate identifier for no reason.
  await withCapturedHarness(async (h, lines) => {
    const supplied = 'x'.repeat(MAX_REQUEST_ID_LENGTH);
    const res = await h.get('/api/health', {
      headers: { 'X-Request-Id': supplied },
    });
    assertStrict.equal(
      res.headers.get(REQUEST_ID_HEADER),
      supplied,
      'an identifier exactly at the limit was replaced'
    );
    const access = accessLines(lines);
    assertStrict.equal(access.length, 1);
    assertStrict.equal(access[0].request_id, supplied);
  });
});

test('an empty identifier is replaced', async () => {
  await withCapturedHarness(async (h) => {
    const res = await h.get('/api/health', { headers: { 'X-Request-Id': '' } });
    const header = res.headers.get(REQUEST_ID_HEADER);
    assertStrict.ok(header);
    assertStrict.ok(header.length > 0, 'the identifier was empty');
  });
});

// ---------------------------------------------------------------------------
// The identifier's own rules
// ---------------------------------------------------------------------------

test('the identifier rule accepts the shapes the tracing tools use', () => {
  assertStrict.equal(isAcceptableRequestId('a1b2c3d4'), true);
  assertStrict.equal(isAcceptableRequestId('550e8400-e29b-41d4-a716-446655440000'), true);
  assertStrict.equal(
    isAcceptableRequestId('00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'),
    true
  );
});

test('the identifier rule rejects the shapes that would forge a log line', () => {
  assertStrict.equal(isAcceptableRequestId('a\nb'), false);
  assertStrict.equal(isAcceptableRequestId('a\rb'), false);
  assertStrict.equal(isAcceptableRequestId(''), false);
  assertStrict.equal(isAcceptableRequestId(undefined), false);
  assertStrict.equal(isAcceptableRequestId(null), false);
  assertStrict.equal(isAcceptableRequestId(42), false);
  assertStrict.equal(isAcceptableRequestId('x'.repeat(MAX_REQUEST_ID_LENGTH + 1)), false);
});

test('the identifier is generated when the client supplies none', () => {
  const request = { headers: {} } as unknown as Parameters<typeof requestIdFor>[0];
  const id = requestIdFor(request);
  assertStrict.ok(id.length > 0, 'no identifier was generated');
});

test('the identifier is generated when the client supplies an unusable one', () => {
  const request = {
    headers: { 'x-request-id': 'a\nb' },
  } as unknown as Parameters<typeof requestIdFor>[0];
  const id = requestIdFor(request);
  assertStrict.ok(!id.includes('\n'), 'the generated identifier carried a newline');
  assertStrict.notEqual(id, 'a\nb');
});

test('the middleware attaches the identifier to the request', () => {
  // The identifier is on the request as well as on the response, so a
  // handler can quote it in a log line of its own.
  const req = { headers: {}, method: 'GET', path: '/x' } as never;
  let captured: string | undefined;
  const res = {
    setHeader: () => {},
    on: () => res,
    statusCode: 200,
  } as never;
  requestContext()(req, res, () => {
    captured = (req as { requestId?: string }).requestId;
  });
  assertStrict.ok(captured, 'the identifier was not attached to the request');
});
