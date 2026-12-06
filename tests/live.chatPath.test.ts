import test from 'node:test';
import assertStrict from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Express, Request } from 'express';

import { createApp } from '../server/app';
import { pool } from '../server/db/pool';
import {
  describeLiveDeployment,
  liveSkipReason,
  requireLivePreconditions,
} from './helpers/liveGate';

/**
 * L2 — the full HTTP path, against the **real** database and the
 * **real** model.
 *
 * **What this layer proves that L1 cannot.** L1 talks to the provider
 * directly. This file drives the *assembled Express application* over
 * in-process HTTP, so the whole request path is exercised: the router,
 * the session middleware, the chat repository's real SQL, the chat
 * service's event sequence, the NDJSON writer, and the persistence of
 * the assistant's reply.
 *
 * The hermetic harness (`tests/helpers/httpHarness.ts`) cannot be used
 * here: it **stubs the SQL** and **stubs `ai.ping`**, which is exactly
 * what this layer must not do. So this file builds its own harness —
 * the same `createApp` seam, but with the real pool and the real
 * runtime untouched. The hermetic harness is left byte-for-byte alone,
 * because ~70 test files depend on it.
 *
 * **What is asserted.**
 *
 *   1. `POST /api/chats` returns a chat id.
 *   2. `POST /api/chat/stream` answers NDJSON whose event order is
 *      `plan` → `retrieval` → `answer_start` → one or more
 *      `answer_delta` → `sources` → `confidence` → `done`.
 *   3. The answer text is non-empty — the deltas carry real content.
 *   4. **No `error` event appears in the stream.** A streamed failure
 *      is written as an `error` event and the client shows a partial
 *      answer; the stream would otherwise "succeed".
 *   5. The assistant's message was **persisted**: `GET
 *      /api/chats/:id/messages` contains the answer.
 *
 * **What is deliberately NOT asserted.** The *quality* of the retrieved
 * sources. This deployment has `EMBED_BACKEND=ollama` with no local
 * runtime installed, so retrieval falls back to the deterministic
 * lexical-hash vectors, and a chat with no attached resources has
 * nothing to retrieve. An empty retrieval set is a valid outcome here.
 * Asserting on grounding would make the test fail for a reason that has
 * nothing to do with the code under test — so what is asserted is
 * "the answer was produced and persisted", not "the answer was
 * well-grounded".
 */

/**
 * The deadline for the whole streaming turn.
 *
 * Generous, because a hosted completion over a slow link is not a
 * defect. There are no retries: a retry would mask a transient fault
 * behind a lucky second attempt.
 */
const LIVE_TIMEOUT_MS = 90_000;

/**
 * One NDJSON event from the stream.
 */
interface StreamEvent {
  type: string;
  data?: Record<string, unknown>;
}

/**
 * The shape of the chat the API returns.
 */
interface ChatRow {
  id: string;
  user_id: string;
  title: string;
  mode: string;
}

/**
 * The shape of a stored message.
 */
interface MessageRow {
  id: string;
  chat_id: string;
  role: string;
  content: string;
  created_at: string;
}

/**
 * The live harness.
 *
 * The session is resolved through the `resolveCaller` seam — the one
 * thing that would otherwise need a live session cookie — while the
 * database and the model runtime are the real ones.
 */
interface LiveHarness {
  baseUrl: string;
  post<T>(path: string, body: unknown): Promise<{ status: number; body: T }>;
  get<T>(path: string): Promise<{ status: number; body: T }>;
  /** The raw NDJSON body of a streaming POST, with its status. */
  postStream(path: string, body: unknown): Promise<{ status: number; text: string }>;
  close(): Promise<void>;
}

/**
 * The caller the live harness authenticates as.
 *
 * The user must exist in the real database: the chat row carries a
 * foreign key to `users`, and the chat service reads the caller's
 * preferences and practicing area. The default dev user is the one
 * the deployment itself uses, so it is resolved the same way the
 * server resolves it.
 */
async function resolveLiveUser(): Promise<{ id: string; email: string; name: string; role: string }> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { getCurrentUser } = require('../server/users/repository') as typeof import('../server/users/repository');
  const user = await getCurrentUser();
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role ?? 'student',
  };
}

/**
 * Starts the assembled application on an ephemeral port, with the real
 * database and the real model runtime.
 */
async function startLiveHarness(
  caller: { id: string; email: string; name: string; role: string }
): Promise<LiveHarness> {
  const app: Express = createApp({
    resolveCaller: async (_req: Request) => caller,
    serveClient: false,
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  /**
   * The headers a browser would send.
   *
   * The application refuses a state-changing request that arrives with a
   * foreign `Origin` (F2-T5), and the deployment runs with
   * `NODE_ENV=production`, so a request with neither an `Origin` nor a
   * `Referer` header is refused as well. A test client is not a browser,
   * but it has to look like one to reach the routes under test.
   *
   * The origin is the harness's own address -- the request's own origin --
   * so the same-origin branch of the guard accepts it. The harness
   * listens on an ephemeral port, so the value cannot be hard-coded.
   */
  const browserHeaders = (): Record<string, string> => ({ Origin: base });

  async function request<T>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...browserHeaders(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { status: res.status, body: parsed as T };
  }

  return {
    baseUrl: base,
    post: (path, body) => request('POST', path, body),
    get: (path) => request('GET', path),
    async postStream(path, body) {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { ...browserHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, text };
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Parses an NDJSON body into its events.
 *
 * A line that does not parse is kept as a marker rather than dropped:
 * a malformed line would otherwise silently shorten the event list and
 * the order assertion would pass over a body the client could not read.
 */
function parseNdjson(text: string): { events: StreamEvent[]; unparsed: string[] } {
  const events: StreamEvent[] = [];
  const unparsed: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed) as StreamEvent);
    } catch {
      unparsed.push(trimmed);
    }
  }
  return { events, unparsed };
}

test('L2 live: a chat turn streams an ordered answer and persists it', async (t) => {
  const skip = liveSkipReason();
  if (skip) {
    t.skip(skip);
    return;
  }
  requireLivePreconditions();

  t.diagnostic(`live deployment: ${describeLiveDeployment()}`);

  const caller = await resolveLiveUser();
  const harness = await startLiveHarness(caller);

  let chatId: string | null = null;
  try {
    // 1. Create the chat through the API.
    const created = await harness.post<{ ok: boolean; data: ChatRow }>('/api/chats', {
      title: 'live suite probe',
      mode: 'study',
    });
    assertStrict.equal(
      created.status,
      200,
      `POST /api/chats did not succeed: ${JSON.stringify(created.body).slice(0, 300)}`
    );
    assertStrict.equal(created.body.ok, true, 'POST /api/chats did not answer ok:true');
    chatId = created.body.data?.id;
    assertStrict.ok(
      typeof chatId === 'string' && chatId.length > 0,
      'POST /api/chats returned no chat id'
    );

    // 2. Run the turn and read the NDJSON stream.
    const streamed = await harness.postStream('/api/chat/stream', {
      chat_id: chatId,
      message:
        'In one or two sentences, say what this application is and what it is for.',
    });
    assertStrict.equal(
      streamed.status,
      200,
      `POST /api/chat/stream did not answer 200: ${streamed.status} ${streamed.text.slice(0, 300)}`
    );

    const { events, unparsed } = parseNdjson(streamed.text);
    assertStrict.deepEqual(
      unparsed,
      [],
      `the NDJSON body had lines that are not JSON objects: ${unparsed.join(' | ').slice(0, 300)}`
    );

    // 4. No `error` event. A streamed failure is written as an `error`
    //    event *after* whatever the service managed to produce, so a
    //    stream that carries one looks like a partial success.
    const errors = events.filter((e) => e.type === 'error');
    assertStrict.deepEqual(
      errors.map((e) => String(e.data?.message ?? '')),
      [],
      'the stream carried an error event'
    );

    // 2b. The event order.
    const order = events.map((e) => e.type);
    const expected: string[] = [
      'plan',
      'retrieval',
      'answer_start',
      'answer_delta',
      'sources',
      'confidence',
      'done',
    ];
    // The deltas are collapsed to one entry: there may be many, and
    // there must be at least one.
    const collapsed: string[] = [];
    for (const type of order) {
      if (type === 'answer_delta') {
        if (collapsed[collapsed.length - 1] !== 'answer_delta') collapsed.push('answer_delta');
        continue;
      }
      collapsed.push(type);
    }
    assertStrict.deepEqual(
      collapsed,
      expected,
      `the NDJSON event order was wrong.\n  expected: ${expected.join(' → ')}\n  actual:   ${order.join(' → ')}`
    );

    // 3. The answer text is non-empty.
    const answer = events
      .filter((e) => e.type === 'answer_delta')
      .map((e) => String(e.data?.text ?? ''))
      .join('');
    assertStrict.ok(
      answer.trim().length > 0,
      'the stream carried no answer text — the deltas were empty'
    );
    t.diagnostic(`live answer (${answer.length} chars): ${answer.slice(0, 160)}`);

    // 5. The answer was persisted.
    const stored = await harness.get<{ ok: boolean; data: MessageRow[] }>(
      `/api/chats/${chatId}/messages`
    );
    assertStrict.equal(
      stored.status,
      200,
      `GET /api/chats/:id/messages did not succeed: ${stored.status}`
    );
    const assistant = (stored.body.data ?? []).filter((m) => m.role === 'assistant');
    assertStrict.ok(
      assistant.length > 0,
      'the assistant message was not persisted'
    );
    const persisted = assistant[assistant.length - 1].content ?? '';
    assertStrict.ok(
      persisted.trim().length > 0,
      'the persisted assistant message was empty'
    );
    assertStrict.equal(
      persisted.trim(),
      answer.trim(),
      'the persisted answer differs from the streamed answer — the stream and the ' +
        'stored reply disagree'
    );
  } finally {
    // Clean up so repeated runs do not pile up junk chats in the dev
    // database. The chat row cascades to its messages.
    if (chatId) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { deleteChat } = require('../server/chat/repository') as typeof import('../server/chat/repository');
        await deleteChat(chatId, caller.id);
      } catch {
        // A failed cleanup must not mask the test's own outcome.
      }
    }
    await harness.close();
  }

  // The pool is released so the test process exits. A `pg` pool keeps its
  // idle clients alive, and `node --test` waits for the event loop to
  // drain -- without this the run hangs at the end instead of reporting.
  await pool.end();
});
