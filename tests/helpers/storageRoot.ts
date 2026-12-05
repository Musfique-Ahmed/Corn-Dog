/**
 * A private storage root for one test file.
 *
 * **Why this exists.** `node --test` runs the test files
 * **concurrently**, in separate processes, and every one of them
 * shared a single `data/` directory — the real one, the one the
 * application writes its uploads to.
 *
 * The tests that assert on the *filesystem* then interfered with one
 * another:
 *
 *     # Subtest: a refused oversized upload does not leave its file on disk
 *     not ok 911 - a refused oversized upload does not leave its file on disk
 *       error: the refused upload was left on disk with no row pointing at it
 *       + actual - expected
 *       + [ 'delete-resource-fixture.pdf' ]
 *       - []
 *
 * The named file is the **other** test file's fixture — a file
 * `security.resourceDeletion.test.ts` had written and had not yet
 * deleted. This test snapshots `uploads/` before and after its own
 * upload, so a concurrent writer's file appeared in the "after"
 * listing and the assertion failed. The upload path was not at fault;
 * the two test files were sharing a directory.
 *
 * The fix is to give each storage-sensitive file its own root, so a
 * directory listing is a listing of that file's own fixtures.
 *
 * **The environment variable has to be set before the config module is
 * first imported**, because the config reads the environment once, when
 * it is first imported. An `import` is hoisted above every statement,
 * so a file that wants this must import this module **first** — the
 * order of the imports is the order they are required.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * This file's private storage root.
 *
 * It is created eagerly and exported, so a test can assert on the
 * directory it knows is its own.
 */
export const STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-storage-'));

// The config resolves `STORAGE_PATH` against the project root, and
// `path.resolve` leaves an absolute path alone.
process.env.STORAGE_PATH = STORAGE_ROOT;
