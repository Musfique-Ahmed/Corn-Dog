import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request } from 'express';

/**
 * F2-T7 — the uploaded file's type comes from the file.
 *
 * A uploader declares a content type. The declaration is a claim, not
 * a fact: it is whatever the client put in the multipart part's
 * headers, and the client is the party the server is defending
 * against. A file named `notes.txt` that is really an HTML document
 * would be stored, served back, and — with the wrong content type —
 * *rendered* by the browser as markup, in the application's origin.
 *
 * The tests here cover three things:
 *
 *   1. The sniff itself, over real files on disk.
 *   2. The upload route — a mislabelled file is stored under the
 *      sniffed type, and an unsupported file is refused. The
 *      assertions are on the values that reached the database, not on
 *      the status code alone.
 *   3. The file endpoint — a stored file is not served as an inline
 *      markup document.
 *
 * **The storage root is this file's own.** The test at the bottom
 * snapshots `uploads/` before and after an upload to assert that a
 * refused upload left nothing behind. `node --test` runs the test
 * files concurrently, in separate processes, sharing one `data/`
 * directory — so a concurrent writer's file landed in the snapshot and
 * the assertion failed for a reason that had nothing to do with the
 * upload path. Each storage-sensitive file now has a private root.
 */

import './helpers/storageRoot';
import {
  startHarness,
  harnessUser,
  type Harness,
  type QueryAnswer,
} from './helpers/httpHarness';
import {
  sniffFileType,
  servedContentType,
  extensionOf,
  UnsupportedFileTypeError,
} from '../server/resources/fileTypes';
import { setVisionDescriber } from '../server/resources/vision';
import { config } from '../server/config';

// ---------------------------------------------------------------------------
// The vision runtime is stubbed
// ---------------------------------------------------------------------------
//
// This file uploads images, and an uploaded image is read by the vision
// model. **The stub is not an optimisation — it is a correctness
// requirement.** Without it the upload path calls whichever runtime the
// deployment has configured, which for a Puku deployment is a live request
// against a real account's quota. The test would then fail for a reason
// that has nothing to do with the upload path — a third-party service
// being busy, a rate limit, an image the model declines — and the failure
// would be reported against the wrong code.
//
// The stub returns fixed text, so the ingestion path is deterministic and
// the assertions are about the upload and the stored type, which is what
// this file is about.
setVisionDescriber(async () => 'A test image.');


// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** The bytes of a minimal PDF. */
const PDF_BYTES = Buffer.concat([
  Buffer.from('%PDF-1.7\n'),
  Buffer.from('1 0 obj\n<< /Type /Catalog >>\nendobj\n'),
  Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n'),
]);

/** The bytes of a minimal PNG. */
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]),
]);

/** The bytes of a minimal JPEG. */
const JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from([0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
]);

/** An HTML document — the shape the browser executes. */
const HTML_BYTES = Buffer.from(
  '<!DOCTYPE html><html><body><script>alert(document.cookie)</script></body></html>',
  'utf8'
);

/** An SVG — a document the browser executes *and* fetches from. */
const SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  'utf8'
);

/**
 * Writes a file to a temporary directory and returns its path.
 */
function writeTemp(name: string, bytes: Buffer): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-upload-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}

// ---------------------------------------------------------------------------
// The extension
// ---------------------------------------------------------------------------

test('the extension is taken from the base name', () => {
  assertStrict.equal(extensionOf('notes.txt'), '.txt');
  assertStrict.equal(extensionOf('NOTES.TXT'), '.txt');
  assertStrict.equal(extensionOf('/etc/passwd.txt'), '.txt');
  // A path is reduced to its base name first, so a name cannot carry a
  // misleading extension through a directory.
  assertStrict.equal(extensionOf('../../evil.html'), '.html');
  assertStrict.equal(extensionOf('noextension'), '');
});

// ---------------------------------------------------------------------------
// The sniff
// ---------------------------------------------------------------------------

test('a PDF is stored as a PDF', async () => {
  const file = writeTemp('paper.pdf', PDF_BYTES);
  const sniffed = await sniffFileType(file, 'paper.pdf');
  assertStrict.equal(sniffed.kind, 'pdf');
  assertStrict.equal(sniffed.mimeType, 'application/pdf');
});

test('a PNG is stored as an image', async () => {
  const file = writeTemp('diagram.png', PNG_BYTES);
  const sniffed = await sniffFileType(file, 'diagram.png');
  assertStrict.equal(sniffed.kind, 'image');
  assertStrict.equal(sniffed.mimeType, 'image/png');
});

test('a JPEG is stored as an image', async () => {
  const file = writeTemp('photo.jpg', JPEG_BYTES);
  const sniffed = await sniffFileType(file, 'photo.jpg');
  assertStrict.equal(sniffed.kind, 'image');
  assertStrict.equal(sniffed.mimeType, 'image/jpeg');
});

test('a text file is stored as notes', async () => {
  const file = writeTemp('notes.txt', Buffer.from('plain notes', 'utf8'));
  const sniffed = await sniffFileType(file, 'notes.txt');
  assertStrict.equal(sniffed.kind, 'notes');
  assertStrict.match(sniffed.mimeType, /^text\/plain/);
});

test('a markdown file is stored as notes', async () => {
  const file = writeTemp('notes.md', Buffer.from('# heading', 'utf8'));
  const sniffed = await sniffFileType(file, 'notes.md');
  assertStrict.equal(sniffed.kind, 'notes');
  assertStrict.match(sniffed.mimeType, /^text\/markdown/);
});

test('a file whose content contradicts its name is refused', async () => {
  // A PDF named `.txt`. Accepting it would store the file under the
  // type its name says, which is not the type it is.
  const file = writeTemp('notes.txt', PDF_BYTES);
  await assertStrict.rejects(
    () => sniffFileType(file, 'notes.txt'),
    (err: unknown) => {
      assertStrict.ok(err instanceof UnsupportedFileTypeError);
      return true;
    }
  );
});

test('a markup file is refused whatever it is named', async () => {
  for (const [name, bytes] of [
    ['notes.txt', HTML_BYTES],
    ['notes.md', HTML_BYTES],
    ['diagram.svg', SVG_BYTES],
    ['photo.png', SVG_BYTES],
  ] as const) {
    const file = writeTemp(name, bytes);
    await assertStrict.rejects(
      () => sniffFileType(file, name),
      (err: unknown) => {
        assertStrict.ok(err instanceof UnsupportedFileTypeError, `${name} was accepted`);
        return true;
      }
    );
  }
});

test('a file outside the permitted kinds is refused', async () => {
  for (const name of ['archive.zip', 'script.exe', 'page.html', 'noextension']) {
    const file = writeTemp(name, Buffer.from([0x00, 0x01, 0x02, 0x03]));
    await assertStrict.rejects(
      () => sniffFileType(file, name),
      (err: unknown) => {
        assertStrict.ok(err instanceof UnsupportedFileTypeError, `${name} was accepted`);
        return true;
      }
    );
  }
});

test('a docx is accepted as notes', async () => {
  // A `.docx` is a zip archive. The archive signature alone cannot
  // distinguish it from any other zip, so the extension decides.
  const file = writeTemp('essay.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
  const sniffed = await sniffFileType(file, 'essay.docx');
  assertStrict.equal(sniffed.kind, 'notes');
});

test('a zip that is not a docx is refused', async () => {
  const file = writeTemp('archive.zip', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
  await assertStrict.rejects(
    () => sniffFileType(file, 'archive.zip'),
    (err: unknown) => {
      assertStrict.ok(err instanceof UnsupportedFileTypeError);
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// The served type
// ---------------------------------------------------------------------------

test('a text type is served as plain text', () => {
  assertStrict.equal(
    servedContentType('text/markdown; charset=utf-8'),
    'text/markdown; charset=utf-8'
  );
  assertStrict.equal(servedContentType('text/plain'), 'text/plain; charset=utf-8');
});

test('a binary type is served unchanged', () => {
  assertStrict.equal(servedContentType('application/pdf'), 'application/pdf');
  assertStrict.equal(servedContentType('image/png'), 'image/png');
});

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

/** The queries the upload route issues. */
const QUERIES: QueryAnswer[] = [
  {
    match: /INSERT INTO resources/i,
    rows: [
      {
        id: '00000000-0000-4000-b000-000000000001',
        user_id: '00000000-0000-4000-c000-000000000001',
        name: 'upload',
        type: 'notes',
        subject: null,
        source_url: null,
        file_path: 'uploads/upload',
        mime_type: 'text/plain; charset=utf-8',
        size: 100,
        status: 'uploading',
        metadata: {},
        guideline_region: null,
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    match: /INSERT INTO analytics_events/i,
    rows: [],
  },
  {
    match: /FROM resources WHERE id = \$1 AND user_id = \$2/i,
    rows: [
      {
        id: '00000000-0000-4000-b000-000000000001',
        user_id: '00000000-0000-4000-c000-000000000001',
        name: 'upload',
        type: 'notes',
        subject: null,
        source_url: null,
        file_path: 'uploads/upload',
        mime_type: 'text/plain; charset=utf-8',
        size: 100,
        status: 'uploading',
        metadata: {},
        guideline_region: null,
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    match: /UPDATE resources/i,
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

/**
 * Builds a multipart body carrying one file part.
 */
function multipart(
  filename: string,
  declaredType: string,
  bytes: Buffer
): { body: string; contentType: string } {
  const boundary = '----trustcaluploadboundary';
  const body =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: ${declaredType}\r\n\r\n` +
    bytes.toString('binary') +
    `\r\n--${boundary}--\r\n`;
  return {
    body: Buffer.from(body, 'binary').toString('binary'),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/** The queries that inserted something. */
function inserts(h: Harness): string[] {
  return h.queries
    .filter((q) => /^INSERT/i.test(q.text.trim()))
    .map((q) => q.text);
}

/** The parameters of the resource insert. */
function insertParams(h: Harness): unknown[] {
  const insert = h.queries.find((q) => /INSERT INTO resources/i.test(q.text));
  return insert ? insert.params : [];
}

async function withHarness(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startHarness({ queries: QUERIES });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

test('a declared content type does not become the stored type', async () => {
  // The uploader claims the file is plain text. The content says it is
  // a PDF. The stored type must be the one the content describes.
  await withHarness(async (h) => {
    const { body, contentType } = multipart('paper.pdf', 'text/plain', PDF_BYTES);
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.equal(res.status, 200, JSON.stringify(res.body));

    const params = insertParams(h);
    // The parameters are: user_id, name, type, subject, source_url,
    // file_path, mime_type, size, status, metadata, region.
    const mimeType = params[6];
    assertStrict.equal(
      mimeType,
      'application/pdf',
      'the stored type came from the declaration'
    );
  });
});

test('the stored type is the sniffed type for an image as well', async () => {
  await withHarness(async (h) => {
    const { body, contentType } = multipart('diagram.png', 'text/plain', PNG_BYTES);
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.equal(res.status, 200, JSON.stringify(res.body));
    const params = insertParams(h);
    assertStrict.equal(params[6], 'image/png');
    assertStrict.equal(params[2], 'image', 'the kind came from the declaration');
  });
});

test('an unsupported upload is refused with a client error', async () => {
  await withHarness(async (h) => {
    const { body, contentType } = multipart(
      'page.html',
      'text/html',
      Buffer.from('<html><body>hi</body></html>', 'utf8')
    );
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.ok(
      res.status >= 400 && res.status < 500,
      `the upload was not refused with a client error (status ${res.status})`
    );
    assertStrict.deepEqual(
      inserts(h),
      [],
      'a refused upload still wrote to the database'
    );
  });
});

test('a markup upload is refused even when it is named as a note', async () => {
  await withHarness(async (h) => {
    const { body, contentType } = multipart(
      'notes.txt',
      'text/plain',
      Buffer.from('<!DOCTYPE html><script>alert(1)</script>', 'utf8')
    );
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.ok(
      res.status >= 400 && res.status < 500,
      `the markup upload was not refused (status ${res.status})`
    );
    assertStrict.deepEqual(inserts(h), []);
  });
});

test('a permitted upload is accepted', async () => {
  await withHarness(async (h) => {
    const { body, contentType } = multipart(
      'notes.txt',
      'text/plain',
      Buffer.from('ordinary notes', 'utf8')
    );
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.equal(res.status, 200, JSON.stringify(res.body));
    assertStrict.ok(inserts(h).length > 0, 'the upload created no resource');
  });
});

// ---------------------------------------------------------------------------
// The served file
// ---------------------------------------------------------------------------

/**
 * A resource row as the file route reads it.
 *
 * The `file_path` is relative to the storage root, exactly as the upload
 * route stores it, and `mime_type` is the **stored** type.
 */
function storedResource(overrides: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-b000-000000000001',
    user_id: '00000000-0000-4000-c000-000000000001',
    name: 'paper.pdf',
    type: 'pdf',
    subject: null,
    source_url: null,
    file_path: 'uploads/served-fixture.pdf',
    mime_type: 'application/pdf',
    size: PDF_BYTES.length,
    status: 'ready',
    metadata: {},
    guideline_region: null,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

/**
 * The queries the file route issues: the one ownership-scoped lookup.
 */
function fileQueries(resource: Record<string, unknown>): QueryAnswer[] {
  return [
    {
      match: /FROM resources WHERE id = \$1 AND user_id = \$2/i,
      rows: [resource],
    },
  ];
}

/**
 * Writes a file into the storage root under `uploads/` and returns the
 * path relative to the storage root.
 */
function writeStoredFile(name: string, bytes: Buffer): string {
  const dir = path.join(config.storage.root, 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), bytes);
  return path.join('uploads', name);
}

test('a stored file is served under the stored type', async () => {
  writeStoredFile('served-fixture.pdf', PDF_BYTES);
  const h = await startHarness({ queries: fileQueries(storedResource()) });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.request('GET', '/api/resources/00000000-0000-4000-b000-000000000001/file');
    assertStrict.equal(res.status, 200);
    assertStrict.equal(res.headers.get('content-type'), 'application/pdf');
  } finally {
    await h.close();
  }
});

test('a stored file is not served as an inline document', async () => {
  writeStoredFile('served-fixture.pdf', PDF_BYTES);
  const h = await startHarness({ queries: fileQueries(storedResource()) });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.request('GET', '/api/resources/00000000-0000-4000-b000-000000000001/file');
    assertStrict.equal(res.status, 200);
    // The browser must not be told to interpret the bytes as a document
    // in this origin. `nosniff` stops it second-guessing the type, and
    // `attachment` stops it rendering the bytes at all.
    assertStrict.equal(
      res.headers.get('x-content-type-options'),
      'nosniff',
      'the file was served without nosniff, so the browser may second-guess the type'
    );
    const disposition = res.headers.get('content-disposition') ?? '';
    assertStrict.match(
      disposition,
      /^attachment/,
      `the file was not served as an attachment (disposition: ${disposition})`
    );
  } finally {
    await h.close();
  }
});

test('a stored file is served under a name that matches its type', async () => {
  writeStoredFile('served-fixture.pdf', PDF_BYTES);
  const h = await startHarness({
    queries: fileQueries(storedResource({ name: 'notes.txt' })),
  });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.request('GET', '/api/resources/00000000-0000-4000-b000-000000000001/file');
    assertStrict.equal(res.status, 200);
    const disposition = res.headers.get('content-disposition') ?? '';
    // The name the uploader gave is not the type the file is. The
    // served name must follow the type, so a download cannot carry a
    // `.txt` extension over a PDF's bytes.
    assertStrict.match(disposition, /filename="[^"]*\.pdf"/);
  } finally {
    await h.close();
  }
});

test('a refused upload does not leave its file on disk', async () => {
  // Multer writes the upload to disk *before* the route handler runs.
  // A refused upload is therefore a file on disk that no row points
  // at. If it is not removed, a caller can fill the disk with files
  // the server has already rejected — and nothing will ever reclaim
  // them.
  const uploadsDir = path.join(config.storage.root, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const before = new Set(fs.readdirSync(uploadsDir));

  await withHarness(async (h) => {
    const { body, contentType } = multipart(
      'page.html',
      'text/html',
      Buffer.from('<html><body>hi</body></html>', 'utf8')
    );
    const res = await h.request('POST', '/api/resources/upload', {
      headers: { 'Content-Type': contentType },
      body,
    });
    assertStrict.ok(
      res.status >= 400 && res.status < 500,
      `the upload was not refused (status ${res.status})`
    );
  });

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

test('a served text file keeps its charset', async () => {
  writeStoredFile('served-fixture.txt', Buffer.from('ordinary notes', 'utf8'));
  const h = await startHarness({
    queries: fileQueries(
      storedResource({
        name: 'notes.txt',
        type: 'notes',
        file_path: 'uploads/served-fixture.txt',
        mime_type: 'text/plain; charset=utf-8',
      })
    ),
  });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.request('GET', '/api/resources/00000000-0000-4000-b000-000000000001/file');
    assertStrict.equal(res.status, 200);
    assertStrict.equal(
      res.headers.get('content-type'),
      'text/plain; charset=utf-8'
    );
  } finally {
    await h.close();
  }
});

/**
 * The route on its own, without the application's global header
 * middleware.
 *
 * The application's `securityHeaders()` middleware already sets
 * `X-Content-Type-Options: nosniff` on every response. That is the
 * first line of defence, and the assertion in "a stored file is not
 * served as an inline document" sees only the *effective* header.
 *
 * The route sets the header itself as well, and that is worth keeping:
 * the route is the thing that serves attacker-supplied bytes, and a
 * header that belongs to the global middleware is one refactor away
 * from not being there. This mounts the resources router alone — no
 * helmet — so the assertion below can only be satisfied by the route.
 */
async function withBareResourcesRouter(
  fn: (request: (path: string) => Promise<{ status: number; headers: Headers }>) => Promise<void>
): Promise<void> {
  const express = (await import('express')).default;
  const resourcesRouter = (await import('../server/routes/resources')).default;

  const app = express();
  app.use((req, _res, next) => {
    (req as Request & { user?: unknown }).user = harnessUser('00000000-0000-4000-c000-000000000001', 'student');
    next();
  });
  app.use('/api/resources', resourcesRouter);

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;

  try {
    await fn(async (path) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      return { status: res.status, headers: res.headers };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('the file route sets nosniff itself, not only the global middleware', async () => {
  writeStoredFile('served-fixture.pdf', PDF_BYTES);
  const h = await startHarness({ queries: fileQueries(storedResource()) });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    // The bare router answers from the same stubbed pool.
    await withBareResourcesRouter(async (request) => {
      const res = await request('/api/resources/00000000-0000-4000-b000-000000000001/file');
      assertStrict.equal(res.status, 200);
      assertStrict.equal(
        res.headers.get('x-content-type-options'),
        'nosniff',
        'the route did not set nosniff for itself; the header came from the global middleware'
      );
    });
  } finally {
    await h.close();
  }
});
