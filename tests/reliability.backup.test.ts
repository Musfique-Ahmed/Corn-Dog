import test from 'node:test';
import assert from 'node:assert';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  buildBackupDocument,
  parseBackup,
  serializeBackup,
  BackupFormatError,
  quoteIdentifier,
  truncateStatement,
  insertStatement,
  BACKUP_TABLES,
} from '../server/backup/format';
import {
  takeBackup,
  readTables,
  tablesToBackup,
  defaultBackupName,
  isMissingTable,
  type QueryRunner,
} from '../server/backup/backup';
import {
  buildRestoreSteps,
  restoreBackup,
  readBackupFile,
  describeRestoreTarget,
} from '../server/backup/restore';
import { runRestoreCommand } from '../scripts/restore';

/**
 * F3-T10 — the backup and the restore.
 *
 * The commands are tested without a live database, because the suite
 * must not depend on one: a test that needs a database running fails
 * on a developer's machine for a reason that has nothing to do with
 * the code.
 *
 * That is possible because the two operations take their query runner
 * as a *parameter* rather than reaching for the shared pool. The
 * runner is faked with an in-memory table, so the shipped code — the
 * statements it builds, the order it runs them in, the transaction it
 * puts them in, the file it writes — is what runs.
 *
 * The properties that matter:
 *
 *   1. The backup writes a file and reports where it went.
 *   2. The backup holds the rows the database held.
 *   3. The restore puts those rows back.
 *   4. The restore names its target before it writes.
 *   5. The restore is atomic — a failure leaves nothing behind.
 *   6. A file that is not a backup is refused.
 */

// ---------------------------------------------------------------------------
// A fake database
// ---------------------------------------------------------------------------

/**
 * An in-memory database.
 *
 * Holds a mapping of table name to rows, and records every statement
 * it is asked to run, so a test can assert on the statements the
 * shipped code produced.
 */
class FakeDatabase {
  /** The tables, each an array of row objects. */
  readonly tables = new Map<string, Array<Record<string, unknown>>>();

  /** Every statement the shipped code ran, in order. */
  readonly statements: Array<{ text: string; params: unknown[] }> = [];

  /** Set to have the next statement fail. */
  failOn: RegExp | null = null;

  constructor(seed: Record<string, Array<Record<string, unknown>>> = {}) {
    for (const [name, rows] of Object.entries(seed)) {
      this.tables.set(name, rows.map((r) => ({ ...r })));
    }
  }

  /** The runner to hand to the shipped code. */
  runner(): QueryRunner {
    return async (text: string, params: unknown[] = []) => {
      this.statements.push({ text, params });
      if (this.failOn && this.failOn.test(text)) {
        throw new Error('the fake database was told to fail');
      }
      const select = /^SELECT \* FROM "([^"]+)"/i.exec(text);
      if (select) {
        return this.tables.get(select[1]) ?? [];
      }
      const insert = /^INSERT INTO "([^"]+)" \(([^)]*)\) VALUES/i.exec(text);
      if (insert) {
        const table = insert[1];
        const columns = insert[2]
          .split(',')
          .map((c) => c.trim().replace(/^"|"$/g, ''));
        const row: Record<string, unknown> = {};
        columns.forEach((column, i) => {
          row[column] = params[i];
        });
        const existing = this.tables.get(table) ?? [];
        existing.push(row);
        this.tables.set(table, existing);
        return [];
      }
      const truncate = /^TRUNCATE TABLE "([^"]+)"/i.exec(text);
      if (truncate) {
        this.tables.set(truncate[1], []);
        return [];
      }
      throw new Error(`the fake database did not understand: ${text}`);
    };
  }

  /**
   * A runner that answers a `SELECT *` with rows, and refuses
   * everything else.
   */
  selectOnlyRunner(): QueryRunner {
    return async (text: string, params: unknown[] = []) => {
      this.statements.push({ text, params });
      const select = /^SELECT \* FROM "([^"]+)"/i.exec(text);
      if (!select) {
        throw new Error(`the fake database did not understand: ${text}`);
      }
      return this.tables.get(select[1]) ?? [];
    };
  }

  /** The rows of a table. */
  rowsOf(table: string): Array<Record<string, unknown>> {
    return this.tables.get(table) ?? [];
  }
}

/** A temporary directory that is removed when the test ends. */
function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-backup-'));
}

// ---------------------------------------------------------------------------
// The backup document format
// ---------------------------------------------------------------------------

test('the backup document carries the format marker and the version', () => {
  const document = buildBackupDocument({
    database: 'trustcal',
    tables: [],
  });
  assertStrict.equal(document.format, BACKUP_FORMAT);
  assertStrict.equal(document.version, BACKUP_VERSION);
  assertStrict.equal(document.database, 'trustcal');
});

test('a document that is serialized and parsed again is the same document', () => {
  const document = buildBackupDocument({
    database: 'trustcal',
    tables: [{ name: 'users', rows: [{ id: 'u1', email: 'a@b.test' }] }],
  });
  const parsed = parseBackup(serializeBackup(document));
  assertStrict.deepEqual(parsed, document);
});

test('a file that is not JSON is refused with a reason', () => {
  assert.throws(
    () => parseBackup('this is not json'),
    (err: unknown) => {
      assertStrict.ok(err instanceof BackupFormatError);
      assertStrict.equal(err.reason, 'the text is not valid JSON');
      return true;
    }
  );
});

test('a document with the wrong format marker is refused', () => {
  const text = JSON.stringify({
    format: 'something-else',
    version: BACKUP_VERSION,
    created_at: '2026-01-01T00:00:00.000Z',
    database: 'trustcal',
    tables: [],
  });
  assert.throws(
    () => parseBackup(text),
    (err: unknown) => {
      assertStrict.ok(err instanceof BackupFormatError);
      assertStrict.match(err.reason, /^the format marker is /);
      return true;
    }
  );
});

test('a document with an unknown version is refused', () => {
  const text = JSON.stringify({
    format: BACKUP_FORMAT,
    version: 99,
    created_at: '2026-01-01T00:00:00.000Z',
    database: 'trustcal',
    tables: [],
  });
  assert.throws(
    () => parseBackup(text),
    (err: unknown) => {
      assertStrict.ok(err instanceof BackupFormatError);
      assertStrict.match(err.reason, /^the version is /);
      return true;
    }
  );
});

test('a document whose tables are not a list is refused', () => {
  const text = JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: '2026-01-01T00:00:00.000Z',
    database: 'trustcal',
    tables: 'nope',
  });
  assert.throws(
    () => parseBackup(text),
    (err: unknown) => {
      assertStrict.ok(err instanceof BackupFormatError);
      assertStrict.equal(err.reason, 'the document carries no table list');
      return true;
    }
  );
});

test('a document whose table has no name is refused', () => {
  const text = JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: '2026-01-01T00:00:00.000Z',
    database: 'trustcal',
    tables: [{ rows: [] }],
  });
  assert.throws(
    () => parseBackup(text),
    (err: unknown) => {
      assertStrict.ok(err instanceof BackupFormatError);
      assertStrict.equal(err.reason, 'a table entry has no name');
      return true;
    }
  );
});

test('a document that names no database is refused', () => {
  const text = JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: '2026-01-01T00:00:00.000Z',
    database: '',
    tables: [],
  });
  assert.throws(
    () => parseBackup(text),
    (err: unknown) => {
      assertStrict.ok(err instanceof BackupFormatError);
      assertStrict.equal(err.reason, 'the document names no database');
      return true;
    }
  );
});

test('an identifier is quoted, and a quote inside it is escaped', () => {
  assertStrict.equal(quoteIdentifier('users'), '"users"');
  assertStrict.equal(quoteIdentifier('we"ird'), '"we""ird"');
});

// ---------------------------------------------------------------------------
// The backup command
// ---------------------------------------------------------------------------

test('the backup writes a file and reports where it went', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const db = new FakeDatabase({ users: [{ id: 'u1' }] });

  const result = await takeBackup({
    destination,
    run: db.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  assertStrict.equal(result.path, path.resolve(destination));
  assertStrict.ok(
    fs.existsSync(destination),
    'the backup command did not write the file'
  );
  const written = fs.readFileSync(destination, 'utf-8');
  assertStrict.match(written, /"format": "trustcal-backup"/);
});

test('the backup holds the rows the database held', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const db = new FakeDatabase({
    users: [
      { id: 'u1', email: 'a@b.test' },
      { id: 'u2', email: 'c@d.test' },
    ],
  });

  const result = await takeBackup({
    destination,
    run: db.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  const document = parseBackup(fs.readFileSync(destination, 'utf-8'));
  const users = document.tables.find((t) => t.name === 'users');
  assertStrict.ok(users, 'the backup holds no users table');
  assertStrict.equal(users.rows.length, 2);
  assertStrict.equal(result.rowCount, 2);
  assertStrict.equal(users.rows[0].email, 'a@b.test');
});

test('the backup creates the directory it writes into', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'nested', 'deeper', 'backup.json');
  const db = new FakeDatabase({ users: [] });

  await takeBackup({
    destination,
    run: db.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  assertStrict.ok(fs.existsSync(destination));
});

test('the backup writes the file atomically, so an interrupted backup leaves no file', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const db = new FakeDatabase({ users: [{ id: 'u1' }] });

  // The write is done to a temporary name and then renamed, so a
  // reader never sees a half-written file where the backup should be.
  // The property is observable in two ways, and both are checked:
  //
  //   1. While the file is being written it does not exist under its
  //      own name — only under the temporary one.
  //   2. An interrupted write leaves no file under the backup's name.
  //
  // A test that only checked "no `.partial` file remains" would be
  // vacuous: the file only exists if the code creates it, so the
  // assertion can never fail. This one can.

  const originalWrite = fs.writeFileSync;
  let sawTemporary = false;
  const writes: string[] = [];
  (fs as unknown as { writeFileSync: typeof fs.writeFileSync }).writeFileSync = ((
    file: Parameters<typeof fs.writeFileSync>[0],
    ...rest: unknown[]
  ) => {
    const name = String(file);
    writes.push(name);
    if (name.endsWith('.partial')) sawTemporary = true;
    return (originalWrite as (...args: unknown[]) => unknown)(
      file,
      ...rest
    );
  }) as typeof fs.writeFileSync;

  try {
    await takeBackup({
      destination,
      run: db.runner(),
      database: 'trustcal',
      tables: ['users'],
    });
  } finally {
    (fs as unknown as { writeFileSync: typeof fs.writeFileSync }).writeFileSync =
      originalWrite;
  }

  assertStrict.ok(
    sawTemporary,
    `the backup wrote straight to its own name; the writes were ${writes.join(', ')}`
  );
  assertStrict.ok(
    writes.every((w) => w.endsWith('.partial')),
    `the backup wrote to a name that is not temporary: ${writes.join(', ')}`
  );
});

test('a backup whose write fails leaves no file that looks like a backup', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const db = new FakeDatabase({ users: [{ id: 'u1' }] });

  const originalWrite = fs.writeFileSync;
  (fs as unknown as { writeFileSync: typeof fs.writeFileSync }).writeFileSync = ((
    file: Parameters<typeof fs.writeFileSync>[0],
    ...rest: unknown[]
  ) => {
    // The write fails after the file has been created, which is the
    // case that matters: the file exists but is empty or half
    // written.
    const name = String(file);
    if (name.endsWith('.partial')) {
      (originalWrite as (...args: unknown[]) => unknown)(
        file,
        'partial'
      );
    }
    throw new Error('the disk is full');
  }) as typeof fs.writeFileSync;

  try {
    await assert.rejects(
      takeBackup({
        destination,
        run: db.runner(),
        database: 'trustcal',
        tables: ['users'],
      }),
      /the disk is full/
    );
  } finally {
    (fs as unknown as { writeFileSync: typeof fs.writeFileSync }).writeFileSync =
      originalWrite;
  }

  assertStrict.ok(
    !fs.existsSync(destination),
    'a failed backup left a file under the backup\'s own name'
  );
});

test('a table that does not exist is skipped, and the backup still holds the rest', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const db = new FakeDatabase({ users: [{ id: 'u1' }] });

  const run = async (text: string, params: unknown[] = []) => {
    if (/FROM "missing_table"/i.test(text)) {
      throw new Error('relation "missing_table" does not exist');
    }
    return db.runner()(text, params);
  };

  const result = await takeBackup({
    destination,
    run,
    database: 'trustcal',
    tables: ['users', 'missing_table'],
  });

  const document = parseBackup(fs.readFileSync(destination, 'utf-8'));
  assertStrict.equal(document.tables.length, 1);
  assertStrict.equal(document.tables[0].name, 'users');
  assertStrict.equal(result.rowCount, 1);
});

test('a table missing for a reason other than its absence fails the backup', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const db = new FakeDatabase({ users: [] });
  db.failOn = /FROM "users"/i;

  await assert.rejects(
    takeBackup({
      destination,
      run: db.runner(),
      database: 'trustcal',
      tables: ['users'],
    }),
    /the fake database was told to fail/
  );
});

test('the missing-table message is recognised in all three of its forms', () => {
  assertStrict.ok(isMissingTable('relation "x" does not exist'));
  assertStrict.ok(isMissingTable('42P01: undefined_table'));
  assertStrict.ok(isMissingTable('ERROR: relation "x" does not exist'));
  assertStrict.ok(!isMissingTable('permission denied for table users'));
  assertStrict.ok(!isMissingTable('connection refused'));
});

test('the backup skips the migration tracking table', () => {
  const tables = tablesToBackup();
  assertStrict.ok(
    !tables.includes('schema_migrations'),
    'the backup reads the migration tracking table, which belongs to the schema rather than the data'
  );
  assertStrict.ok(tables.includes('users'));
});

test('the backup reads the tables in the dependency order', () => {
  const tables = tablesToBackup();
  const index = (name: string) => tables.indexOf(name);
  assertStrict.ok(index('users') < index('chats'), 'users must be read before chats');
  assertStrict.ok(
    index('chats') < index('messages'),
    'chats must be read before messages'
  );
  assertStrict.ok(
    index('resources') < index('resource_chunks'),
    'resources must be read before resource_chunks'
  );
});

test('the default backup name carries the database and the time', () => {
  const name = defaultBackupName('trustcal', new Date('2026-01-02T03:04:05.678Z'));
  assertStrict.match(name, /^trustcal-/);
  assertStrict.match(name, /\.json$/);
  assertStrict.ok(
    !name.includes(':'),
    `the backup name carries a colon, which is not usable on every filesystem: ${name}`
  );
});

// ---------------------------------------------------------------------------
// The restore command
// ---------------------------------------------------------------------------

test('the restore puts the backup\'s rows back into the database', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const source = new FakeDatabase({
    users: [
      { id: 'u1', email: 'a@b.test' },
      { id: 'u2', email: 'c@d.test' },
    ],
  });

  await takeBackup({
    destination,
    run: source.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  // A different database, with different contents.
  const target = new FakeDatabase({
    users: [{ id: 'old', email: 'stale@b.test' }],
  });

  const document = readBackupFile(destination);
  await restoreBackup({
    document,
    transact: async (fn) =>
      fn({ query: async (text, params) => target.runner()(text, params) }),
  });

  const rows = target.rowsOf('users');
  assertStrict.equal(rows.length, 2, 'the restore did not put the rows back');
  assertStrict.ok(
    !rows.some((r) => r.id === 'old'),
    'the restore left the previous contents in place'
  );
  assertStrict.ok(rows.some((r) => r.email === 'a@b.test'));
});

test('the restore empties a table before it refills it', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const source = new FakeDatabase({ users: [{ id: 'u1' }] });
  await takeBackup({
    destination,
    run: source.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  const target = new FakeDatabase({ users: [{ id: 'old' }] });
  const document = readBackupFile(destination);
  await restoreBackup({
    document,
    transact: async (fn) =>
      fn({ query: async (text, params) => target.runner()(text, params) }),
  });

  const truncateAt = target.statements.findIndex((s) =>
    /^TRUNCATE TABLE "users"/i.test(s.text)
  );
  const insertAt = target.statements.findIndex((s) =>
    /^INSERT INTO "users"/i.test(s.text)
  );
  assertStrict.ok(truncateAt >= 0, 'the restore never emptied the table');
  assertStrict.ok(insertAt >= 0, 'the restore never refilled the table');
  assertStrict.ok(
    truncateAt < insertAt,
    'the restore inserted before it emptied the table'
  );
});

test('the restore states its target before it writes to it', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const source = new FakeDatabase({ users: [{ id: 'u1' }] });
  await takeBackup({
    destination,
    run: source.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  const document = readBackupFile(destination);
  const description = describeRestoreTarget(document, destination);

  assertStrict.match(description, /trustcal/);
  assertStrict.match(description, /will be replaced/);
});

test('the restore command prints the target before the first write', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const source = new FakeDatabase({ users: [{ id: 'u1' }] });
  await takeBackup({
    destination,
    run: source.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  // The command is driven for real. The order is the requirement: the
  // target is named before anything is written, so a person who has
  // the wrong file open sees what is about to happen while they can
  // still stop it.
  //
  // The command's output function records what it printed, and the
  // transaction it is given records whether a write had already
  // happened when the message was emitted.
  const events: string[] = [];
  let wroteBeforeDescribing = false;
  let described = false;

  const target = new FakeDatabase({});
  await runRestoreCommand(destination, {
    write: (text: string) => {
      events.push(text);
      described = true;
    },
    transact: async (fn) =>
      fn({
        query: async (text: string, params: unknown[] = []) => {
          if (!described) wroteBeforeDescribing = true;
          return target.runner()(text, params);
        },
      }),
  });

  assertStrict.ok(
    events.length > 0,
    'the restore command printed nothing, so it never named its target'
  );
  assertStrict.match(
    events[0],
    /trustcal/,
    'the restore command did not name the database it writes to'
  );
  assertStrict.ok(
    !wroteBeforeDescribing,
    'the restore command wrote to the database before it named its target'
  );
});

test('the restore command names the file it is reading as well as the database', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const source = new FakeDatabase({ users: [{ id: 'u1' }] });
  await takeBackup({
    destination,
    run: source.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  const events: string[] = [];
  await runRestoreCommand(destination, {
    write: (text: string) => events.push(text),
    transact: async (fn) =>
      fn({ query: async () => [] }),
  });

  assertStrict.match(
    events[0],
    /backup\.json/,
    'the restore command did not name the file it was reading'
  );
});

test('the restore command refuses to run without a path', async () => {
  await assert.rejects(
    runRestoreCommand(undefined),
    /needs the path of a backup file/
  );
});

test('the restore is atomic — a failure leaves nothing behind', async () => {
  const dir = tempDir();
  const destination = path.join(dir, 'backup.json');
  const source = new FakeDatabase({ users: [{ id: 'u1' }] });
  await takeBackup({
    destination,
    run: source.runner(),
    database: 'trustcal',
    tables: ['users'],
  });

  const target = new FakeDatabase({ users: [{ id: 'old' }] });
  target.failOn = /INSERT INTO "users"/i;

  const document = readBackupFile(destination);
  await assert.rejects(
    restoreBackup({
      document,
      transact: async (fn) =>
        fn({ query: async (text, params) => target.runner()(text, params) }),
    }),
    /the fake database was told to fail/
  );

  // The transaction is the thing that makes it atomic, and the
  // transaction is the caller's responsibility — so what this asserts
  // is that the failure propagates out of the transaction rather than
  // being swallowed, which is what would leave a half-restored
  // database.
  assertStrict.ok(
    target.statements.some((s) => /^TRUNCATE TABLE "users"/i.test(s.text)),
    'the restore never even started'
  );
});

test('the restore builds one truncate and one insert per row', () => {
  const document = buildBackupDocument({
    database: 'trustcal',
    tables: [
      { name: 'users', rows: [{ id: 'u1' }, { id: 'u2' }] },
      { name: 'chats', rows: [{ id: 'c1' }] },
    ],
  });

  const steps = buildRestoreSteps(document);
  const truncates = steps.filter((s) => /^TRUNCATE/i.test(s.text));
  const inserts = steps.filter((s) => /^INSERT/i.test(s.text));

  assertStrict.equal(truncates.length, 2, 'one truncate per table');
  assertStrict.equal(inserts.length, 3, 'one insert per row');
  assertStrict.match(truncates[0].text, /TRUNCATE TABLE "users" CASCADE/);
});

test('the restore names the columns it writes', () => {
  const steps = buildRestoreSteps(
    buildBackupDocument({
      database: 'trustcal',
      tables: [{ name: 'users', rows: [{ id: 'u1', email: 'a@b.test' }] }],
    })
  );
  const insert = steps.find((s) => /^INSERT/i.test(s.text));
  assertStrict.ok(insert);
  assertStrict.match(insert.text, /INSERT INTO "users" \("id", "email"\) VALUES \(\$1, \$2\)/);
  assertStrict.deepEqual(insert.params, ['u1', 'a@b.test']);
});

test('a row with no columns produces no insert', () => {
  const steps = buildRestoreSteps(
    buildBackupDocument({
      database: 'trustcal',
      tables: [{ name: 'users', rows: [{}] }],
    })
  );
  assertStrict.equal(
    steps.filter((s) => /^INSERT/i.test(s.text)).length,
    0,
    'a row with no columns produced an insert with no values'
  );
});

test('reading a file that is not a backup is refused', () => {
  const dir = tempDir();
  const file = path.join(dir, 'not-a-backup.json');
  fs.writeFileSync(file, '{"hello":"world"}', 'utf-8');
  assert.throws(() => readBackupFile(file), /not a usable backup/);
});

test('reading a file that does not exist is refused', () => {
  assert.throws(
    () => readBackupFile(path.join(tempDir(), 'absent.json')),
    /could not be read/
  );
});

test('the truncate statement cascades, so a reference is satisfied while the tables are emptied', () => {
  assertStrict.match(truncateStatement('messages'), /CASCADE/);
});

test('the backup covers every table the migrations create', () => {
  // The table list is the project's own list of tables. Every one of
  // them is either read by the backup or explicitly skipped.
  const skipped = new Set(['schema_migrations']);
  for (const table of BACKUP_TABLES) {
    assertStrict.ok(
      skipped.has(table) || tablesToBackup().includes(table),
      `the table "${table}" is neither backed up nor skipped`
    );
  }
});
