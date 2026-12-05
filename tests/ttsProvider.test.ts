import test from 'node:test';
import assertStrict from 'node:assert/strict';
import crypto from 'crypto';
import { TTSProvider, TTSError } from '../server/ai/tts';

/**
 * Phase 3 contract pins for the TTS provider:
 *   - Synthesize targets `{baseUrl}/v1/audio/speech` with the OpenAI-shaped
 *     JSON body `{model, voice, input, response_format:'mp3'}`.
 *   - Successful response is parsed into a Buffer (from ArrayBuffer).
 *   - Network failures → TTSError('unreachable').
 *   - HTTP 5xx → TTSError('http_5xx'); 4xx → TTSError('http_4xx').
 *   - Empty body → TTSError('empty_body').
 *   - Timeout (AbortSignal.timeout) → TTSError('timeout').
 *   - `hashFor` is sha1(voice + '\0' + text).
 */

interface FetchCall {
  url: string;
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array | null;
    signal?: AbortSignal | null;
    [k: string]: unknown;
  };
}

/**
 * Replace global `fetch` with a stub for the duration of a single test. The
 * stub records every call and dispatches to a per-test handler. The handler
 * can return either a Response-like or throw.
 */
function withFetchStub(
  t: test.TestContext,
  handler: (call: FetchCall) => Promise<Response> | Response | Promise<never> | never,
): FetchCall[] {
  const calls: FetchCall[] = [];
  // The server tsconfig doesn't expose `fetch` in its lib, so we type the
  // global shim loosely. Tests use `(global as ...).fetch` directly to
  // bypass the strict typing.
  type LooseFetch = (input: unknown, init?: unknown) => Promise<unknown>;
  const g = globalThis as { fetch?: LooseFetch };
  const original = g.fetch;
  g.fetch = async (input: unknown, init?: unknown) => {
    const url = typeof input === 'string' ? input : (input as { toString(): string }).toString();
    const recorded: FetchCall = { url, init: (init as FetchCall['init']) ?? {} };
    calls.push(recorded);
    return handler(recorded);
  };
  t.after(() => {
    if (original) g.fetch = original;
    else delete g.fetch;
  });
  return calls;
}

function makeResponse(opts: {
  status?: number;
  ok?: boolean;
  body?: Uint8Array;
  contentType?: string;
}): Response {
  const status = opts.status ?? 200;
  const ok = opts.ok ?? (status >= 200 && status < 300);
  const body = opts.body ?? new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
  return new Response(body, {
    status,
    headers: { 'content-type': opts.contentType ?? 'audio/mpeg' },
  });
}

test('synthesize: POSTs to {baseUrl}/v1/audio/speech with OpenAI-shaped body', async (t) => {
  const calls = withFetchStub(t, () => makeResponse({ body: new Uint8Array([1, 2, 3, 4]) }));
  const p = new TTSProvider({ baseUrl: 'http://example.com', model: 'tts-1', voice: 'alloy', timeoutMs: 5000 });
  const buf = await p.synthesize('hello world');
  assertStrict.equal(calls.length, 1);
  assertStrict.equal(calls[0].url, 'http://example.com/v1/audio/speech');
  assertStrict.equal(calls[0].init.method, 'POST');
  const headers = (calls[0].init.headers ?? {}) as Record<string, string>;
  assertStrict.equal(headers['Content-Type'], 'application/json');
  const body = JSON.parse(String(calls[0].init.body));
  assertStrict.deepStrictEqual(body, {
    model: 'tts-1',
    voice: 'alloy',
    input: 'hello world',
    response_format: 'mp3',
  });
  assertStrict.ok(Buffer.isBuffer(buf));
  assertStrict.equal(buf.length, 4);
});

test('synthesize: trims trailing slash on baseUrl', async (t) => {
  const calls = withFetchStub(t, () => makeResponse({ body: new Uint8Array([1]) }));
  const p = new TTSProvider({ baseUrl: 'http://example.com///', model: 'm', voice: 'v', timeoutMs: 5000 });
  await p.synthesize('x');
  assertStrict.equal(calls[0].url, 'http://example.com/v1/audio/speech');
});

test('synthesize: uses opts.voice / opts.model overrides', async (t) => {
  const calls = withFetchStub(t, () => makeResponse({ body: new Uint8Array([1]) }));
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm1', voice: 'v1', timeoutMs: 5000 });
  await p.synthesize('text', { voice: 'v2', model: 'm2' });
  const body = JSON.parse(String(calls[0].init.body));
  assertStrict.equal(body.voice, 'v2');
  assertStrict.equal(body.model, 'm2');
});

test('synthesize: network error → TTSError(unreachable)', async (t) => {
  withFetchStub(t, () => {
    throw new TypeError('fetch failed: ECONNREFUSED');
  });
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm', voice: 'v', timeoutMs: 5000 });
  await assertStrict.rejects(
    p.synthesize('hi'),
    (err: unknown) => err instanceof TTSError && err.code === 'unreachable',
  );
});

test('synthesize: HTTP 500 → TTSError(http_5xx) with status attached', async (t) => {
  withFetchStub(t, () => makeResponse({ status: 500, ok: false, body: new TextEncoder().encode('upstream blew up') }));
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm', voice: 'v', timeoutMs: 5000 });
  await assertStrict.rejects(
    p.synthesize('hi'),
    (err: unknown) => {
      if (!(err instanceof TTSError)) return false;
      assertStrict.equal(err.code, 'http_5xx');
      assertStrict.equal(err.status, 500);
      return true;
    },
  );
});

test('synthesize: HTTP 400 → TTSError(http_4xx) with status attached', async (t) => {
  withFetchStub(t, () => makeResponse({ status: 400, ok: false, body: new TextEncoder().encode('bad voice') }));
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm', voice: 'v', timeoutMs: 5000 });
  await assertStrict.rejects(
    p.synthesize('hi'),
    (err: unknown) => {
      if (!(err instanceof TTSError)) return false;
      assertStrict.equal(err.code, 'http_4xx');
      assertStrict.equal(err.status, 400);
      return true;
    },
  );
});

test('synthesize: empty body → TTSError(empty_body)', async (t) => {
  withFetchStub(t, () => makeResponse({ body: new Uint8Array(0) }));
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm', voice: 'v', timeoutMs: 5000 });
  await assertStrict.rejects(
    p.synthesize('hi'),
    (err: unknown) => err instanceof TTSError && err.code === 'empty_body',
  );
});

test('synthesize: timeout → TTSError(timeout)', async (t) => {
  withFetchStub(t, () => {
    // Simulate what AbortSignal.timeout does in real Node: it throws a
    // TimeoutError when the deadline elapses. The TTS code branches on
    // this name to surface the 'timeout' code.
    const err = new Error('The operation was aborted due to timeout');
    err.name = 'TimeoutError';
    throw err;
  });
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm', voice: 'v', timeoutMs: 50 });
  await assertStrict.rejects(
    p.synthesize('hi'),
    (err: unknown) => err instanceof TTSError && err.code === 'timeout',
  );
});

test('synthesize: caller-provided AbortSignal cancellation → TTSError(timeout)', async (t) => {
  withFetchStub(t, () => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  });
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm', voice: 'v', timeoutMs: 5000 });
  const ctrl = new AbortController();
  ctrl.abort();
  await assertStrict.rejects(
    p.synthesize('hi', { signal: ctrl.signal }),
    (err: unknown) => err instanceof TTSError && err.code === 'timeout',
  );
});

test('hashFor: sha1 hex of voice + NUL + text', () => {
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm', voice: 'alloy', timeoutMs: 5000 });
  const expected = crypto.createHash('sha1').update(`alloy\u0000hello world`, 'utf8').digest('hex');
  assertStrict.equal(p.hashFor('hello world', 'alloy'), expected);
  // Different voice → different hash.
  const expected2 = crypto.createHash('sha1').update(`verse\u0000hello world`, 'utf8').digest('hex');
  assertStrict.equal(p.hashFor('hello world', 'verse'), expected2);
  // NUL separator matters: ("ab", "c") and ("a", "bc") must NOT collide.
  const h1 = p.hashFor('c', 'ab');
  const h2 = p.hashFor('bc', 'a');
  assertStrict.notStrictEqual(h1, h2);
});

test('getAudioDuration: heuristic fallback for non-MPEG buffer', async () => {
  const p = new TTSProvider({ baseUrl: 'http://x', model: 'm', voice: 'v', timeoutMs: 5000 });
  // 64_000 random bytes → at 32_000 bytes/sec the fallback yields exactly 2s.
  const buf = Buffer.alloc(64_000, 0xab);
  const dur = await p.getAudioDuration(buf);
  assertStrict.equal(dur, 2);
});
