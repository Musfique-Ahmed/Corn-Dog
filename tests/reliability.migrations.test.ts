import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  runMigrations,
  findTransactionStatements,
  MigrationFailedError,
  type MigrationClient,
} from '../scripts/migrate';

/**
 * F3-T13 — a migration is applied exactly once, or not at all.
 *
 * The defect this covers was subtle and quiet.
 *
 * The runner opens a transaction per file:
 *
 *     BEGIN
 *       <the file's statements>
 *       INSERT INTO schema_migrations …
 *     COMMIT
 *
 * But eight of the migration files carried their **own** `COMMIT;` at
 * the end. In Postgres a `COMMIT` inside an open transaction is not a
 * warning like `BEGIN` is — it actually commits. So the file's own
 * `COMMIT` ended the runner's transaction, and the tracking insert
 * that followed ran in a **separate** transaction. A failure in that
 * window left the schema changed and the migration unrecorded — and
 * the next boot applied the migration again, on top of a schema that
 * already had it.
 *
 * The fix is two-sided:
 *
 *   1. The files no longer carry their own transaction control.
 *   2. `findTransactionStatements` is the guard that keeps it that
 *      way, so a contributor who adds one gets a failing test rather
 *      than a silent corruption.
 *
 * The suite must not depend on a live database, so the runner's
 * transaction discipline is exercised through its injected client: the
 * shipped code — the statements it issues and the order it issues
 * them in — is what runs against a fake, not a copy of it.
 */

// ---------------------------------------------------------------------------
// The fake database
// ---------------------------------------------------------------------------

/**
 * A statement the fake database was asked to run.
 */
interface RecordedStatement {
  /** The statement's text. */
  text: string;
  /** The values it was given, if any. */
  params?: unknown[];
}

/**
 * The SQL keywords a statement may begin with.
 *
 * The fake uses this to model one behaviour of a real database: an
 * unparseable statement is a **syntax error**, and the statement
 * fails. A fake that accepted everything would let a test that
 * expects a migration to fail part-way never reach the runner's
 * failure path — and the test would then pass for the wrong reason.
 */
const STATEMENT_LEADERS = [
  'CREATE',
  'ALTER',
  'DROP',
  'INSERT',
  'UPDATE',
  'DELETE',
  'SELECT',
  'SET',
  'GRANT',
  'REVOKE',
  'COMMENT',
  'DO',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'VACUUM',
  'ANALYZE',
  'TRUNCATE',
  'COPY',
  'WITH',
];

/**
 * A fake database connection that records what it was asked to do.
 *
 * It models the two behaviours the tests depend on:
 *
 *   1. **A `COMMIT` inside an open transaction ends it.** A file that
 *      carries its own `COMMIT` therefore ends the runner's
 *      transaction, and everything the runner does afterwards happens
 *      outside it — which is exactly what the fake reproduces.
 *
 *   2. **An unparseable statement is a syntax error.** A statement
 *      whose leading word is not a SQL keyword fails the way a real
 *      database fails, so the runner's failure path actually runs.
 */
class FakeDatabase {
  /** Every statement that was run, in order. */
  readonly statements: RecordedStatement[] = [];
  /** The migrations the database believes are applied. */
  readonly applied = new Set<string>();
  /** Whether a transaction is open. */
  private inTransaction = false;
  /** The statements of the transaction that is open, if any. */
  private transactionBody: RecordedStatement[] = [];
  /** The statements that ran inside a transaction. */
  private readonly transactionalSet = new Set<RecordedStatement>();

  /**
   * The statements that were run outside any transaction.
   *
   * These are the ones that are *not* covered by the runner's
   * rollback guarantee — the ones that survive a failure.
   */
  outsideTransaction(): RecordedStatement[] {
    return this.statements.filter((s) => !this.transactionalSet.has(s));
  }

  /**
   * The client handed to the runner.
   */
  readonly client: MigrationClient = {
    query: async (text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> => {
      const statement: RecordedStatement = { text, params };
      this.statements.push(statement);
      const trimmed = text.trim();

      if (trimmed === 'BEGIN') {
        this.inTransaction = true;
        this.transactionBody = [];
        return { rows: [] };
      }

      if (trimmed === 'COMMIT') {
        // Postgres: a COMMIT inside an open transaction ends it. If
        // no transaction is open it is a no-op with a warning.
        this.markTransactional();
        this.inTransaction = false;
        this.transactionBody = [];
        return { rows: [] };
      }

      if (trimmed === 'ROLLBACK') {
        this.markTransactional();
        this.inTransaction = false;
        this.transactionBody = [];
        return { rows: [] };
      }

      if (this.inTransaction) {
        this.transactionalSet.add(statement);
        this.transactionBody.push(statement);
      }

      // The tracking insert and the "is it applied?" lookup.
      if (/INSERT INTO schema_migrations/i.test(text)) {
        const filename = (params ?? [])[0];
        if (typeof filename === 'string') this.applied.add(filename);
        return { rows: [] };
      }
      if (/SELECT 1 FROM schema_migrations/i.test(text)) {
        const filename = (params ?? [])[0];
        if (typeof filename === 'string' && this.applied.has(filename)) {
          return { rows: [{ '?column?': 1 }] };
        }
        return { rows: [] };
      }

      // A file's body arrives as one statement. Every statement in it
      // must be parseable, or the whole file fails — which is how a
      // real database behaves.
      for (const piece of splitStatements(text)) {
        const leader = piece.split(/\s+/)[0]?.toUpperCase() ?? '';
        if (!STATEMENT_LEADERS.includes(leader)) {
          throw new Error(`syntax error at or near "${piece.split(/\s+/)[0]}"`);
        }
      }

      return { rows: [] };
    },
  };

  /** Marks the open transaction's statements as transactional. */
  private markTransactional(): void {
    for (const statement of this.transactionBody) {
      this.transactionalSet.add(statement);
    }
  }
}

/**
 * Splits a SQL body into its statements.
 *
 * A statement ends at a semicolon or at a blank line. The dollar-
 * quoted regions are kept whole, because a `DO $$ … $$;` block is one
 * statement even though it contains semicolons.
 */
function splitStatements(sql: string): string[] {
  const pieces: string[] = [];
  let current = '';
  let inDollarQuote = false;
  let tag = '';

  for (const line of sql.split(/\r?\n/)) {
    if (!inDollarQuote) {
      const opener = line.match(/\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$/);
      if (opener) {
        inDollarQuote = true;
        tag = opener[0];
      }
    } else if (line.includes(tag)) {
      inDollarQuote = false;
      tag = '';
    }

    current += line + '\n';
    if (!inDollarQuote && line.trimEnd().endsWith(';')) {
      const piece = current.trim();
      if (piece) pieces.push(piece);
      current = '';
    }
  }

  const rest = current.trim();
  if (rest) pieces.push(rest);
  return pieces;
}

// ---------------------------------------------------------------------------
// The migration files carry no transaction control
// ---------------------------------------------------------------------------

/**
 * The migration files, found by walking up to the project root.
 */
function migrationsDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, 'db', 'migrations');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('the migrations directory was not found');
}

test('no migration file carries its own transaction control', () => {
  const dir = migrationsDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assertStrict.ok(files.length > 0, 'no migration files were found');

  const problems: string[] = [];
  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf-8');
    problems.push(...findTransactionStatements(sql, file));
  }

  assertStrict.deepEqual(
    problems,
    [],
    `migration files carry transaction control:\n${problems.join('\n')}`
  );
});

test('the transaction guard names the file and the line', () => {
  const sql = ['-- a comment', 'CREATE TABLE t (id INT);', 'COMMIT;', ''].join('\n');
  const problems = findTransactionStatements(sql, '099_example.sql');
  assertStrict.equal(problems.length, 1);
  assertStrict.match(problems[0], /099_example\.sql:3/);
  assertStrict.match(problems[0], /COMMIT/);
});

test('the transaction guard accepts a PL/pgSQL block', () => {
  // `DO $$ BEGIN … END$$;` is a block, not a transaction. The `BEGIN`
  // inside it stands alone on its own line, so the guard has to
  // recognise the dollar-quoted region rather than the word.
  const sql = [
    'DO $$',
    'BEGIN',
    '  IF NOT EXISTS (SELECT 1) THEN',
    '    ALTER TABLE t ADD CONSTRAINT c CHECK (x > 0);',
    '  END IF;',
    'END$$;',
    '',
  ].join('\n');
  assertStrict.deepEqual(findTransactionStatements(sql, '099_example.sql'), []);
});

test('the transaction guard accepts a dollar-quoted tag', () => {
  const sql = [
    'CREATE OR REPLACE FUNCTION f() RETURNS void AS $body$',
    'BEGIN',
    '  RETURN;',
    'END;',
    '$body$;',
    '',
  ].join('\n');
  assertStrict.deepEqual(findTransactionStatements(sql, '099_example.sql'), []);
});

test('the transaction guard reports a ROLLBACK as well as a COMMIT', () => {
  const sql = ['ROLLBACK;', ''].join('\n');
  const problems = findTransactionStatements(sql, '099_example.sql');
  assertStrict.equal(problems.length, 1);
  assertStrict.match(problems[0], /ROLLBACK/);
});

test('the transaction guard reports a START TRANSACTION', () => {
  const sql = ['START TRANSACTION;', ''].join('\n');
  const problems = findTransactionStatements(sql, '099_example.sql');
  assertStrict.equal(problems.length, 1);
  assertStrict.match(problems[0], /START TRANSACTION/);
});

// ---------------------------------------------------------------------------
// The runner applies each file exactly once
// ---------------------------------------------------------------------------

test('a migration is applied and recorded once, and not re-applied', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-mig-'));
  const file = '001_example.sql';
  fs.writeFileSync(path.join(dir, file), 'CREATE TABLE example (id INT);\n');

  const db = new FakeDatabase();
  const connect = async (): Promise<MigrationClient> => db.client;

  const first = await runMigrations({ strict: true }, { ping: async () => true, connect, migrationsDir: dir });
  assertStrict.deepEqual(first.applied, [file], 'the first run did not apply the file');
  assertStrict.deepEqual(first.skipped, [], 'the first run skipped the file');

  const second = await runMigrations({ strict: true }, { ping: async () => true, connect, migrationsDir: dir });
  assertStrict.deepEqual(second.applied, [], 'the second run applied the file again');
  assertStrict.deepEqual(second.skipped, [file], 'the second run did not record the file as applied');

  // The file's statements ran exactly once in total.
  const runs = db.statements.filter((s) => /CREATE TABLE example/.test(s.text));
  assertStrict.equal(runs.length, 1, `the file's statements ran ${runs.length} times`);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('the tracking insert happens inside the migration transaction', async () => {
  // The tracking insert is what makes the migration "applied once".
  // If it ran outside the transaction, a failure between the two
  // would leave the schema changed and the migration unrecorded.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-mig-'));
  fs.writeFileSync(path.join(dir, '001_example.sql'), 'CREATE TABLE example (id INT);\n');

  const db = new FakeDatabase();
  await runMigrations(
    { strict: true },
    { ping: async () => true, connect: async () => db.client, migrationsDir: dir }
  );

  const insertIndex = db.statements.findIndex((s) =>
    /INSERT INTO schema_migrations/i.test(s.text)
  );
  const beginIndex = db.statements.findIndex((s) => s.text.trim() === 'BEGIN');
  const commitIndex = db.statements.findIndex((s) => s.text.trim() === 'COMMIT');

  assertStrict.ok(beginIndex >= 0, 'the runner did not open a transaction');
  assertStrict.ok(insertIndex > beginIndex, 'the tracking insert ran before the transaction opened');
  assertStrict.ok(
    insertIndex < commitIndex,
    'the tracking insert ran after the transaction committed'
  );

  fs.rmSync(dir, { recursive: true, force: true });
});

test('a migration that fails part-way leaves none of its changes behind', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-mig-'));
  fs.writeFileSync(
    path.join(dir, '001_example.sql'),
    'CREATE TABLE example (id INT);\nTHIS IS NOT SQL;\n'
  );

  const db = new FakeDatabase();

  await assertStrict.rejects(
    () =>
      runMigrations(
        { strict: true },
        { ping: async () => true, connect: async () => db.client, migrationsDir: dir }
      ),
    (err: unknown) => {
      assertStrict.ok(err instanceof MigrationFailedError, `the failure raised ${err?.constructor?.name}`);
      assertStrict.equal((err as MigrationFailedError).filename, '001_example.sql');
      return true;
    }
  );

  // The migration was not recorded, so the next run applies it again.
  assertStrict.ok(
    !db.applied.has('001_example.sql'),
    'the failed migration was recorded as applied'
  );

  // The transaction was rolled back, and the rollback happened after
  // the failure.
  const rollbackIndex = db.statements.findIndex((s) => s.text.trim() === 'ROLLBACK');
  assertStrict.ok(rollbackIndex >= 0, 'the failed migration was not rolled back');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failing migration does not record itself as applied', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-mig-'));
  fs.writeFileSync(path.join(dir, '001_example.sql'), 'THIS IS NOT SQL;\n');

  const db = new FakeDatabase();
  await assertStrict.rejects(() =>
    runMigrations(
      { strict: true },
      { ping: async () => true, connect: async () => db.client, migrationsDir: dir }
    )
  );

  assertStrict.equal(db.applied.size, 0, 'the failed migration was recorded');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failing migration names the file that failed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-mig-'));
  fs.writeFileSync(path.join(dir, '007_broken.sql'), 'THIS IS NOT SQL;\n');

  const db = new FakeDatabase();
  await assertStrict.rejects(
    () =>
      runMigrations(
        { strict: true },
        { ping: async () => true, connect: async () => db.client, migrationsDir: dir }
      ),
    (err: unknown) => {
      assertStrict.ok(err instanceof Error);
      assertStrict.match(err.message, /007_broken\.sql/);
      return true;
    }
  );

  fs.rmSync(dir, { recursive: true, force: true });
});

test('a rollback that itself fails does not replace the original fault', async () => {
  // The rollback can fail when the transaction has already been ended
  // — which is exactly what a file's own `COMMIT` used to cause. A
  // rollback that throws would replace the original fault with its
  // own, and the original fault is the one that says what actually
  // went wrong.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-mig-'));
  fs.writeFileSync(path.join(dir, '001_example.sql'), 'CREATE TABLE example (id INT);\n');

  let rollbackAttempts = 0;
  const client: MigrationClient = {
    query: async (text: string, params?: unknown[]) => {
      const trimmed = text.trim();
      if (trimmed === 'BEGIN') return { rows: [] };
      if (trimmed === 'ROLLBACK') {
        rollbackAttempts += 1;
        throw new Error('the rollback failed because the transaction was already ended');
      }
      if (/INSERT INTO schema_migrations/i.test(text)) {
        throw new Error('the original fault: the tracking insert failed');
      }
      return { rows: [] };
    },
  };

  await assertStrict.rejects(
    () =>
      runMigrations(
        { strict: true },
        { ping: async () => true, connect: async () => client, migrationsDir: dir }
      ),
    (err: unknown) => {
      assertStrict.ok(err instanceof MigrationFailedError);
      assertStrict.match(
        (err as MigrationFailedError).message,
        /the original fault/,
        'the rollback fault replaced the original fault'
      );
      return true;
    }
  );

  assertStrict.equal(rollbackAttempts, 1, 'the rollback was not attempted');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file that carries its own COMMIT is caught by the guard', async () => {
  // The guard is what keeps the removal durable. This asserts that a
  // file with the defect is *reported*, so the test that scans the
  // real migration directory fails if one comes back.
  const sql = ['CREATE TABLE t (id INT);', 'COMMIT;', ''].join('\n');
  const problems = findTransactionStatements(sql, '099_regression.sql');
  assertStrict.ok(
    problems.length > 0,
    'a migration file carrying its own COMMIT was not reported'
  );
});

test('the runner applies the files in order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-mig-'));
  fs.writeFileSync(path.join(dir, '002_second.sql'), 'CREATE TABLE second (id INT);\n');
  fs.writeFileSync(path.join(dir, '001_first.sql'), 'CREATE TABLE first (id INT);\n');
  fs.writeFileSync(path.join(dir, '010_tenth.sql'), 'CREATE TABLE tenth (id INT);\n');

  const db = new FakeDatabase();
  const report = await runMigrations(
    { strict: true },
    { ping: async () => true, connect: async () => db.client, migrationsDir: dir }
  );

  assertStrict.deepEqual(report.applied, [
    '001_first.sql',
    '002_second.sql',
    '010_tenth.sql',
  ]);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('the runner releases its connection', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-mig-'));
  fs.writeFileSync(path.join(dir, '001_example.sql'), 'CREATE TABLE example (id INT);\n');

  let released = false;
  const client: MigrationClient = {
    query: async () => ({ rows: [] }),
    release: () => {
      released = true;
    },
  } as unknown as MigrationClient;

  await runMigrations(
    { strict: true },
    { ping: async () => true, connect: async () => client, migrationsDir: dir }
  );

  assertStrict.equal(released, true, 'the connection was not released');

  fs.rmSync(dir, { recursive: true, force: true });
});
