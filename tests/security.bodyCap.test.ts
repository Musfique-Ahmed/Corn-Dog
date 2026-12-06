import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * F2-T3 — the request body cap.
 *
 * A request body above the cap must be refused at the parser, before it
 * is buffered, and the server must keep serving afterwards.
 *
 * The cap and the upload allowance are separate: the upload path is
 * multipart and is governed by multer's own `fileSize` limit, so the
 * JSON cap must not reach it. That is the property the second half of
 * this file pins — a cap that refuses every upload would be a
 * regression dressed as a hardening.
 *
 * The pasted-text route is a third, separate allowance. It carries a
 * body the general cap would refuse, and it is judged by a cap of its
 * own that names both the size and the limit.
 */

import { startHarness, harnessUser, type Harness } from './helpers/httpHarness';
import { config } from '../server/config';

/**
 * Sets the body cap for the duration of a test.
 *
 * `config` is a plain object read when the app is assembled, so
 * overriding the property before the harness starts the app is enough.
 */
async function withBodyLimit(
  limitMb: number,
  fn: (h: Harness) => Promise<void>
): Promise<void> {
  const previous = config.bodyLimitMb;
  config.bodyLimitMb = limitMb;
  const h = await startHarness({ queries: [] });
  try {
    await fn(h);
  } finally {
    config.bodyLimitMb = previous;
    await h.close();
  }
}

/** A body of roughly `megabytes` MiB, as a JSON document. */
function bigBody(megabytes: number): string {
  // One large string field; the JSON encoding of it is what the parser
  // measures.
  const filler = 'x'.repeat(megabytes * 1024 * 1024);
  return JSON.stringify({ filler });
}

// ---------------------------------------------------------------------------

test('a request body above the cap is refused', async () => {
  await withBodyLimit(1, async (h) => {
    const res = await h.post('/api/auth/login', bigBody(3));
    assertStrict.equal(res.status, 413);
  });
});

test('the refusal names the body as too large, not a server fault', async () => {
  await withBodyLimit(1, async (h) => {
    const res = await h.post('/api/auth/login', bigBody(3));
    assertStrict.equal(res.status, 413);
    const body = res.body as { ok?: boolean; error?: string };
    assertStrict.equal(body.ok, false);
    assertStrict.equal(body.error, 'request body too large');
  });
});

test('the server keeps answering after an oversized body is refused', async () => {
  await withBodyLimit(1, async (h) => {
    const refused = await h.post('/api/auth/login', bigBody(3));
    assertStrict.equal(refused.status, 413);

    // A normal request afterwards still gets a real answer, not a 500
    // and not a hang.
    const afterwards = await h.get('/api/health');
    assertStrict.equal(afterwards.status, 200);
    const body = afterwards.body as { ok?: boolean };
    assertStrict.equal(body.ok !== undefined, true);
  });
});

test('a body within the cap is parsed and reaches the route', async () => {
  await withBodyLimit(1, async (h) => {
    // 256 KiB is well inside the cap. The route itself will refuse for
    // its own reasons — a missing email — but it must not be a 413,
    // which is what proves the parser let the body through.
    const small = JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(256 * 1024) });
    const res = await h.post('/api/auth/login', small);
    assertStrict.notEqual(res.status, 413);
  });
});

test('the cap applies to the urlencoded parser too', async () => {
  await withBodyLimit(1, async (h) => {
    const res = await h.request('POST', '/api/auth/login', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `filler=${'x'.repeat(3 * 1024 * 1024)}`,
    });
    assertStrict.equal(res.status, 413);
  });
});

test('a malformed body is a client error, not a server fault', async () => {
  await withBodyLimit(1, async (h) => {
    const res = await h.post('/api/auth/login', '{not json');
    assertStrict.equal(res.status, 400);
    const body = res.body as { error?: string };
    assertStrict.equal(body.error, 'malformed request body');
  });
});

// ---------------------------------------------------------------------------
// The upload path keeps its own allowance
// ---------------------------------------------------------------------------

test('the body cap does not reach the multipart upload path', async () => {
  // The cap is 1 MiB. The upload allowance is governed by multer's
  // `fileSize` limit, which is a separate, larger allowance. A JSON
  // body cap that also refused multipart bodies would break every
  // document upload.
  await withBodyLimit(1, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    // A multipart body larger than the JSON cap. The route may still
    // refuse it for its own reasons, but it must not be a 413 from the
    // JSON parser.
    const boundary = '----trustcalboundary';
    const payload = 'x'.repeat(2 * 1024 * 1024);
    const body =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="note.txt"\r\n` +
      `Content-Type: text/plain\r\n\r\n` +
      `${payload}\r\n` +
      `--${boundary}--\r\n`;

    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body,
    });
    assertStrict.notEqual(
      res.status,
      413,
      `the JSON body cap refused a multipart upload (status ${res.status})`
    );
  });
});

test('the configured cap is below the upload allowance', async () => {
  // The cap and the upload allowance must not collide. If someone
  // raises the upload allowance this assertion stays true; if they
  // lower the body cap below 1 MiB the config clamps it.
  assertStrict.ok(
    config.bodyLimitMb >= 1,
    `the body cap was ${config.bodyLimitMb} MiB, below the 1 MiB floor`
  );
  assertStrict.ok(
    config.storage.maxUploadMb > config.bodyLimitMb,
    `the upload allowance (${config.storage.maxUploadMb} MiB) is not above ` +
      `the body cap (${config.bodyLimitMb} MiB)`
  );
});

// ---------------------------------------------------------------------------
// The pasted-text allowance is scoped to its own route
// ---------------------------------------------------------------------------

test('the text allowance does not widen the general body cap', async () => {
  // The pasted-text endpoint carries its body as JSON, so it is
  // bounded by the parser's limit — and the general cap (2 MiB) is
  // sized for control bodies, so a large paste was refused by the
  // parser with a generic "request body too large" that named neither
  // the size nor the limit.
  //
  // The obvious fix — raising the global cap to the text allowance —
  // hands *every* endpoint the same allowance, so a 24 MB JSON body
  // posted to `/api/auth/login` would be buffered. The large limit
  // belongs to the one route that needs it.
  //
  // This assertion is on the *effective* cap: the general parser must
  // still refuse a body that is over `bodyLimitMb`, even though the
  // text allowance is far larger.
  await withBodyLimit(1, async (h) => {
    const res = await h.post('/api/auth/login', bigBody(3));
    assertStrict.equal(
      res.status,
      413,
      `the general body cap was widened by the text allowance (status ${res.status})`
    );
  });
});

test('the text allowance is scoped to the text route', async () => {
  // The general cap still applies to a resource route that is not the
  // text one. `/api/resources/url` carries a small JSON body, and it
  // must be refused at the general cap rather than at the text
  // allowance.
  await withBodyLimit(1, async (h) => {
    h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
    const res = await h.post('/api/resources/url', bigBody(3));
    assertStrict.equal(
      res.status,
      413,
      `the text allowance leaked onto another resource route (status ${res.status})`
    );
  });
});

test('a paste over the general cap reaches the text route', async () => {
  // The point of the route-scoped allowance: a paste bigger than the
  // general cap gets past the parser and is judged by the route's own
  // cap, which names the size and the limit. Without the route-scoped
  // parser this is a 413 from the parser with a generic message.
  const previous = config.storage.maxTextBytes;
  config.storage.maxTextBytes = 8 * 1024 * 1024;
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    // 3 MiB of content: over the general 2 MiB cap, under the text
    // allowance.
    const res = await h.post('/api/resources/text', {
      name: 'notes',
      content: 'x'.repeat(3 * 1024 * 1024),
    });
    const body = res.body as { error?: string };
    assertStrict.doesNotMatch(
      body.error ?? '',
      /request body too large/i,
      'the general parser refused a paste the text route would have accepted'
    );
  } finally {
    config.storage.maxTextBytes = previous;
    await h.close();
  }
});

test('a pasted text above the cap is refused with a 413', async () => {
  const previous = config.storage.maxTextBytes;
  // 4 KiB, so the test body is small.
  config.storage.maxTextBytes = 4096;
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.post('/api/resources/text', {
      name: 'notes',
      content: 'x'.repeat(8 * 1024),
    });
    assertStrict.equal(res.status, 413, JSON.stringify(res.body));
  } finally {
    config.storage.maxTextBytes = previous;
    await h.close();
  }
});

test('the refusal says how much was pasted and what the limit is', async () => {
  const previous = config.storage.maxTextBytes;
  config.storage.maxTextBytes = 4096;
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.post('/api/resources/text', {
      name: 'notes',
      content: 'x'.repeat(8 * 1024),
    });
    const body = res.body as { ok?: boolean; error?: string };
    assertStrict.equal(body.ok, false);
    assertStrict.match(
      body.error ?? '',
      /text too large/i,
      'the refusal did not name the text as too large'
    );
    assertStrict.match(
      body.error ?? '',
      /\d+/,
      'the refusal did not report a size'
    );
  } finally {
    config.storage.maxTextBytes = previous;
    await h.close();
  }
});

test('the text cap is measured on the content, not on the whole request', async () => {
  // A long title must not eat into the allowance. If the cap were
  // measured on the request, a modest paste with a long name would be
  // refused for the wrong reason.
  const previous = config.storage.maxTextBytes;
  config.storage.maxTextBytes = 64 * 1024;
  const h = await startHarness({
    queries: [
      {
        match: /INSERT INTO resources/i,
        rows: [
          {
            id: '00000000-0000-4000-b000-000000000001',
            user_id: '00000000-0000-4000-c000-000000000001',
            name: 'notes',
            type: 'text',
            subject: null,
            source_url: null,
            file_path: 'processed/text.txt',
            mime_type: 'text/plain',
            size: 10,
            status: 'uploading',
            metadata: {},
            guideline_region: null,
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
      },
      { match: /INSERT INTO analytics_events/i, rows: [] },
      { match: /UPDATE resources/i, rows: [] },
      { match: /FROM resources WHERE id = \$1 AND user_id = \$2/i, rows: [] },
      { match: /DELETE FROM resource_chunks/i, rows: [] },
      { match: /SELECT/i, rows: [] },
      { match: /DELETE/i, rows: [] },
      { match: /INSERT/i, rows: [] },
    ],
  });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.post('/api/resources/text', {
      name: 'n'.repeat(200),
      content: 'short',
    });
    assertStrict.notEqual(
      res.status,
      413,
      `a small paste was refused by the text cap (status ${res.status})`
    );
  } finally {
    config.storage.maxTextBytes = previous;
    await h.close();
  }
});

test('a paste within the cap is accepted', async () => {
  const previous = config.storage.maxTextBytes;
  config.storage.maxTextBytes = 64 * 1024;
  const h = await startHarness({
    queries: [
      {
        match: /INSERT INTO resources/i,
        rows: [
          {
            id: '00000000-0000-4000-b000-000000000001',
            user_id: '00000000-0000-4000-c000-000000000001',
            name: 'notes',
            type: 'text',
            subject: null,
            source_url: null,
            file_path: 'processed/text.txt',
            mime_type: 'text/plain',
            size: 5,
            status: 'uploading',
            metadata: {},
            guideline_region: null,
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
      },
      { match: /INSERT INTO analytics_events/i, rows: [] },
      { match: /UPDATE resources/i, rows: [] },
      { match: /FROM resources WHERE id = \$1 AND user_id = \$2/i, rows: [] },
      { match: /DELETE FROM resource_chunks/i, rows: [] },
      { match: /SELECT/i, rows: [] },
      { match: /DELETE/i, rows: [] },
      { match: /INSERT/i, rows: [] },
    ],
  });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.post('/api/resources/text', {
      name: 'notes',
      content: 'a short note',
    });
    assertStrict.equal(res.status, 200, JSON.stringify(res.body));
  } finally {
    config.storage.maxTextBytes = previous;
    await h.close();
  }
});

test('the configured text cap is at least a megabyte', async () => {
  // A cap below 1 MiB would refuse every legitimate paste, and a
  // misconfigured `MAX_TEXT_SIZE_MB=0` would refuse every paste at
  // all. The config clamps it.
  assertStrict.ok(
    config.storage.maxTextBytes >= 1024 * 1024,
    `the text cap was ${config.storage.maxTextBytes} bytes, below the 1 MiB floor`
  );
});

