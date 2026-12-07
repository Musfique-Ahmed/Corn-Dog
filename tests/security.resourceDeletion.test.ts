/**
 * F2-T13 (a, b) — a delete that does not delete.
 *
 * Two defects, one shape: the interface said the data was gone, and
 * the data was still there.
 *
 *   (a) `DELETE /api/resources/:id` removed the database row and left
 *       the uploaded file on disk. The row is what holds the path, so
 *       once it is gone the file is unreachable *and* permanent — no
 *       route, no sweep, no operator can ever reclaim it.
 *
 *   (b) `POST /api/delete-data` — the "delete all my data" button —
 *       did the same for every file the account owned. It removed the
 *       rows, left every PDF and every extracted text file under
 *       `data/`, and reported success.
 *
 * The tests below assert on **the filesystem**, not on a status code.
 * A delete route that answers 200 and leaves the file behind has
 * passed every status-code assertion ever written about it.
 */
import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * F2-T13 (a, b) — a delete that does not delete.
 *
 * Two defects, one shape: the interface said the data was gone, and
 * the data was still there.
 *
 *   (a) `DELETE /api/resources/:id` removed the database row and left
 *       the uploaded file on disk. The row is what holds the path, so
 *       once it is gone the file is unreachable *and* permanent — no
 *       route, no sweep, no operator can ever reclaim it.
 *
 *   (b) `POST /api/delete-data` — the "delete all my data" button —
 *       did the same for every file the account owned. It removed the
 *       rows, left every PDF and every extracted text file under
 *       `data/`, and reported success.
 *
 * The tests below assert on **the filesystem**, not on a status code.
 * A delete route that answers 200 and leaves the file behind has
 * passed every status-code assertion ever written about it.
 *
 * **The storage root is this file's own.** The assertions here are on
 * the filesystem, and `node --test` runs the test files concurrently,
 * in separate processes, all sharing one `data/` directory. A file
 * another test file wrote (and had not yet deleted) showed up in this
 * file's directory listing. Each storage-sensitive file now gets a
 * private root, so a file's assertions are about its own fixtures.
 *
 * The environment variable has to be set before the config module is
 * first imported, and `import` is hoisted above every statement — so
 * the assignment is done in a separate module that is imported first,
 * and the config is required lazily below.
 */
import './helpers/storageRoot';
import { startHarness, harnessUser, type Harness, type QueryAnswer } from './helpers/httpHarness';
import { config } from '../server/config';
import { removeResourceFile } from '../server/storage';

/**
 * The storage root, resolved once.
 *
 * `config.storage.root` is read by the code under test, so the tests
 * use the same value rather than a second copy of the rule.
 */
const ROOT = path.resolve(config.storage.root);

/**
 * Writes a file inside the storage root and returns its path relative
 * to the root — exactly the shape `resources.file_path` holds.
 */
function writeInRoot(relPath: string, content = 'fixture'): string {
  const abs = path.join(ROOT, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
  return relPath;
}

/** Whether a path relative to the root exists on disk. */
function existsInRoot(relPath: string): boolean {
  return fs.existsSync(path.join(ROOT, relPath));
}

// ---------------------------------------------------------------------------// (1) The unlink helper itself
// ---------------------------------------------------------------------------

test('removing a resource file deletes it from disk', () => {
  const rel = writeInRoot(path.join('uploads', 'remove-helper-fixture.txt'));
  const removed = removeResourceFile(rel);
  assertStrict.equal(removed, true, 'the helper reported that nothing was removed');
  assertStrict.equal(
    existsInRoot(rel),
    false,
    'the file is still on disk after the helper said it removed it'
  );
});

test('removing a file that is not there is not an error', () => {
  assertStrict.equal(
    removeResourceFile(path.join('uploads', 'never-existed-fixture.txt')),
    false,
    'the helper claimed to have removed a file that was not there'
  );
});

test('removing nothing is not an error', () => {
  assertStrict.equal(removeResourceFile(null), false);
  assertStrict.equal(removeResourceFile(undefined), false);
  assertStrict.equal(removeResourceFile(''), false);
});

test('a path that escapes the storage root is refused', () => {
  // The `file_path` column is written by the server — but it is still
  // data in a database, and a path that escaped the storage root would
  // turn "delete this resource" into "delete an arbitrary file on the
  // host". The check is not decorative.
  const outside = path.join(ROOT, '..', 'trustcal-escape-fixture.txt');
  fs.writeFileSync(outside, 'must survive', 'utf-8');
  try {
    const removed = removeResourceFile(path.join('..', 'trustcal-escape-fixture.txt'));
    assertStrict.equal(removed, false, 'the helper removed a file outside the storage root');
    assertStrict.equal(
      fs.existsSync(outside),
      true,
      'a file outside the storage root was deleted'
    );
  } finally {
    if (fs.existsSync(outside)) fs.unlinkSync(outside);
  }
});

test('an absolute path outside the storage root is refused', () => {
  const outside = path.join(ROOT, '..', 'trustcal-absolute-escape-fixture.txt');
  fs.writeFileSync(outside, 'must survive', 'utf-8');
  try {
    const removed = removeResourceFile(outside);
    assertStrict.equal(removed, false, 'the helper removed an absolute path outside the root');
    assertStrict.equal(fs.existsSync(outside), true);
  } finally {
    if (fs.existsSync(outside)) fs.unlinkSync(outside);
  }
});

test('the storage root itself is not removed', () => {
  // `path.relative(root, root)` is the empty string, which is not a
  // file. Refusing it is the difference between "delete a resource"
  // and "delete the storage directory".
  assertStrict.equal(removeResourceFile('.'), false);
  assertStrict.equal(removeResourceFile(''), false);
  assertStrict.equal(fs.existsSync(ROOT), true, 'the storage root was removed');
});

// ---------------------------------------------------------------------------
// (2) DELETE /api/resources/:id removes the file as well as the row
// ---------------------------------------------------------------------------

/** The queries the single-resource delete issues. */
const DELETE_RESOURCE_QUERIES: QueryAnswer[] = [
  {
    match: /SELECT file_path FROM resources WHERE id = \$1 AND user_id = \$2/i,
    rows: [{ file_path: null }],
  },
  {
    match: /DELETE FROM resources WHERE id = \$1 AND user_id = \$2/i,
    rows: [],
  },
];

test('deleting a resource removes its file from disk', async () => {
  const rel = writeInRoot(path.join('uploads', 'delete-resource-fixture.pdf'), 'pdf bytes');

  const h = await startHarness({
    queries: [
      {
        match: /SELECT file_path FROM resources WHERE id = \$1 AND user_id = \$2/i,
        rows: [{ file_path: rel }],
      },
      {
        match: /DELETE FROM resources WHERE id = \$1 AND user_id = \$2/i,
        rows: [],
      },
    ],
  });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.delete('/api/resources/00000000-0000-4000-b000-000000000001');
    assertStrict.equal(res.status, 200, JSON.stringify(res.body));
    assertStrict.equal(
      existsInRoot(rel),
      false,
      'the resource was deleted but its file stayed on disk'
    );
  } finally {
    await h.close();
    if (existsInRoot(rel)) fs.unlinkSync(path.join(ROOT, rel));
  }
});

test('the path is read before the row is deleted', async () => {
  // The order is load-bearing. The row is what holds the path, so a
  // delete that removes the row first has nothing left to read.
  const rel = writeInRoot(path.join('uploads', 'ordering-fixture.pdf'), 'pdf bytes');

  const h = await startHarness({
    queries: [
      {
        match: /SELECT file_path FROM resources WHERE id = \$1 AND user_id = \$2/i,
        rows: [{ file_path: rel }],
      },
      {
        match: /DELETE FROM resources WHERE id = \$1 AND user_id = \$2/i,
        rows: [],
      },
    ],
  });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    await h.delete('/api/resources/00000000-0000-4000-b000-000000000001');

    const selectIndex = h.queries.findIndex((q) => /SELECT file_path/i.test(q.text));
    const deleteIndex = h.queries.findIndex((q) => /DELETE FROM resources/i.test(q.text));
    assertStrict.ok(selectIndex >= 0, 'the path was never read');
    assertStrict.ok(deleteIndex >= 0, 'the row was never deleted');
    assertStrict.ok(
      selectIndex < deleteIndex,
      'the row was deleted before the path was read, so the file could not be found'
    );
  } finally {
    await h.close();
    if (existsInRoot(rel)) fs.unlinkSync(path.join(ROOT, rel));
  }
});

test('deleting a resource whose file is already gone still succeeds', async () => {
  const h = await startHarness({ queries: DELETE_RESOURCE_QUERIES });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.delete('/api/resources/00000000-0000-4000-b000-000000000001');
    assertStrict.equal(res.status, 200, JSON.stringify(res.body));
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// (3) POST /api/delete-data removes every file the account owned
// ---------------------------------------------------------------------------

/**
 * The queries "delete all my data" issues.
 *
 * The order in the shipped route is: the per-table deletes, then the
 * `file_path` SELECT, then the `resources` DELETE, then the unlinks.
 * The stub answers by pattern, so the exact order is not encoded here —
 * the "the path is read before the row is deleted" assertion below
 * checks the real order against the recorded query list.
 */
function deleteDataQueries(filePaths: string[]): QueryAnswer[] {
  return [
    {
      match: /SELECT file_path FROM resources WHERE user_id=\$1/i,
      rows: filePaths.map((file_path) => ({ file_path })),
    },
    {
      match: /DELETE FROM/i,
      rows: [],
    },
    {
      match: /SELECT/i,
      rows: [],
    },
  ];
}

test('delete-all-my-data removes the files as well as the rows', async () => {
  const one = writeInRoot(path.join('uploads', 'delete-data-a.pdf'), 'a');
  const two = writeInRoot(path.join('processed', 'delete-data-b.txt'), 'b');

  const h = await startHarness({ queries: deleteDataQueries([one, two]) });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.post('/api/delete-data', { confirm: 'DELETE_ALL_MY_DATA' });
    assertStrict.equal(res.status, 200, JSON.stringify(res.body));

    assertStrict.equal(
      existsInRoot(one),
      false,
      'the uploaded file was left on disk after "delete all my data"'
    );
    assertStrict.equal(
      existsInRoot(two),
      false,
      'the extracted text file was left on disk after "delete all my data"'
    );

    const data = (res.body as { data?: { files_removed?: number } }).data;
    assertStrict.equal(
      data?.files_removed,
      2,
      'the route did not report how many files it removed'
    );
  } finally {
    await h.close();
    for (const rel of [one, two]) {
      if (existsInRoot(rel)) fs.unlinkSync(path.join(ROOT, rel));
    }
  }
});

test('delete-all-my-data reads the paths before deleting the rows', async () => {
  const rel = writeInRoot(path.join('uploads', 'delete-data-order.pdf'), 'a');

  const h = await startHarness({ queries: deleteDataQueries([rel]) });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    await h.post('/api/delete-data', { confirm: 'DELETE_ALL_MY_DATA' });

    const selectIndex = h.queries.findIndex((q) => /SELECT file_path/i.test(q.text));
    const deleteIndex = h.queries.findIndex((q) => /DELETE FROM resources/i.test(q.text));
    assertStrict.ok(selectIndex >= 0, 'the paths were never read');
    assertStrict.ok(deleteIndex >= 0, 'the resource rows were never deleted');
    assertStrict.ok(
      selectIndex < deleteIndex,
      'the resource rows were deleted before the paths were read, so the files could not be found'
    );
  } finally {
    await h.close();
    if (existsInRoot(rel)) fs.unlinkSync(path.join(ROOT, rel));
  }
});

test('delete-all-my-data still requires the confirmation', async () => {
  const rel = writeInRoot(path.join('uploads', 'delete-data-unconfirmed.pdf'), 'a');

  const h = await startHarness({ queries: deleteDataQueries([rel]) });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    const res = await h.post('/api/delete-data', {});
    assertStrict.ok(
      res.status >= 400 && res.status < 500,
      `an unconfirmed delete was not refused (status ${res.status})`
    );
    assertStrict.equal(
      existsInRoot(rel),
      true,
      'an unconfirmed delete removed the file anyway'
    );
  } finally {
    await h.close();
    if (existsInRoot(rel)) fs.unlinkSync(path.join(ROOT, rel));
  }
});

