import test, { afterEach, beforeEach } from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * A user's own AI key: it is stored encrypted, checked before it is saved,
 * and used for that user's requests and nobody else's.
 */
process.env.TRUSTCAL_COOKIE_SECRET = 'test-secret';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const keys = require('../server/ai/userKey') as typeof import('../server/ai/userKey');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ai } = require('../server/ai/ollama') as typeof import('../server/ai/ollama');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startHarness, harnessUser } = require('./helpers/httpHarness') as typeof import('./helpers/httpHarness');

const ALICE = '00000000-0000-4000-c000-00000000000a';
const BOB = '00000000-0000-4000-c000-00000000000b';
const KEY_A = 'alice-key-aaaaaaaaaaaaaaaa1111';
const KEY_B = 'bob-key-bbbbbbbbbbbbbbbbbb2222';

const realFetch = globalThis.fetch;
let google: Array<{ path: string; key: string; body: Record<string, unknown> }> = [];
/** Answers for Google by path. */
let answer: (path: string, key: string, body: Record<string, unknown>) => { status: number; body: unknown };

beforeEach(() => {
  google = [];
  answer = (path) =>
    path === '/models'
      ? { status: 200, body: { data: [{ id: 'models/gemini-3.6-flash' }, { id: 'models/gemini-3.5-flash-lite' }] } }
      : { status: 200, body: { choices: [{ message: { content: '{"ok": true}' } }] } };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://generativelanguage.googleapis.com/')) return realFetch(input, init);
    const path = url.split('/openai')[1];
    const key = String((init?.headers as Record<string, string>).Authorization).replace('Bearer ', '');
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    google.push({ path, key, body });
    const a = answer(path, key, body);
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.VERCEL;
});

const badKey = { status: 400, body: [{ error: { code: 400, message: 'Please pass a valid API key' } }] };

/** Runs `fn` as the given user, with both users' keys saved. */
async function asUser<T>(id: string, fn: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    keys.userAiScope({ user: { id } } as never, {} as never, () => void fn().then(resolve, reject));
  });
}

const savedKeys = {
  match: /FROM user_ai_keys/,
  rowsByUser: (userId: string) => {
    const key = { [ALICE]: KEY_A, [BOB]: KEY_B }[userId];
    return key
      ? [{ key_encrypted: keys.encryptKey(userId, key), key_hint: key.slice(-4), chat_model: 'gemini-3.6-flash' }]
      : [];
  },
};

test('a key is encrypted, and only readable for the user it belongs to', () => {
  const stored = keys.encryptKey(ALICE, KEY_A);
  assertStrict.ok(!Buffer.from(stored, 'base64').toString('latin1').includes(KEY_A));
  assertStrict.equal(keys.decryptKey(ALICE, stored), KEY_A);
  assertStrict.throws(() => keys.decryptKey(BOB, stored));
});

test('each user is answered with their own key, even at the same time', async () => {
  const h = await startHarness({ queries: [savedKeys] });
  try {
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => {
        const [id, name] = i % 2 ? [ALICE, 'alice'] : [BOB, 'bob'];
        return asUser(id, () => ai.generate([{ role: 'user', content: name }]));
      })
    );
    assertStrict.equal(google.length, 10);
    for (const call of google) {
      const [message] = call.body.messages as Array<{ content: string }>;
      assertStrict.equal(call.key, message.content === 'alice' ? KEY_A : KEY_B);
    }
  } finally {
    await h.close();
  }
});

test('saving checks the key, stores it encrypted, and never sends it back', async () => {
  let stored: unknown[] = [];
  const h = await startHarness({
    queries: [{ match: /INSERT INTO user_ai_keys/, rowsByUser: (_u, params) => ((stored = params), []) }],
  });
  h.setCaller(harnessUser(ALICE, 'student'));
  try {
    const res = await h.put('/api/ai-key', { key: `  ${KEY_A}\n` });
    assertStrict.equal(res.status, 200, JSON.stringify(res.body));
    assertStrict.ok(!JSON.stringify(res.body).includes(KEY_A));
    assertStrict.equal((res.body as { data: { hint: string } }).data.hint, '1111');
    assertStrict.ok(!JSON.stringify(stored).includes(KEY_A));
    assertStrict.equal(keys.decryptKey(ALICE, String(stored[1])), KEY_A);
    assertStrict.equal(stored[3], 'gemini-3.6-flash');
  } finally {
    await h.close();
  }
});

test('a model the key may not use is skipped for one it may', async () => {
  const usual = answer;
  answer = (path, key, body) =>
    body.model === 'gemini-3.6-flash' ? { status: 429, body: {} } : usual(path, key, body);
  assertStrict.equal(await keys.findWorkingModel(KEY_A), 'gemini-3.5-flash-lite');
});

test('a key Google refuses is not saved, and the reason is plain', async () => {
  answer = () => badKey;
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser(ALICE, 'student'));
  try {
    const res = await h.put('/api/ai-key', { key: KEY_A });
    assertStrict.equal(res.status, 400);
    assertStrict.match((res.body as { error: string }).error, /did not accept this key/);
    assertStrict.ok(!h.queries.some((q) => /INSERT INTO user_ai_keys/.test(q.text)));
  } finally {
    await h.close();
  }
});

test('a hosted copy with no key of any kind asks for one and calls nobody', async () => {
  process.env.VERCEL = '1';
  const h = await startHarness({ queries: [] });
  try {
    await assertStrict.rejects(
      asUser(ALICE, () => ai.generate([{ role: 'user', content: 'hi' }])),
      /Add your AI key in Settings/
    );
    assertStrict.equal(google.length, 0);
  } finally {
    await h.close();
  }
});

test('a used-up limit is explained', async () => {
  answer = () => ({ status: 429, body: {} });
  const h = await startHarness({ queries: [savedKeys] });
  try {
    await assertStrict.rejects(
      asUser(ALICE, async () => {
        for await (const _ of ai.generateStream([{ role: 'user', content: 'hi' }])) void _;
      }),
      /free limit/
    );
  } finally {
    await h.close();
  }
});

test('the key routes need a session', async () => {
  const h = await startHarness({ queries: [] });
  try {
    assertStrict.equal((await h.get('/api/ai-key')).status, 401);
    assertStrict.equal((await h.put('/api/ai-key', { key: KEY_A })).status, 401);
    assertStrict.equal((await h.delete('/api/ai-key')).status, 401);
  } finally {
    await h.close();
  }
});

test('documents processed before the key was added are still found', async () => {
  const { retrieveRelevantChunksForResources } =
    require('../server/chat/repository') as typeof import('../server/chat/repository');
  answer = () => ({ status: 200, body: { data: [{ index: 0, embedding: Array(768).fill(0.1) }] } });
  const chunk = (id: string, content: string) => ({
    id, resource_id: 'r', content, page_number: 1, section: null, page_label: null,
    source_start: null, source_end: null, seek_seconds: null, duration_seconds: null,
    embedding: Array(64).fill(0.1), embedding_dim: 64, embedding_model: 'lexical-hash-v1',
    guideline_region: null,
  });
  const h = await startHarness({
    queries: [
      savedKeys,
      { match: /FROM resource_chunks/, rows: [chunk('kidney', 'renal tubules reabsorb sodium'), chunk('heart', 'preload stretches the ventricle')] },
    ],
  });
  try {
    const found = await asUser(ALICE, () =>
      retrieveRelevantChunksForResources('ventricle preload', ALICE, ['r'], 2)
    );
    assertStrict.equal(found[0]?.chunk_id, 'heart');
  } finally {
    await h.close();
  }
});
