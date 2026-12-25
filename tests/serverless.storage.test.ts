import test, { after, beforeEach } from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Permanent storage and background work on a serverless host.
 *
 * The storage root is set before the configuration is loaded, for the
 * reason `security.multerErrors.test.ts` explains.
 */
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-durable-'));
process.env.STORAGE_PATH = ROOT;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const storage = require('../server/durableStorage') as typeof import('../server/durableStorage');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startHarness, harnessUser } = require('./helpers/httpHarness') as typeof import('./helpers/httpHarness');

const USER = '00000000-0000-4000-c000-000000000001';
const OTHER = '00000000-0000-4000-c000-000000000002';
const TOKEN = 'vercel_blob_rw_teststore_secret';

beforeEach(() => {
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.VERCEL;
});
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const json = (body: unknown) => ({
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('without a store, files are read from disk and uploads go through the server', async () => {
  fs.writeFileSync(path.join(ROOT, 'a.txt'), 'x');
  assertStrict.equal(await storage.ensureLocalFile('a.txt'), path.join(ROOT, 'a.txt'));
  assertStrict.equal(await storage.ensureLocalFile('missing.txt'), null);

  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser(USER, 'student'));
  try {
    const res = await h.request('POST', '/api/resources/upload-token', json({ name: 'a.pdf' }));
    assertStrict.deepEqual((res.body as { data: unknown }).data, { direct: false });
  } finally {
    await h.close();
  }
});

test('with a store, a path outside the storage root is never read', async () => {
  process.env.BLOB_READ_WRITE_TOKEN = TOKEN;
  assertStrict.equal(await storage.ensureLocalFile('../secret'), null);
  assertStrict.equal(await storage.ensureLocalFile('/etc/passwd'), null);
});

test('an upload token is issued for a path in the caller’s own folder', async () => {
  process.env.BLOB_READ_WRITE_TOKEN = TOKEN;
  const { pathname, token } = await storage.createDirectUpload(USER, '../../x y.pdf');
  assertStrict.match(pathname, new RegExp(`^uploads/${USER}/\\d+_x_y\\.pdf$`));
  assertStrict.ok(!token.includes('secret'), 'the store’s own token must not reach the browser');
  assertStrict.equal(storage.isDirectUploadOf(USER, pathname), true);
  assertStrict.equal(storage.isDirectUploadOf(OTHER, pathname), false);
});

test('registering another user’s upload is refused', async () => {
  process.env.BLOB_READ_WRITE_TOKEN = TOKEN;
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser(USER, 'student'));
  try {
    for (const pathname of [
      `uploads/${OTHER}/1_a.pdf`,
      `uploads/${USER}/../${OTHER}/1_a.pdf`,
      'processed/text_1.txt',
      undefined,
    ]) {
      const res = await h.request('POST', '/api/resources/upload-complete', json({ pathname }));
      assertStrict.equal(res.status, 400, String(pathname));
    }
  } finally {
    await h.close();
  }
});

test('the browser may connect to the upload host only when there is a store', async () => {
  const policy = async () => {
    const h = await startHarness({ queries: [] });
    try {
      const res = await fetch(`${h.baseUrl}/api/health/live`);
      return res.headers.get('content-security-policy') ?? '';
    } finally {
      await h.close();
    }
  };
  assertStrict.ok(!(await policy()).includes(storage.BLOB_UPLOAD_URL));
  process.env.BLOB_READ_WRITE_TOKEN = TOKEN;
  assertStrict.match(await policy(), /connect-src 'self' https:\/\/vercel\.com\/api\/blob\/;/);
});

test('a serverless host refuses the notification stream so the client polls', async () => {
  process.env.VERCEL = '1';
  const h = await startHarness({ queries: [] });
  h.setCaller(harnessUser(USER, 'student'));
  try {
    const res = await fetch(`${h.baseUrl}/api/notifications/stream`);
    assertStrict.equal(res.status, 204);
  } finally {
    await h.close();
  }
});
