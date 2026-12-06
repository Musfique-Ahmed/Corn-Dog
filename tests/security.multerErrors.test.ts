import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * F2-T14 — a refused upload is a client error, not a server fault.
 *
 * Multer raises a `MulterError` when it refuses an upload: the file
 * was larger than the allowance, too many files were sent, or the
 * field name was not the one the route expects. Every one of those is
 * the *caller's* mistake.
 *
 * The error handler used to map only `HttpError`, the two body-parser
 * failures, and then fell through to the generic branch — which
 * answered **500 Internal Server Error** and told the caller the
 * server broke. A user who uploaded a 60 MB file against a 50 MB
 * allowance was told the server had a fault, and no upload in the
 * application could produce a 413 that named the limit.
 *
 * The assertions here are on the status code, because that is the
 * thing the caller acts on: a 413 says "your file is too large", a
 * 500 says "the server is broken", and the two send the user to
 * completely different places.
 *
 * **The allowance is set before the modules load.** The multer
 * instance reads `config.storage.maxUploadMb` once, when the router
 * module is first imported, and the config reads the environment once,
 * when *it* is first imported. So the environment variable has to be
 * in place before the first `require` of either — which is why this
 * file uses `require` rather than `import`, and why it does the
 * `require` at the top rather than inside a test. An `import` is
 * hoisted above every statement, so the variable would be set too late.
 *
 * **The storage root is per-file for the same reason.** The test
 * below asserts that a refused upload left *no* file on disk, by
 * snapshotting `uploads/` before and after. That snapshot is only
 * meaningful if nothing else writes to the directory in between — and
 * `node --test` runs the test files **concurrently**, in separate
 * processes, all sharing the same `data/` directory. Another file's
 * fixture (a file it wrote and had not yet deleted) appeared in the
 * "after" listing and the assertion failed, with an error naming a
 * file this test had never heard of. The failure was a race between
 * test files, not a defect in the upload path.
 *
 * Giving this file its own storage root removes the sharing: the
 * snapshot is of a directory only this process writes to.
 */

/**
 * The allowance the tests run against.
 *
 * One megabyte is small enough that the test body stays small, and
 * large enough that a legitimate upload still fits.
 */
const TEST_UPLOAD_MB = 1;

/**
 * This file's own storage root.
 *
 * Set before anything is imported, for the same reason the allowance
 * is: the config reads the environment once, when it is first
 * imported.
 */
const TEST_STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-multer-'));

// Set before anything is imported. The `require` calls below are the
// first thing that touches the config module.
process.env.MAX_UPLOAD_SIZE_MB = String(TEST_UPLOAD_MB);
process.env.STORAGE_PATH = TEST_STORAGE_ROOT;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { config } = require('../server/config') as typeof import('../server/config');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startHarness, harnessUser } = require('./helpers/httpHarness') as typeof import('./helpers/httpHarness');

// The config really did pick the environment up. If it did not, the
// multer instance below is holding a 50 MB allowance and every
// "refused" upload in this file would sail through — which is exactly
// the failure mode this suite exists to catch, so it is asserted
// rather than assumed.
assertStrict.equal(
  config.storage.maxUploadMb,
  TEST_UPLOAD_MB,
  'the upload allowance was not read from the environment'
);

/** A multipart body carrying one file part of `bytes` length. */
function multipart(filename: string, bytes: number): {
  body: string;
  contentType: string;
} {
  const boundary = '----trustcalmulterboundary';
  const head =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: application/pdf\r\n\r\n`;
  const tail = `\r\n--${boundary}--\r\n`;
  return {
    body: head + 'x'.repeat(bytes) + tail,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

// ---------------------------------------------------------------------------

test('an upload above the size allowance is refused with 413', async () => {
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const { body, contentType } = multipart('paper.pdf', 2 * 1024 * 1024);
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.equal(
      res.status,
      413,
      `an oversized upload was not refused with 413 (status ${res.status}: ${JSON.stringify(res.body)})`
    );
  } finally {
    await h.close();
  }
});

test('the refusal names the file as too large and states the limit', async () => {
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const { body, contentType } = multipart('paper.pdf', 2 * 1024 * 1024);
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    const parsed = res.body as { ok?: boolean; error?: string };
    assertStrict.equal(parsed.ok, false);
    assertStrict.match(
      parsed.error ?? '',
      /file too large/i,
      'the refusal did not name the file as too large'
    );
    assertStrict.match(
      parsed.error ?? '',
      /1 MB/,
      'the refusal did not state the allowance'
    );
  } finally {
    await h.close();
  }
});

test('the refusal does not report a server fault', async () => {
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const { body, contentType } = multipart('paper.pdf', 2 * 1024 * 1024);
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.notEqual(res.status, 500, 'an oversized upload was reported as a server fault');
    const parsed = res.body as { error?: string };
    assertStrict.doesNotMatch(
      parsed.error ?? '',
      /went wrong on our side/i,
      'the refusal used the generic server-fault message'
    );
  } finally {
    await h.close();
  }
});

test('an upload with an unexpected field name is a client error', async () => {
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const boundary = '----trustcalunexpectedfield';
    const body =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="document"; filename="paper.pdf"\r\n` +
      `Content-Type: application/pdf\r\n\r\n` +
      'x'.repeat(64) +
      `\r\n--${boundary}--\r\n`;
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body,
    });
    assertStrict.ok(
      res.status >= 400 && res.status < 500,
      `an upload with the wrong field name was not a client error (status ${res.status})`
    );
    assertStrict.notEqual(res.status, 500, 'the wrong field name was reported as a server fault');
  } finally {
    await h.close();
  }
});

test('the server keeps answering after an upload is refused', async () => {
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const { body, contentType } = multipart('paper.pdf', 2 * 1024 * 1024);
    const refused = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.equal(refused.status, 413);

    const afterwards = await h.get('/api/health');
    assertStrict.equal(afterwards.status, 200);
  } finally {
    await h.close();
  }
});

test('a refused oversized upload does not leave its file on disk', async () => {
  // Multer writes the upload to disk *before* it refuses it, so a
  // refused upload leaves a partial file behind that no row points
  // at. Nothing would ever reclaim it.
  const uploadsDir = path.join(config.storage.root, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const before = new Set(fs.readdirSync(uploadsDir));

  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const { body, contentType } = multipart('paper.pdf', 2 * 1024 * 1024);
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.equal(res.status, 413);
  } finally {
    await h.close();
  }

  const after = fs.readdirSync(uploadsDir);
  const added = after.filter((name) => !before.has(name));
  for (const name of added) {
    fs.unlinkSync(path.join(uploadsDir, name));
  }
  assertStrict.deepEqual(
    added,
    [],
    'the refused upload was left on disk with no row pointing at it'
  );
});

test('the multipart allowance is above the body cap', async () => {
  // The two allowances are separate by design: the JSON parser's cap
  // governs control bodies, and multer's governs the upload. If the
  // upload allowance were below the body cap, the body cap would
  // refuse every upload before multer ever saw it.
  //
  // The check reads the *shipped* default, not the allowance this
  // file lowered the limit to for its own tests.
  assertStrict.ok(
    50 > config.bodyLimitMb,
    `the shipped upload allowance (50 MiB) is not above the body cap (${config.bodyLimitMb} MiB)`
  );
});
