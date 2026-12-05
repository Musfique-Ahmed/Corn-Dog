import test from 'node:test';
import assertStrict from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PukuProvider, stripFences, isImageRefusal } from '../server/ai/puku';
import { AiError, AiTimeoutError } from '../server/ai/errors';
import { parseAiBackend, parseEmbedBackend, parseVisionBackend } from '../server/config';

/**
 * Puku AI — the hosted backend.
 *
 * Puku exposes an **Anthropic-compatible** API. The request carries the
 * key in an `x-api-key` header and an `anthropic-version` header, the
 * system prompt is a top-level `system` field rather than a message, the
 * reply is a list of content blocks, and a streaming reply is framed as
 * Server-Sent Events whose `content_block_delta` events carry the text
 * and whose `message_stop` event ends the stream.
 *
 * That shape differs from Ollama's `/api/chat` and from LM Studio's
 * OpenAI-compatible `/v1/chat/completions` in every way that matters to
 * a client, so the client that speaks it needs its own tests.
 *
 * The properties pinned here:
 *
 *   1. The key travels in `x-api-key`, with `anthropic-version` beside
 *      it, and neither is the `Authorization` header.
 *   2. The system prompt is lifted out of the message list into the
 *      top-level `system` field.
 *   3. A non-streaming call returns the concatenated text blocks.
 *   4. A streaming call reads `content_block_delta` events and ends on
 *      `message_stop`.
 *   5. **A stream that ends without `message_stop` is a failure.** The
 *      connection can drop mid-answer, and a truncated answer that looks
 *      complete would be persisted as the assistant's reply.
 *   6. A non-2xx answer is a typed `AiError` with the status attached.
 *   7. A call past the deadline is an `AiTimeoutError`, not a bare
 *      `AbortError`.
 *   8. A fenced JSON reply is stripped to bare JSON.
 *   9. `max_tokens` is capped at the endpoint's ceiling.
 *   10. **The model list does not validate the key**, so `ping` probes
 *      the messages endpoint instead.
 *   11. A 4xx refusal of an image is one the local runtime can be
 *      asked to handle instead; a timeout is not.
 *
 * The suite must not depend on the Puku service being reachable, so the
 * runtime under test is a local HTTP server that speaks the same wire
 * shapes. It is bound to 127.0.0.1 on an ephemeral port. Nothing here
 * touches the network or spends a request from the monthly quota.
 */

// ---------------------------------------------------------------------------
// A runtime that speaks Puku's shape
// ---------------------------------------------------------------------------

interface FakeRuntime {
  baseUrl: string;
  /** The requests the runtime received, in order. */
  requests: Array<{
    url: string;
    method: string;
    body: any;
    headers: http.IncomingHttpHeaders;
  }>;
  close: () => Promise<void>;
}

interface FakeRuntimeOptions {
  /** The reply body for a non-streaming call. */
  message?: unknown;
  /**
   * The SSE events to answer a streaming call with.
   *
   * Each entry is written as one `data: <json>` line. An entry that is
   * `null` is written as an empty line, which is how a comment or a
   * blank separator appears on the wire.
   */
  stream?: string[];
  /** The models body. */
  models?: unknown;
  /** The status to answer a messages call with, instead of 200. */
  status?: number;
  /** The body to answer with when a status is set. */
  errorBody?: string;
  /**
   * How long to wait before answering, in milliseconds.
   *
   * Used to drive the timeout test: the server accepts the request and
   * then never answers.
   */
  delayMs?: number;
}

async function startFakeRuntime(
  opts: FakeRuntimeOptions = {}
): Promise<FakeRuntime> {
  const requests: FakeRuntime['requests'] = [];

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      let body: any = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      requests.push({
        url: req.url ?? '',
        method: req.method ?? 'GET',
        body,
        headers: req.headers,
      });

      const respond = () => {
        const url = req.url ?? '';

        if (url.endsWith('/models')) {
          const payload = opts.models ?? { data: [{ id: 'puku-ai-2.8' }] };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(payload));
          return;
        }

        if (opts.status && opts.status !== 200) {
          res.writeHead(opts.status, { 'content-type': 'application/json' });
          res.end(opts.errorBody ?? JSON.stringify({ error: 'refused' }));
          return;
        }

        // A streaming call is asked for by the `stream: true` field.
        if (body && body.stream === true) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          for (const line of opts.stream ?? []) {
            res.write(line === null ? '\n' : `data: ${line}\n\n`);
          }
          res.end();
          return;
        }

        const payload =
          opts.message ?? { content: [{ type: 'text', text: 'hello' }] };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (opts.delayMs) {
        setTimeout(respond, opts.delayMs);
      } else {
        respond();
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/**
 * A provider pointed at the fake runtime.
 *
 * The key is a fixed non-secret string: the fake runtime does not
 * validate it, and the suite must never carry a real one.
 */
function providerFor(runtime: FakeRuntime, timeoutMs = 5000): PukuProvider {
  return new PukuProvider(runtime.baseUrl, 'test-key-not-a-real-secret', timeoutMs);
}

/** The SSE events of a normal, complete stream. */
const COMPLETE_STREAM = [
  JSON.stringify({ type: 'message_start', message: { id: 'm1' } }),
  JSON.stringify({ type: 'ping' }),
  JSON.stringify({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Hello' },
  }),
  JSON.stringify({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: ', world!' },
  }),
  JSON.stringify({ type: 'message_stop' }),
];

// ---------------------------------------------------------------------------
// The request shape
// ---------------------------------------------------------------------------

test('Puku: the key travels in x-api-key with anthropic-version beside it', async () => {
  const runtime = await startFakeRuntime();
  try {
    await providerFor(runtime).generate([{ role: 'user', content: 'hi' }]);
    const req = runtime.requests.find((r) => r.url.endsWith('/messages'));
    assertStrict.ok(req, 'the provider posted to /messages');
    assertStrict.equal(req.headers['x-api-key'], 'test-key-not-a-real-secret');
    assertStrict.equal(req.headers['anthropic-version'], '2023-06-01');
    // The key must not also travel as a bearer token: the endpoint
    // rejects a request carrying an empty `Authorization`.
    assertStrict.equal(req.headers['authorization'], undefined);
  } finally {
    await runtime.close();
  }
});

test('Puku: the system prompt is lifted out of the messages into the top-level system field', async () => {
  const runtime = await startFakeRuntime();
  try {
    await providerFor(runtime).generate([
      { role: 'system', content: 'You are a careful assistant.' },
      { role: 'user', content: 'hi' },
    ]);
    const req = runtime.requests.find((r) => r.url.endsWith('/messages'));
    assertStrict.ok(req);
    assertStrict.equal(req.body.system, 'You are a careful assistant.');
    // The system message must not also be in the message list.
    assertStrict.equal(req.body.messages.length, 1);
    assertStrict.equal(req.body.messages[0].role, 'user');
  } finally {
    await runtime.close();
  }
});

test('Puku: a request with no system prompt omits the system field entirely', async () => {
  const runtime = await startFakeRuntime();
  try {
    await providerFor(runtime).generate([{ role: 'user', content: 'hi' }]);
    const req = runtime.requests.find((r) => r.url.endsWith('/messages'));
    assertStrict.ok(req);
    assertStrict.equal(req.body.system, undefined);
  } finally {
    await runtime.close();
  }
});

test('Puku: a JSON request asks for one JSON object and no fences', async () => {
  const runtime = await startFakeRuntime();
  try {
    await providerFor(runtime).generate([{ role: 'user', content: 'hi' }], {
      format: 'json',
    });
    const req = runtime.requests.find((r) => r.url.endsWith('/messages'));
    assertStrict.ok(req);
    assertStrict.match(String(req.body.system), /JSON/);
    // The instruction is appended to the system prompt, not substituted
    // for it — the grounding instructions matter as much.
    assertStrict.match(String(req.body.system), /code fences/i);
  } finally {
    await runtime.close();
  }
});

test('Puku: max_tokens is capped at the endpoint ceiling', async () => {
  const runtime = await startFakeRuntime();
  try {
    await providerFor(runtime).generate([{ role: 'user', content: 'hi' }], {
      max_tokens: 999999,
    });
    const req = runtime.requests.find((r) => r.url.endsWith('/messages'));
    assertStrict.ok(req);
    assertStrict.equal(req.body.max_tokens, 8192);
  } finally {
    await runtime.close();
  }
});

test('Puku: the model identifier goes in the model field', async () => {
  const runtime = await startFakeRuntime();
  try {
    await providerFor(runtime).generate([{ role: 'user', content: 'hi' }], {
      model: 'puku-ai-2.7',
    });
    const req = runtime.requests.find((r) => r.url.endsWith('/messages'));
    assertStrict.ok(req);
    assertStrict.equal(req.body.model, 'puku-ai-2.7');
  } finally {
    await runtime.close();
  }
});

// ---------------------------------------------------------------------------
// The reply shapes
// ---------------------------------------------------------------------------

test('Puku: a non-streaming call returns the concatenated text blocks', async () => {
  const runtime = await startFakeRuntime({
    message: {
      content: [
        { type: 'text', text: 'The answer ' },
        { type: 'text', text: 'is here.' },
      ],
    },
  });
  try {
    const text = await providerFor(runtime).generate([
      { role: 'user', content: 'hi' },
    ]);
    assertStrict.equal(text, 'The answer is here.');
  } finally {
    await runtime.close();
  }
});

test('Puku: a streaming call reads the deltas in order and ends on message_stop', async () => {
  const runtime = await startFakeRuntime({ stream: COMPLETE_STREAM });
  try {
    const chunks: string[] = [];
    for await (const chunk of providerFor(runtime).generateStream([
      { role: 'user', content: 'hi' },
    ])) {
      if (chunk.text) chunks.push(chunk.text);
    }
    assertStrict.equal(chunks.join(''), 'Hello, world!');
  } finally {
    await runtime.close();
  }
});

test('Puku: a stream that ends without message_stop is a failure, not a truncated success', async () => {
  // The connection drops mid-answer. The client saw some text and then
  // the stream ended. Reporting success would persist the truncated
  // answer as the assistant's reply.
  const runtime = await startFakeRuntime({
    stream: [
      JSON.stringify({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Half an ans' },
      }),
    ],
  });
  try {
    let thrown: unknown = null;
    try {
      for await (const _ of providerFor(runtime).generateStream([
        { role: 'user', content: 'hi' },
      ])) {
        // Drain the stream so the failure is reached.
      }
    } catch (err) {
      thrown = err;
    }
    assertStrict.ok(thrown, 'the truncated stream raised');
    assertStrict.ok(thrown instanceof AiError);
    assertStrict.match((thrown as Error).message, /message_stop/);
  } finally {
    await runtime.close();
  }
});

test('Puku: an error event inside a stream is raised', async () => {
  const runtime = await startFakeRuntime({
    stream: [
      JSON.stringify({ type: 'error', error: { message: 'the model refused' } }),
    ],
  });
  try {
    let thrown: unknown = null;
    try {
      for await (const _ of providerFor(runtime).generateStream([
        { role: 'user', content: 'hi' },
      ])) {
        // Drain.
      }
    } catch (err) {
      thrown = err;
    }
    assertStrict.ok(thrown instanceof AiError);
    assertStrict.match((thrown as Error).message, /the model refused/);
  } finally {
    await runtime.close();
  }
});

test('Puku: a malformed event is skipped rather than breaking the stream', async () => {
  // The endpoint also sends `ping` events and may send event types this
  // client does not know. Neither may break a working stream.
  const runtime = await startFakeRuntime({
    stream: [
      'this is not json',
      JSON.stringify({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'fine' },
      }),
      JSON.stringify({ type: 'message_stop' }),
    ],
  });
  try {
    const chunks: string[] = [];
    for await (const chunk of providerFor(runtime).generateStream([
      { role: 'user', content: 'hi' },
    ])) {
      if (chunk.text) chunks.push(chunk.text);
    }
    assertStrict.equal(chunks.join(''), 'fine');
  } finally {
    await runtime.close();
  }
});

// ---------------------------------------------------------------------------
// The failures
// ---------------------------------------------------------------------------

test('Puku: a non-2xx answer is a typed AiError with the status attached', async () => {
  const runtime = await startFakeRuntime({
    status: 401,
    errorBody: JSON.stringify({ error: 'invalid api key' }),
  });
  try {
    let thrown: unknown = null;
    try {
      await providerFor(runtime).generate([{ role: 'user', content: 'hi' }]);
    } catch (err) {
      thrown = err;
    }
    assertStrict.ok(thrown instanceof AiError, 'an AiError was raised');
    const ai = thrown as AiError;
    assertStrict.equal(ai.code, 'http_error');
    assertStrict.equal(ai.status, 401);
    // The message names the status, so the log says what was refused.
    assertStrict.match(ai.message, /401/);
  } finally {
    await runtime.close();
  }
});

test('Puku: a call past the deadline is a timeout, not an anonymous abort', async () => {
  // The server accepts the request and never answers. The failure must
  // arrive as a timeout, so the caller can tell a slow runtime from a
  // refused connection.
  const runtime = await startFakeRuntime({ delayMs: 3000 });
  try {
    let thrown: unknown = null;
    try {
      await providerFor(runtime, 150).generate([{ role: 'user', content: 'hi' }]);
    } catch (err) {
      thrown = err;
    }
    assertStrict.ok(thrown instanceof AiTimeoutError, 'an AiTimeoutError was raised');
    assertStrict.equal((thrown as AiTimeoutError).code, 'timeout');
    assertStrict.equal((thrown as AiTimeoutError).timeoutMs, 150);
  } finally {
    await runtime.close();
  }
});

test('Puku: an unreachable endpoint is a typed AiError', async () => {
  // A port nothing listens on.
  const provider = new PukuProvider(
    'http://127.0.0.1:1/v1',
    'test-key-not-a-real-secret',
    2000
  );
  let thrown: unknown = null;
  try {
    await provider.generate([{ role: 'user', content: 'hi' }]);
  } catch (err) {
    thrown = err;
  }
  assertStrict.ok(thrown instanceof AiError);
  assertStrict.equal((thrown as AiError).code, 'unreachable');
});

// ---------------------------------------------------------------------------
// The JSON fence
// ---------------------------------------------------------------------------

test('Puku: a fenced JSON reply is stripped to bare JSON', async () => {
  const runtime = await startFakeRuntime({
    message: {
      content: [
        {
          type: 'text',
          text: '```json\n{"question":"What?","correct_answer":"A"}\n```',
        },
      ],
    },
  });
  try {
    const text = await providerFor(runtime).generate(
      [{ role: 'user', content: 'hi' }],
      { format: 'json' }
    );
    assertStrict.equal(text, '{"question":"What?","correct_answer":"A"}');
    // It must parse: a fence would make the caller's JSON.parse throw.
    assertStrict.doesNotThrow(() => JSON.parse(text));
  } finally {
    await runtime.close();
  }
});

test('Puku: an unfenced JSON reply is left alone', async () => {
  const runtime = await startFakeRuntime({
    message: { content: [{ type: 'text', text: '{"a":1}' }] },
  });
  try {
    const text = await providerFor(runtime).generate(
      [{ role: 'user', content: 'hi' }],
      { format: 'json' }
    );
    assertStrict.equal(text, '{"a":1}');
  } finally {
    await runtime.close();
  }
});

test('stripFences: removes a json fence, a bare fence, and neither', () => {
  assertStrict.equal(stripFences('```json\n{"a":1}\n```'), '{"a":1}');
  assertStrict.equal(stripFences('```\n{"a":1}\n```'), '{"a":1}');
  assertStrict.equal(stripFences('```json{"a":1}```'), '{"a":1}');
  assertStrict.equal(stripFences('{"a":1}'), '{"a":1}');
  // A fence inside the content is left alone — it is part of the text.
  assertStrict.equal(stripFences('```\nsee below\n```\nend'), 'see below\n```\nend');
});

// ---------------------------------------------------------------------------
// The ping
// ---------------------------------------------------------------------------

test('Puku: the models list does not validate the key, so ping probes the messages endpoint', async () => {
  // The `/models` endpoint answers 200 with the model list even for a
  // bogus key. A ping built on it would report a misconfigured
  // deployment as reachable. The ping therefore asks the messages
  // endpoint, which answers 401 for a bad key.
  const runtime = await startFakeRuntime({ status: 401 });
  try {
    const reachable = await providerFor(runtime).ping();
    assertStrict.equal(reachable, false, 'a refused key is not reachable');
    // The probe must have gone to the messages endpoint, not the models
    // endpoint.
    const probe = runtime.requests.find((r) => r.url.endsWith('/messages'));
    assertStrict.ok(probe, 'the ping posted to /messages');
  } finally {
    await runtime.close();
  }
});

test('Puku: a working key and a reachable endpoint report reachable', async () => {
  const runtime = await startFakeRuntime();
  try {
    assertStrict.equal(await providerFor(runtime).ping(), true);
  } finally {
    await runtime.close();
  }
});

test('Puku: the models list is read from data[].id', async () => {
  const runtime = await startFakeRuntime({
    models: { data: [{ id: 'puku-ai-2.8' }, { id: 'puku-ai-2.7' }] },
  });
  try {
    const models = await providerFor(runtime).listModels();
    assertStrict.deepEqual(models, ['puku-ai-2.8', 'puku-ai-2.7']);
  } finally {
    await runtime.close();
  }
});

// ---------------------------------------------------------------------------
// The image refusal that the vision fallback acts on
// ---------------------------------------------------------------------------

test('Puku: any HTTP failure of an image is one the local runtime can answer instead', () => {
  // A 4xx is a refusal: Puku would not take the image.
  const refusal = new AiError('http_error', 'refused', { status: 400 });
  assertStrict.equal(isImageRefusal(refusal), true);

  const unauthorized = new AiError('http_error', 'refused', { status: 401 });
  assertStrict.equal(isImageRefusal(unauthorized), true);

  // A 5xx is Puku's own failure. The image is perfectly readable — it is
  // the service that is unwell — and the local model may still answer.
  // The alternative is a resource with no extracted text.
  const serverError = new AiError('http_error', 'boom', { status: 500 });
  assertStrict.equal(isImageRefusal(serverError), true);

  // A timeout is NOT a refusal: the network is down, so the local call
  // would fail for the same reason, and trying it would turn one
  // failure into two.
  const timeout = new AiTimeoutError({ timeoutMs: 100, operation: 'analyzeImage' });
  assertStrict.equal(isImageRefusal(timeout), false);

  const unreachable = new AiError('unreachable', 'no route');
  assertStrict.equal(isImageRefusal(unreachable), false);
});

// ---------------------------------------------------------------------------
// The configuration
// ---------------------------------------------------------------------------

test('AI_BACKEND: accepts puku alongside ollama and lmstudio', () => {
  assertStrict.equal(parseAiBackend(undefined), 'ollama');
  assertStrict.equal(parseAiBackend(''), 'ollama');
  assertStrict.equal(parseAiBackend('ollama'), 'ollama');
  assertStrict.equal(parseAiBackend('lmstudio'), 'lmstudio');
  assertStrict.equal(parseAiBackend('puku'), 'puku');
  assertStrict.equal(parseAiBackend('PUKU'), 'puku');
  // An unrecognised value is a startup failure, not a silent fallback.
  assertStrict.throws(() => parseAiBackend('puku-api'), /Unknown AI_BACKEND/);
});

test('EMBED_BACKEND: inherits the chat backend only when it is lmstudio', () => {
  // Blank inherits: an LM Studio deployment was, before this setting
  // existed, embedding with LM Studio — so its vectors stay comparable.
  assertStrict.equal(parseEmbedBackend(undefined, 'lmstudio'), 'lmstudio');
  assertStrict.equal(parseEmbedBackend('', 'lmstudio'), 'lmstudio');
  assertStrict.equal(parseEmbedBackend(undefined, 'ollama'), 'ollama');
  assertStrict.equal(parseEmbedBackend(undefined, 'puku'), 'ollama');

  // An explicit value wins.
  assertStrict.equal(parseEmbedBackend('ollama', 'lmstudio'), 'ollama');
  assertStrict.equal(parseEmbedBackend('lmstudio', 'ollama'), 'lmstudio');

  // Puku is not an embedding option: no Puku embeddings endpoint has
  // been confirmed, and a vector from another model is not comparable.
  assertStrict.throws(() => parseEmbedBackend('puku', 'puku'), /Unknown EMBED_BACKEND/);
});

test('VISION_BACKEND: follows the chat backend when unset', () => {
  assertStrict.equal(parseVisionBackend(undefined, 'puku'), 'puku');
  assertStrict.equal(parseVisionBackend(undefined, 'ollama'), 'local');
  assertStrict.equal(parseVisionBackend(undefined, 'lmstudio'), 'local');
  // An explicit value wins — a Puku deployment can still read images
  // locally.
  assertStrict.equal(parseVisionBackend('local', 'puku'), 'local');
  assertStrict.throws(() => parseVisionBackend('moondream', 'puku'), /Unknown VISION_BACKEND/);
});
