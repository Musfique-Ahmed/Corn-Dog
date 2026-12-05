import test from 'node:test';
import assertStrict from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { LMStudioProvider, LMStudioEmbeddingProvider } from '../server/ai/lmstudio';
import { AiError } from '../server/ai/errors';

/**
 * LM Studio — the second local model runtime.
 *
 * LM Studio exposes an **OpenAI-compatible** API: `/v1/chat/completions`,
 * `/v1/models` and `/v1/embeddings`. That shape differs from Ollama's
 * `/api/chat` in every way that matters to a client — the request body,
 * the response body, the streaming framing, the model-list shape — so
 * the client that speaks it needs its own tests.
 *
 * The properties pinned here:
 *
 *   1. A non-streaming chat call posts to `/chat/completions` and
 *      returns the assistant's content.
 *   2. The model identifier goes in the `model` field.
 *   3. A streaming call is framed as Server-Sent Events: `data:` lines
 *      carrying JSON, terminated by a `data: [DONE]` sentinel.
 *   4. **The `[DONE]` sentinel is not JSON** and must not be parsed as
 *      JSON. A client that tried would throw on every stream.
 *   5. The deltas are concatenated in order.
 *   6. The models list is read from `data[].id`.
 *   7. The embedding call posts the whole batch in one request, and the
 *      rows come back in the order the `index` field says, not in the
 *      order they arrived.
 *   8. The vector travels with the model that produced it.
 *   9. A non-2xx answer is a typed `AiError`, not a thrown string.
 *   10. An unreachable server is a typed `AiError` too.
 *   11. The `Authorization` header is sent only when a key is
 *      configured — a request carrying `Bearer ` with an empty token is
 *      rejected by servers that would otherwise accept it.
 *
 * The suite must not depend on LM Studio being installed, so the
 * runtime under test is a local HTTP server that speaks the same wire
 * shapes. It is bound to 127.0.0.1 on an ephemeral port.
 */

// ---------------------------------------------------------------------------
// A runtime that speaks LM Studio's shape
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
  /**
   * The requests to one endpoint, in order.
   *
   * The client resolves the model from `/models` before its first chat
   * call when no model is configured, so "the first request" is not
   * reliably "the chat request". Selecting by URL is what the tests
   * actually mean.
   */
  requestsTo: (suffix: string) => Array<{
    url: string;
    method: string;
    body: any;
    headers: http.IncomingHttpHeaders;
  }>;
  close: () => Promise<void>;
}

interface FakeRuntimeOptions {
  /** The chat completion body to answer a non-streaming call with. */
  chat?: unknown;
  /** The SSE lines to answer a streaming call with. */
  stream?: string[];
  /** The models body. */
  models?: unknown;
  /** The embeddings body. */
  embeddings?: unknown;
  /** The status to answer with, instead of 200. */
  status?: number;
  /** The body to answer with when a status is set. */
  errorBody?: string;
}

/**
 * Starts a server that answers LM Studio's endpoints.
 *
 * The handlers are deliberately dumb: they echo back what was asked and
 * answer with the fixture the test supplied. The client is the thing
 * under test; the server only has to be faithful to the wire format.
 */
async function startFakeRuntime(
  opts: FakeRuntimeOptions = {}
): Promise<FakeRuntime> {
  const requests: FakeRuntime['requests'] = [];
  const sockets = new Set<import('node:net').Socket>();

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
        method: req.method ?? '',
        body,
        headers: req.headers,
      });

      if (opts.status) {
        res.writeHead(opts.status, { 'Content-Type': 'application/json' });
        res.end(opts.errorBody ?? '{"error":"boom"}');
        return;
      }

      if (req.url?.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            opts.models ?? {
              object: 'list',
              data: [{ id: 'lmstudio-community/Qwen3-8B-GGUF' }],
            }
          )
        );
        return;
      }

      if (req.url?.endsWith('/embeddings')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(opts.embeddings ?? { data: [] }));
        return;
      }

      if (req.url?.endsWith('/chat/completions')) {
        // A streaming request is one that asks for it.
        if (body?.stream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
          });
          const lines = opts.stream ?? [
            'data: {"choices":[{"delta":{"content":"Hello"}}]}',
            'data: {"choices":[{"delta":{"content":" world"}}]}',
            'data: [DONE]',
          ];
          for (const line of lines) res.write(`${line}\n\n`);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            opts.chat ?? {
              choices: [{ message: { role: 'assistant', content: 'Hello' } }],
              usage: { prompt_tokens: 12, completion_tokens: 3 },
            }
          )
        );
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

  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  server.unref();
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    requestsTo: (suffix: string) => requests.filter((r) => r.url.endsWith(suffix)),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** Collects a stream into its text and its chunk list. */
async function drain(
  stream: AsyncGenerator<{ text: string; done: boolean }>
): Promise<{ text: string; chunks: Array<{ text: string; done: boolean }> }> {
  let text = '';
  const chunks: Array<{ text: string; done: boolean }> = [];
  for await (const chunk of stream) {
    text += chunk.text;
    chunks.push(chunk);
  }
  return { text, chunks };
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

test('a chat call posts to /chat/completions and returns the content', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    const out = await provider.generate(
      [{ role: 'user', content: 'Hi' }],
      { model: 'test-model' }
    );
    assertStrict.equal(out, 'Hello');
    const chats = rt.requestsTo('/chat/completions');
    assertStrict.equal(chats.length, 1);
    assertStrict.equal(chats[0].url, '/v1/chat/completions');
    assertStrict.equal(chats[0].method, 'POST');
  } finally {
    await rt.close();
  }
});

test('the model identifier is sent in the model field', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    await provider.generate([{ role: 'user', content: 'Hi' }], {
      model: 'lmstudio-community/Qwen3-8B-GGUF',
    });
    assertStrict.equal(
      rt.requestsTo('/chat/completions')[0].body.model,
      'lmstudio-community/Qwen3-8B-GGUF'
    );
  } finally {
    await rt.close();
  }
});

test('the messages travel in the OpenAI shape', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    await provider.generate([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
    ]);
    assertStrict.deepEqual(rt.requestsTo('/chat/completions')[0].body.messages, [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
    ]);
  } finally {
    await rt.close();
  }
});

test('a JSON request asks for a JSON response', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    await provider.generate([{ role: 'user', content: 'Hi' }], {
      format: 'json',
    });
    assertStrict.deepEqual(
      rt.requestsTo('/chat/completions')[0].body.response_format,
      { type: 'json_object' }
    );
  } finally {
    await rt.close();
  }
});

test('a non-JSON request does not carry a response_format', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    await provider.generate([{ role: 'user', content: 'Hi' }]);
    assertStrict.equal(
      rt.requestsTo('/chat/completions')[0].body.response_format,
      undefined,
      'a plain request carried a response_format'
    );
  } finally {
    await rt.close();
  }
});

// ---------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------

test('a stream yields the deltas in order', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    const { text } = await drain(
      provider.generateStream([{ role: 'user', content: 'Hi' }], {
        model: 'test-model',
      })
    );
    assertStrict.equal(text, 'Hello world');
  } finally {
    await rt.close();
  }
});

test('the [DONE] sentinel ends the stream and is not parsed as JSON', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    // The sentinel is the last line. A client that tried to JSON.parse
    // it would throw here rather than end the stream.
    const { chunks } = await drain(
      provider.generateStream([{ role: 'user', content: 'Hi' }], {
        model: 'test-model',
      })
    );
    assertStrict.equal(chunks.length, 2, 'the sentinel produced a chunk');
    assertStrict.equal(chunks[0].text, 'Hello');
    assertStrict.equal(chunks[1].text, ' world');
  } finally {
    await rt.close();
  }
});

test('a stream request asks for stream: true', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    await drain(
      provider.generateStream([{ role: 'user', content: 'Hi' }], {
        model: 'test-model',
      })
    );
    assertStrict.equal(rt.requestsTo('/chat/completions')[0].body.stream, true);
  } finally {
    await rt.close();
  }
});

test('a malformed data line is skipped rather than failing the stream', async () => {
  const rt = await startFakeRuntime({
    stream: [
      'data: {"choices":[{"delta":{"content":"Good"}}]}',
      'data: {not json',
      'data: {"choices":[{"delta":{"content":" tail"}}]}',
      'data: [DONE]',
    ],
  });
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    const { text } = await drain(
      provider.generateStream([{ role: 'user', content: 'Hi' }], {
        model: 'test-model',
      })
    );
    assertStrict.equal(text, 'Good tail');
  } finally {
    await rt.close();
  }
});

test('an event: line carries no payload and is ignored', async () => {
  const rt = await startFakeRuntime({
    stream: [
      'event: message',
      'data: {"choices":[{"delta":{"content":"Text"}}]}',
      'data: [DONE]',
    ],
  });
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    const { text } = await drain(
      provider.generateStream([{ role: 'user', content: 'Hi' }], {
        model: 'test-model',
      })
    );
    assertStrict.equal(text, 'Text');
  } finally {
    await rt.close();
  }
});

test('a stream that ends without the sentinel still yields its content', async () => {
  const rt = await startFakeRuntime({
    stream: ['data: {"choices":[{"delta":{"content":"Tail"}}]}'],
  });
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    const { text } = await drain(
      provider.generateStream([{ role: 'user', content: 'Hi' }], {
        model: 'test-model',
      })
    );
    assertStrict.equal(text, 'Tail');
  } finally {
    await rt.close();
  }
});

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

test('the models list is read from data[].id', async () => {
  const rt = await startFakeRuntime({
    models: {
      data: [{ id: 'model-a' }, { id: 'model-b' }, { id: '' }],
    },
  });
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    const models = await provider.listModels();
    assertStrict.deepEqual(models, ['model-a', 'model-b']);
  } finally {
    await rt.close();
  }
});

test('an unreachable models list is empty rather than an exception', async () => {
  const provider = new LMStudioProvider('http://127.0.0.1:1/v1', 1000);
  const models = await provider.listModels();
  assertStrict.deepEqual(models, []);
});

test('ping reports the runtime unreachable when it cannot be reached', async () => {
  const provider = new LMStudioProvider('http://127.0.0.1:1/v1', 1000);
  assertStrict.equal(await provider.ping(), false);
});

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------

test('a batch of texts is embedded in one request', async () => {
  const rt = await startFakeRuntime({
    embeddings: {
      data: [
        { index: 0, embedding: [0.1, 0.2] },
        { index: 1, embedding: [0.3, 0.4] },
      ],
    },
  });
  try {
    const provider = new LMStudioEmbeddingProvider(rt.baseUrl, 5000);
    const out = await provider.embedBatch(['first', 'second']);
    const calls = rt.requestsTo('/embeddings');
    assertStrict.equal(calls.length, 1, 'the batch was split');
    assertStrict.deepEqual(calls[0].body.input, ['first', 'second']);
    assertStrict.equal(out.length, 2);
    assertStrict.deepEqual(out[0].embedding, [0.1, 0.2]);
    assertStrict.equal(out[0].dim, 2);
  } finally {
    await rt.close();
  }
});

test('the embedding rows are ordered by their index, not by arrival', async () => {
  const rt = await startFakeRuntime({
    embeddings: {
      data: [
        { index: 1, embedding: [0.3, 0.4] },
        { index: 0, embedding: [0.1, 0.2] },
      ],
    },
  });
  try {
    const provider = new LMStudioEmbeddingProvider(rt.baseUrl, 5000);
    const out = await provider.embedBatch(['first', 'second']);
    // An embedding attached to the wrong chunk is worse than a missing
    // one: it silently attaches the wrong meaning to a passage.
    assertStrict.deepEqual(out[0].embedding, [0.1, 0.2]);
    assertStrict.deepEqual(out[1].embedding, [0.3, 0.4]);
  } finally {
    await rt.close();
  }
});

test('the vector travels with the model that produced it', async () => {
  const rt = await startFakeRuntime({
    embeddings: { data: [{ index: 0, embedding: [0.1, 0.2] }] },
  });
  try {
    const provider = new LMStudioEmbeddingProvider(rt.baseUrl, 5000);
    const out = await provider.embedText('some text');
    // A vector is only comparable with vectors from the same model, so
    // the model has to travel with it.
    assertStrict.ok(out.model.length > 0, 'the vector carries no model');
    assertStrict.equal(out.dim, 2);
  } finally {
    await rt.close();
  }
});

test('an empty batch is not sent to the runtime', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioEmbeddingProvider(rt.baseUrl, 5000);
    const out = await provider.embedBatch([]);
    assertStrict.deepEqual(out, []);
    assertStrict.equal(
      rt.requestsTo('/embeddings').length,
      0,
      'an empty batch was sent'
    );
  } finally {
    await rt.close();
  }
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

test('a non-2xx chat answer is a typed error', async () => {
  const rt = await startFakeRuntime({ status: 503, errorBody: 'overloaded' });
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000);
    await assertStrict.rejects(
      () => provider.generate([{ role: 'user', content: 'Hi' }], { model: 'm' }),
      (err: unknown) => {
        assertStrict.ok(err instanceof AiError, 'the failure was not an AiError');
        assertStrict.equal((err as AiError).code, 'http_error');
        assertStrict.equal((err as AiError).status, 503);
        return true;
      }
    );
  } finally {
    await rt.close();
  }
});

test('an unreachable runtime is a typed error, not a raw fetch failure', async () => {
  const provider = new LMStudioProvider('http://127.0.0.1:1/v1', 1000);
  await assertStrict.rejects(
    () => provider.generate([{ role: 'user', content: 'Hi' }], { model: 'm' }),
    (err: unknown) => {
      assertStrict.ok(err instanceof AiError, 'the failure was not an AiError');
      assertStrict.equal((err as AiError).code, 'unreachable');
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

test('no Authorization header is sent when no key is configured', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000, '');
    await provider.generate([{ role: 'user', content: 'Hi' }], { model: 'm' });
    assertStrict.equal(
      rt.requestsTo('/chat/completions')[0].headers.authorization,
      undefined,
      'an empty bearer token was sent'
    );
  } finally {
    await rt.close();
  }
});

test('the key is sent as a bearer token when one is configured', async () => {
  const rt = await startFakeRuntime();
  try {
    const provider = new LMStudioProvider(rt.baseUrl, 5000, 'secret-key');
    await provider.generate([{ role: 'user', content: 'Hi' }], { model: 'm' });
    assertStrict.equal(
      rt.requestsTo('/chat/completions')[0].headers.authorization,
      'Bearer secret-key'
    );
  } finally {
    await rt.close();
  }
});
