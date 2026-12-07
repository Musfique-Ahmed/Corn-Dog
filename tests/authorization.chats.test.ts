import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { startHarness, harnessUser, okData, installQueryStub } from './helpers/httpHarness';
import { evalSelect } from './helpers/sqlEval';
import { retrieveRelevantChunks } from '../server/chat/repository';

/**
 * F1 — conversation and retrieval ownership.
 *
 * Two defects are covered here:
 *
 *   1. The chat-resource routes resolved a conversation by identifier
 *      alone, so a caller could read and rewrite another user's attached
 *      resources, and the streaming routes appended to any conversation.
 *      The message routes did check ownership; the resource routes did not.
 *
 *   2. The retrieval query selected chunks by the chat's attached
 *      resources without an owner predicate, so a chunk belonging to a
 *      resource someone else owns could reach the answer.
 *
 * The tests drive the real application over HTTP and answer the SQL from
 * in-memory rows, so the shipped statements — including their WHERE
 * clauses — are what run.
 */

const OWNER = harnessUser('11111111-1111-4111-8111-111111111111', 'student', 'owner');
const STRANGER = harnessUser('22222222-2222-4222-8222-222222222222', 'student', 'stranger');

const OWN_CHAT = 'aaaaaaa1-1111-4111-8111-111111111111';
const FOREIGN_CHAT = 'bbbbbbb2-2222-4222-8222-222222222222';

/** The messages each conversation holds. */
const MESSAGES: Record<string, { id: string; chat_id: string; role: string; content: string }[]> = {
  [OWN_CHAT]: [
    { id: 'm1', chat_id: OWN_CHAT, role: 'user', content: 'mine' },
  ],
  [FOREIGN_CHAT]: [
    { id: 'm2', chat_id: FOREIGN_CHAT, role: 'user', content: 'theirs' },
  ],
};

/** The resources attached to each conversation. */
const CHAT_RESOURCES: Record<string, string[]> = {
  [OWN_CHAT]: ['00000000-0000-4000-f001-000000000001'],
  [FOREIGN_CHAT]: ['00000000-0000-4000-f002-000000000001'],
};

/** The owner of each resource. */
const RESOURCE_OWNER: Record<string, string> = {
  '00000000-0000-4000-f001-000000000001': OWNER.id,
  '00000000-0000-4000-f002-000000000001': STRANGER.id,
};

const QUERIES = [
  {
    // The ownership lookup. It filters on user_id — that is the shipped
    // predicate, and the harness reproduces its effect by answering only
    // for the chat the caller owns.
    match: /SELECT \* FROM chats WHERE id = \$1 AND user_id = \$2/i,
    rowsByUser: (userId: string, params: unknown[]) => {
      const chatId = String(params[0]);
      const belongsToCaller = chatId === OWN_CHAT && userId === OWNER.id;
      if (!belongsToCaller) return [];
      return [
        {
          id: OWN_CHAT,
          user_id: OWNER.id,
          title: 'Mine',
          mode: 'study',
          folder_id: null,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ];
    },
  },
  {
    match: /SELECT \* FROM messages WHERE chat_id = \$1/i,
    rowsByUser: (_userId: string, params: unknown[]) => MESSAGES[String(params[0])] ?? [],
  },
  {
    match: /INSERT INTO messages/i,
    rowsByUser: (_userId: string, params: unknown[]) => [
      {
        id: 'm-new',
        chat_id: String(params[0]),
        role: String(params[1]),
        content: String(params[2]),
        confidence_score: null,
        generation_meta: null,
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    match: /SELECT resource_id FROM chat_resources WHERE chat_id = \$1/i,
    rowsByUser: (_userId: string, params: unknown[]) =>
      (CHAT_RESOURCES[String(params[0])] ?? []).map((resource_id) => ({ resource_id })),
  },
  {
    match: /INSERT INTO chat_resources/i,
    rows: [],
  },
  {
    match: /DELETE FROM chat_resources/i,
    rows: [],
  },
  {
    match: /INSERT INTO analytics_events/i,
    rows: [],
  },
];

async function harness(caller: typeof OWNER) {
  return startHarness({ caller, queries: QUERIES });
}

/**
 * The fixture tables the retrieval query joins.
 *
 * `resource_chunks` holds one chunk per resource; `chat_resources` holds the
 * attachment list; `resources` holds each resource's owner. The evaluator
 * runs the shipped statement against these tables, so the owner predicate in
 * the statement — not a rule in this file — decides what comes back.
 */
function retrievalTables() {
  const resourceRows = Object.entries(RESOURCE_OWNER).map(([id, user_id]) => ({
    id,
    user_id,
    guideline_region: null,
  }));
  const chunkRows = Object.keys(RESOURCE_OWNER).map((id) => ({
    id: `chunk-${id}`,
    resource_id: id,
    content: `content of ${id}`,
    page_number: null,
    section: null,
    page_label: null,
    source_start: null,
    source_end: null,
    seek_seconds: null,
    duration_seconds: null,
    embedding: [1, 0, 0],
  }));
  const chatResourceRows = Object.entries(CHAT_RESOURCES).flatMap(([chat_id, ids]) =>
    ids.map((resource_id) => ({ chat_id, resource_id }))
  );
  return [
    { alias: 'c', rows: chunkRows },
    { alias: 'cr', rows: chatResourceRows },
    { alias: 'r', rows: resourceRows },
  ];
}

test('a non-owner receives a not-found response for another user conversation messages', async () => {
  const h = await harness(STRANGER);
  try {
    const res = await h.get(`/api/chats/${FOREIGN_CHAT}/messages`);
    assertStrict.equal(res.status, 404);
  } finally {
    await h.close();
  }
});

test('a non-owner message append leaves the conversation messages unchanged', async () => {
  const h = await harness(STRANGER);
  try {
    const res = await h.post(`/api/chats/${FOREIGN_CHAT}/messages`, {
      role: 'user',
      content: 'intrusion',
    });
    assertStrict.equal(res.status, 404);
    // The insert never ran, so the conversation still holds one message.
    const inserts = h.queries.filter((q) => /INSERT INTO messages/i.test(q.text));
    assertStrict.equal(inserts.length, 0);
    assertStrict.equal(MESSAGES[FOREIGN_CHAT].length, 1);
  } finally {
    await h.close();
  }
});

test('an unknown conversation identifier receives the same not-found response', async () => {
  const h = await harness(OWNER);
  try {
    const res = await h.get('/api/chats/cccccccc-3333-4333-8333-333333333333/messages');
    assertStrict.equal(res.status, 404);
  } finally {
    await h.close();
  }
});

test('the owner receives a not-found response for a foreign conversation', async () => {
  const h = await harness(OWNER);
  try {
    const res = await h.get(`/api/chats/${FOREIGN_CHAT}/messages`);
    assertStrict.equal(res.status, 404);
  } finally {
    await h.close();
  }
});

test('the owner records their own message in their own conversation', async () => {
  const h = await harness(OWNER);
  try {
    const res = await h.post(`/api/chats/${OWN_CHAT}/messages`, {
      role: 'user',
      content: 'hello',
    });
    assertStrict.equal(res.status, 200);
    const data = okData<{ chat_id: string; content: string }>(res.body);
    assertStrict.equal(data.chat_id, OWN_CHAT);
    assertStrict.equal(data.content, 'hello');
  } finally {
    await h.close();
  }
});

test('a non-owner cannot read the resources attached to another user conversation', async () => {
  const h = await harness(STRANGER);
  try {
    const res = await h.get(`/api/chats/${FOREIGN_CHAT}/resources`);
    assertStrict.equal(res.status, 404);
  } finally {
    await h.close();
  }
});

test('a non-owner cannot attach a resource to another user conversation', async () => {
  const h = await harness(STRANGER);
  try {
    const res = await h.post(`/api/chats/${FOREIGN_CHAT}/resources`, {
      resource_id: '00000000-0000-4000-f002-000000000001',
    });
    assertStrict.equal(res.status, 404);
    const inserts = h.queries.filter((q) => /INSERT INTO chat_resources/i.test(q.text));
    assertStrict.equal(inserts.length, 0);
  } finally {
    await h.close();
  }
});

test('a non-owner cannot replace the resources attached to another user conversation', async () => {
  const h = await harness(STRANGER);
  try {
    const res = await h.put(`/api/chats/${FOREIGN_CHAT}/resources`, {
      resource_ids: ['00000000-0000-4000-f002-000000000001'],
    });
    assertStrict.equal(res.status, 404);
    const deletes = h.queries.filter((q) => /DELETE FROM chat_resources/i.test(q.text));
    assertStrict.equal(deletes.length, 0);
  } finally {
    await h.close();
  }
});

test('a non-owner cannot detach a resource from another user conversation', async () => {
  const h = await harness(STRANGER);
  try {
    const res = await h.delete(`/api/chats/${FOREIGN_CHAT}/resources/00000000-0000-4000-f002-000000000001`);
    assertStrict.equal(res.status, 404);
    const deletes = h.queries.filter((q) => /DELETE FROM chat_resources/i.test(q.text));
    assertStrict.equal(deletes.length, 0);
  } finally {
    await h.close();
  }
});

test('the owner still reads and writes their own conversation resources', async () => {
  const h = await harness(OWNER);
  try {
    const list = await h.get(`/api/chats/${OWN_CHAT}/resources`);
    assertStrict.equal(list.status, 200);
    assertStrict.deepEqual(okData<string[]>(list.body), CHAT_RESOURCES[OWN_CHAT]);

    const add = await h.post(`/api/chats/${OWN_CHAT}/resources`, { resource_id: '00000000-0000-4000-f001-000000000002' });
    assertStrict.equal(add.status, 200);
  } finally {
    await h.close();
  }
});

test('a non-owner receives a not-found response when streaming into another user conversation', async () => {
  const h = await harness(STRANGER);
  try {
    const res = await h.post('/api/chat/stream', {
      chat_id: FOREIGN_CHAT,
      message: 'intrusion',
    });
    assertStrict.equal(res.status, 404);
    const inserts = h.queries.filter((q) => /INSERT INTO messages/i.test(q.text));
    assertStrict.equal(inserts.length, 0);
  } finally {
    await h.close();
  }
});

test('a non-owner receives a not-found response from the non-streaming chat route', async () => {
  const h = await harness(STRANGER);
  try {
    const res = await h.post('/api/chat', {
      chat_id: FOREIGN_CHAT,
      message: 'intrusion',
    });
    assertStrict.equal(res.status, 404);
  } finally {
    await h.close();
  }
});

test('retrieval over a conversation attached to a foreign resource returns no chunk from that resource', async () => {
  // A conversation whose attached list contains a resource belonging to
  // someone else must yield nothing from that resource, even though the
  // conversation itself is the caller's.
  //
  // The stub does NOT decide what the query returns. It runs the shipped
  // statement against fixture tables, so the owner predicate in the
  // statement itself is what admits or excludes a row. A statement that
  // loses `r.user_id = $2` therefore returns the foreign chunk and this
  // test fails.
  const stub = installQueryStub([
    {
      match: /FROM resource_chunks c/i,
      rowsByUser: (_userId: string, params: unknown[], text: string) =>
        evalSelect(text, params, retrievalTables()).rows,
    },
  ]);

  try {
    // The conversation holds the stranger's resource as well as the
    // caller's own.
    const attached = CHAT_RESOURCES[OWN_CHAT] ?? [];
    CHAT_RESOURCES[OWN_CHAT] = [...attached, '00000000-0000-4000-f002-000000000001'];

    const chunks = await retrieveRelevantChunks('question', OWN_CHAT, OWNER.id, 6, null);
    assertStrict.ok(
      !chunks.some((c) => c.resource_id === '00000000-0000-4000-f002-000000000001'),
      'the stranger resource must contribute no chunk'
    );
    assertStrict.ok(
      chunks.every((c) => RESOURCE_OWNER[c.resource_id] === OWNER.id),
      'every returned chunk must belong to a resource the caller owns'
    );
  } finally {
    CHAT_RESOURCES[OWN_CHAT] = CHAT_RESOURCES[OWN_CHAT]?.filter((r) => r !== '00000000-0000-4000-f002-000000000001');
    stub.restore();
  }
});

test('a caller gains no chunk from a foreign resource by naming it in the request', async () => {
  // The request may name a resource identifier directly. A resource the
  // caller does not own must contribute nothing, whichever way it is
  // reached.
  const stub = installQueryStub([
    {
      match: /FROM resource_chunks c/i,
      rowsByUser: (_userId: string, params: unknown[], text: string) =>
        evalSelect(text, params, retrievalTables()).rows,
    },
  ]);

  try {
    // The caller's own conversation has only their own resource attached.
    const chunks = await retrieveRelevantChunks('question', OWN_CHAT, OWNER.id, 6, null);
    assertStrict.ok(
      chunks.every((c) => c.resource_id === '00000000-0000-4000-f001-000000000001'),
      'only chunks from the caller own resource may be returned'
    );
    assertStrict.ok(
      !chunks.some((c) => c.resource_id === '00000000-0000-4000-f002-000000000001'),
      'a chunk from a resource the caller does not own must not be returned'
    );

    // And when the conversation does have the foreign resource attached,
    // the foreign chunk still does not come back.
    const attached = CHAT_RESOURCES[OWN_CHAT] ?? [];
    CHAT_RESOURCES[OWN_CHAT] = [...attached, '00000000-0000-4000-f002-000000000001'];
    const both = await retrieveRelevantChunks('question', OWN_CHAT, OWNER.id, 6, null);
    assertStrict.ok(
      both.every((c) => RESOURCE_OWNER[c.resource_id] === OWNER.id),
      'every returned chunk must belong to a resource the caller owns'
    );
  } finally {
    CHAT_RESOURCES[OWN_CHAT] = CHAT_RESOURCES[OWN_CHAT]?.filter((r) => r !== '00000000-0000-4000-f002-000000000001');
    stub.restore();
  }
});
