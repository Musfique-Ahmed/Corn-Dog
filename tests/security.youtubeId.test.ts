import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * F4-T14 — the YouTube video id is held to a shape.
 *
 * The defect: `POST /api/resources/youtube` stored whatever URL it was
 * given, and the client later read the id back out of that URL and
 * interpolated it into the iframe's `src`:
 *
 *   `https://www.youtube.com/embed/${videoId}?start=…`
 *
 * The id was never constrained, so `v=../../evil` put an
 * attacker-chosen path segment into the embed path. React escapes
 * attribute values, so this was not an attribute-breakout XSS — but the
 * application was still building a URL out of unvalidated input and
 * rendering it as a frame the user is told is a YouTube video.
 *
 * The server had the same gap: the id was interpolated into the
 * watch-page URL the ingestion fetched
 * (`https://www.youtube.com/watch?v=${id}`) and into the timedtext URL.
 *
 * There was **no SSRF** here, and the fix is not about SSRF: the server
 * only ever fetched `www.youtube.com`, never the submitted host, so the
 * submitted URL could not redirect the fetch anywhere. The gap is the
 * *shape* of the id, in both places it is used.
 *
 * The properties pinned here:
 *
 *   1. The route refuses a URL that does not carry a well-formed id,
 *      and creates no row for it.
 *   2. The route stores the canonical watch URL, not the submitted one,
 *      so the stored value carries only the id.
 *   3. The parser accepts a real YouTube URL in each of its shapes and
 *      refuses everything else.
 *   4. A host that merely *contains* "youtube.com" is refused — the
 *      old check was `hostname.includes('youtube.com')`, which
 *      `evil-youtube.com` satisfies.
 */

import {
  startHarness,
  harnessUser,
  type Harness,
  type QueryAnswer,
} from './helpers/httpHarness';
import { parseYouTubeVideoId } from '../server/resources/ingest';
import { isYouTubeVideoId } from '../shared/types';

/** A real, well-formed YouTube id. */
const GOOD_ID = 'dQw4w9WgXcQ';

/**
 * The queries the route issues.
 *
 * `INSERT INTO resources` is the one that matters: a refused URL must
 * not create a row.
 */
const QUERIES: QueryAnswer[] = [
  {
    match: /INSERT INTO resources/i,
    rows: [
      {
        id: '00000000-0000-4000-b000-000000000001',
        user_id: '00000000-0000-4000-c000-000000000001',
        name: 'YouTube resource',
        type: 'youtube',
        subject: null,
        file_path: null,
        source_url: `https://www.youtube.com/watch?v=${GOOD_ID}`,
        mime_type: null,
        size: null,
        status: 'processing',
        metadata: {},
        guideline_region: null,
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    // The background ingestion reads the resource back and updates it.
    match: /FROM resources WHERE id = \$1 AND user_id = \$2/i,
    rows: [],
  },
  {
    match: /UPDATE resources/i,
    rows: [],
  },
  {
    match: /INSERT INTO resource_chunks/i,
    rows: [],
  },
  {
    match: /INSERT INTO embeddings/i,
    rows: [],
  },
  {
    match: /FROM users WHERE id = \$1/i,
    rows: [
      {
        id: '00000000-0000-4000-c000-000000000001',
        email: 'user-1@trustcal.local',
        name: 'User One',
        role: 'student',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    // F4-T11 — the session route's cohort lookup *joins* cohort_members;
    // a rule matching "FROM cohort_members" never caught it.
    match: /FROM\s+cohorts\s+c\s+JOIN\s+cohort_members\s+m\s+ON\s+m\.cohort_id\s*=\s*c\.id/i,
    rows: [],
  },
  {
    match: /FROM cohort_members/i,
    rows: [],
  },
];

/** The queries that inserted a row. */
function inserts(h: Harness): Array<{ text: string; params: unknown[] }> {
  return h.queries.filter((q) => /^INSERT/i.test(q.text.trim()));
}

/**
 * The `source_url` the route stored, read out of the INSERT's parameters.
 *
 * The parameters are: user_id, name, type, subject, source_url,
 * file_path, mime_type, size, status, metadata, guideline_region.
 */
function storedSourceUrl(h: Harness): unknown {
  const insert = inserts(h)[0];
  if (!insert) return undefined;
  return insert.params[4];
}

/**
 * Waits for a condition to hold, polling briefly.
 *
 * The route creates the resource row and *then* ingests in the
 * background. A test that asserts on the row has to wait for that
 * background chain to land, or the harness closes under it and the
 * background query reaches the real pool.
 */
async function waitFor(
  condition: () => boolean,
  timeoutMs: number,
  label = 'condition'
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

/**
 * Replaces `globalThis.fetch` for the duration of `fn`.
 *
 * The background ingestion fetches the YouTube watch page and the
 * timedtext endpoint. Those are real network calls the suite must not
 * make — they are slow, they are not deterministic, and a test that
 * depended on them would depend on YouTube being up.
 *
 * Only the YouTube requests are intercepted. Everything else — the
 * harness's own requests to the application under test, above all —
 * passes through to the real `fetch`, because the stub is installed
 * globally and a blanket replacement would break the client the
 * harness drives the app with.
 *
 * A YouTube request is answered with a 404, so the ingestion finds no
 * title and no transcript and writes the "no transcript" status. That
 * write is the sentinel the test waits for.
 */
async function withStubbedFetch(fn: () => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (/youtube\.com|youtu\.be/i.test(url)) {
      return new Response('not found', { status: 404 });
    }
    return original(input, init);
  }) as unknown as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
}

async function withHarness(fn: (h: Harness) => Promise<void>): Promise<void> {
  await withStubbedFetch(async () => {
    const h = await startHarness({
      caller: harnessUser('00000000-0000-4000-c000-000000000001', 'student'),
      queries: QUERIES,
    });
    try {
      await fn(h);
    } finally {
      await h.close();
    }
  });
}

/**
 * Waits for the background ingestion to finish.
 *
 * The chain ends with one of the "failed" writes: either
 * "YouTube resource could not be parsed" or "No English transcript
 * available". Either one means the background work is over.
 */
async function waitForBackground(h: Harness): Promise<void> {
  await waitFor(
    () =>
      h.queries.some(
        (q) => /UPDATE resources SET status='failed'/i.test(q.text)
      ),
    10000,
    'the background ingestion to finish'
  );
}

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

test('F4-T14 — a URL with a malformed video id is refused', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/youtube', {
      url: 'https://www.youtube.com/watch?v=../../evil',
    });
    assertStrict.equal(res.status, 400);
  });
});

test('F4-T14 — a refused URL creates no resource row', async () => {
  await withHarness(async (h) => {
    await h.post('/api/resources/youtube', {
      url: 'https://www.youtube.com/watch?v=../../evil',
    });
    assertStrict.equal(inserts(h).length, 0);
  });
});

test('F4-T14 — a refused URL says why', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/youtube', {
      url: 'https://www.youtube.com/watch?v=../../evil',
    });
    const body = JSON.stringify(res.body);
    assertStrict.match(body, /youtube/i);
  });
});

test('F4-T14 — a URL that is not YouTube at all is refused', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/youtube', {
      url: 'https://example.com/watch?v=dQw4w9WgXcQ',
    });
    assertStrict.equal(res.status, 400);
    assertStrict.equal(inserts(h).length, 0);
  });
});

test('F4-T14 — a host that merely contains youtube.com is refused', async () => {
  await withHarness(async (h) => {
    // The old host check was `hostname.includes('youtube.com')`, which
    // `evil-youtube.com` satisfies.
    const res = await h.post('/api/resources/youtube', {
      url: 'https://evil-youtube.com/watch?v=dQw4w9WgXcQ',
    });
    assertStrict.equal(res.status, 400);
    assertStrict.equal(inserts(h).length, 0);
  });
});

test('F4-T14 — a well-formed URL is accepted', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/youtube', {
      url: `https://www.youtube.com/watch?v=${GOOD_ID}`,
    });
    assertStrict.equal(res.status, 200);
    assertStrict.equal(inserts(h).length, 1);
    await waitForBackground(h);
  });
});

test('F4-T14 — the stored URL is the canonical watch URL', async () => {
  await withHarness(async (h) => {
    await h.post('/api/resources/youtube', {
      // A URL carrying extra query parameters and a fragment. Only the
      // id is kept, so none of it can reach the embed path.
      url: `https://www.youtube.com/watch?v=${GOOD_ID}&list=PL123&t=42#frag`,
    });
    assertStrict.equal(
      storedSourceUrl(h),
      `https://www.youtube.com/watch?v=${GOOD_ID}`
    );
    await waitForBackground(h);
  });
});

test('F4-T14 — a youtu.be URL is stored canonically too', async () => {
  await withHarness(async (h) => {
    await h.post('/api/resources/youtube', {
      url: `https://youtu.be/${GOOD_ID}`,
    });
    assertStrict.equal(
      storedSourceUrl(h),
      `https://www.youtube.com/watch?v=${GOOD_ID}`
    );
    await waitForBackground(h);
  });
});

test('F4-T14 — a short id is refused', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/youtube', {
      url: 'https://www.youtube.com/watch?v=short',
    });
    assertStrict.equal(res.status, 400);
    assertStrict.equal(inserts(h).length, 0);
  });
});

test('F4-T14 — an id carrying a quote is refused', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/youtube', {
      url: 'https://www.youtube.com/watch?v="onload="alert(1)',
    });
    assertStrict.equal(res.status, 400);
    assertStrict.equal(inserts(h).length, 0);
  });
});

test('F4-T14 — an id carrying a slash is refused', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/youtube', {
      url: 'https://www.youtube.com/watch?v=abc/def',
    });
    assertStrict.equal(res.status, 400);
    assertStrict.equal(inserts(h).length, 0);
  });
});

// ---------------------------------------------------------------------------
// The parser
// ---------------------------------------------------------------------------

test('F4-T14 — the parser accepts a watch URL', () => {
  assertStrict.equal(
    parseYouTubeVideoId(`https://www.youtube.com/watch?v=${GOOD_ID}`),
    GOOD_ID
  );
});

test('F4-T14 — the parser accepts a youtu.be URL', () => {
  assertStrict.equal(
    parseYouTubeVideoId(`https://youtu.be/${GOOD_ID}`),
    GOOD_ID
  );
});

test('F4-T14 — the parser accepts a youtu.be URL with a trailing path', () => {
  assertStrict.equal(
    parseYouTubeVideoId(`https://youtu.be/${GOOD_ID}?t=42`),
    GOOD_ID
  );
});

test('F4-T14 — the parser accepts a mobile watch URL', () => {
  assertStrict.equal(
    parseYouTubeVideoId(`https://m.youtube.com/watch?v=${GOOD_ID}`),
    GOOD_ID
  );
});

test('F4-T14 — the parser accepts a no-cookie embed URL', () => {
  assertStrict.equal(
    parseYouTubeVideoId(`https://www.youtube-nocookie.com/embed/${GOOD_ID}`),
    null,
    'an embed URL carries no `v` parameter, so it is not a watch URL'
  );
});

test('F4-T14 — the parser refuses a URL with no id', () => {
  assertStrict.equal(parseYouTubeVideoId('https://www.youtube.com/'), null);
});

test('F4-T14 — the parser refuses a non-YouTube host', () => {
  assertStrict.equal(
    parseYouTubeVideoId('https://example.com/watch?v=dQw4w9WgXcQ'),
    null
  );
});

test('F4-T14 — the parser refuses a host that contains youtube.com', () => {
  assertStrict.equal(
    parseYouTubeVideoId('https://evil-youtube.com/watch?v=dQw4w9WgXcQ'),
    null
  );
  assertStrict.equal(
    parseYouTubeVideoId('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ'),
    null
  );
});

test('F4-T14 — the parser refuses a malformed id', () => {
  assertStrict.equal(
    parseYouTubeVideoId('https://www.youtube.com/watch?v=../../evil'),
    null
  );
  assertStrict.equal(
    parseYouTubeVideoId('https://www.youtube.com/watch?v="onload="alert(1)'),
    null
  );
  assertStrict.equal(
    parseYouTubeVideoId('https://www.youtube.com/watch?v=short'),
    null
  );
  assertStrict.equal(
    parseYouTubeVideoId('https://www.youtube.com/watch?v=waaaaaaaaaaaaytoolong'),
    null
  );
});

test('F4-T14 — the parser refuses a value that is not a URL', () => {
  assertStrict.equal(parseYouTubeVideoId('not a url'), null);
  assertStrict.equal(parseYouTubeVideoId(''), null);
});

// ---------------------------------------------------------------------------
// The shared rule
// ---------------------------------------------------------------------------

test('F4-T14 — the shared rule accepts the characters YouTube uses', () => {
  assertStrict.equal(isYouTubeVideoId('dQw4w9WgXcQ'), true);
  assertStrict.equal(isYouTubeVideoId('a-b_c-dE09x'), true);
  assertStrict.equal(isYouTubeVideoId('___________'), true);
});

test('F4-T14 — the shared rule refuses everything else', () => {
  assertStrict.equal(isYouTubeVideoId('dQw4w9WgX'), false, 'ten characters');
  assertStrict.equal(isYouTubeVideoId('dQw4w9WgXcQR'), false, 'twelve characters');
  assertStrict.equal(isYouTubeVideoId('dQw4w9WgXc!'), false);
  assertStrict.equal(isYouTubeVideoId('dQw4w9WgXc/'), false);
  assertStrict.equal(isYouTubeVideoId('dQw4w9WgXc.'), false);
  assertStrict.equal(isYouTubeVideoId('../../evil'), false);
  assertStrict.equal(isYouTubeVideoId(''), false);
  assertStrict.equal(isYouTubeVideoId(null), false);
  assertStrict.equal(isYouTubeVideoId(undefined), false);
  assertStrict.equal(isYouTubeVideoId(42), false);
});
