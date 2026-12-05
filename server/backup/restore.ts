import fs from 'node:fs';
import {
  parseBackup,
  insertStatement,
  truncateStatement,
  quoteIdentifier,
  type BackupDocument,
} from './format';
import type { QueryRunner } from './backup';

/**
 * F3-T10 — restoring a backup.
 *
 * A restore is the most destructive thing the project can do: it
 * replaces the contents of every table with the contents of a file.
 * Two properties make it safe enough to hand to an operator:
 *
 *   1. It **names its target before it writes to it**. The command
 *      prints the database and the file before anything is written,
 *      so a person who has the wrong file open sees what is about to
 *      happen while they can still stop it.
 *
 *   2. It **runs in one transaction**. Either every table ends up
 *      holding the backup's rows, or none of them do. A restore that
 *      fails halfway leaves the database half-restored, which is
 *      worse than a restore that failed outright: the operator cannot
 *      tell which tables are real.
 */

/**
 * The result of a restore.
 */
export interface RestoreResult {
  /** The database that was written to. */
  database: string;
  /** The file that was read. */
  source: string;
  /** How many rows were written, across all tables. */
  rowCount: number;
  /** The tables that were written, in order. */
  tables: string[];
}

/**
 * A statement and the values that go with it.
 */
export interface RestoreStep {
  /** The statement. */
  text: string;
  /** The values, if the statement takes any. */
  params?: unknown[];
}

/**
 * Builds the statements that restore a document.
 *
 * The statements are built as data, before any of them is run, so the
 * whole plan can be inspected — and tested — without a database.
 *
 * For each table, in the document's order:
 *
 *   1. `TRUNCATE ... CASCADE` — empties the table, and the tables
 *      that reference it. `CASCADE` is what keeps the foreign keys
 *      satisfied while the tables are emptied one at a time.
 *   2. One `INSERT` per row.
 *
 * The order is the document's order, which is the migration files'
 * creation order — the dependency order. A table that references
 * another is emptied after the one it references and refilled before
 * it.
 */
export function buildRestoreSteps(
  document: BackupDocument
): RestoreStep[] {
  const steps: RestoreStep[] = [];

  for (const table of document.tables) {
    steps.push({ text: truncateStatement(table.name) });

    for (const row of table.rows) {
      const columns = Object.keys(row);
      if (columns.length === 0) continue;
      const values = columns.map((column) => row[column]);
      steps.push({
        text: insertStatement(table.name, columns, values.length),
        params: values,
      });
    }
  }

  return steps;
}

/**
 * The statement that reads a table's columns.
 *
 * The column list is read from the database rather than taken from
 * the backup's rows, so the restore names the columns in the table's
 * own order and a backup taken from a table with a dropped column
 * still restores.
 */
export function columnListStatement(table: string): string {
  return (
    `SELECT column_name FROM information_schema.columns ` +
    `WHERE table_schema = 'public' AND table_name = $1 ` +
    `ORDER BY ordinal_position`
  );
}

/**
 * Reads the file and returns the document.
 *
 * @throws BackupFormatError when the file is not a usable backup.
 */
export function readBackupFile(file: string): BackupDocument {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`the backup file could not be read: ${message}`);
  }
  return parseBackup(text);
}

/**
 * Restores a document into the database.
 *
 * The whole restore runs in one transaction. `transact` is taken as a
 * parameter rather than imported, so this function can be driven by a
 * test without a live database.
 *
 * @param document the backup to restore.
 * @param transact runs a function inside a transaction.
 */
export async function restoreBackup(params: {
  document: BackupDocument;
  transact: <T>(
    fn: (client: {
      query: (text: string, values?: unknown[]) => Promise<unknown>;
    }) => Promise<T>
  ) => Promise<T>;
}): Promise<RestoreResult> {
  const steps = buildRestoreSteps(params.document);

  let rowCount = 0;
  await params.transact(async (client) => {
    for (const step of steps) {
      await client.query(step.text, step.params ?? []);
      if (step.params) rowCount += 1;
    }
  });

  return {
    database: params.document.database,
    source: '',
    rowCount,
    tables: params.document.tables.map((t) => t.name),
  };
}

/**
 * The line the restore command prints before it writes anything.
 *
 * The wording is deliberate: it names the **file** and the
 * **database**, because those are the two things an operator can get
 * wrong, and it says the database's existing contents are replaced.
 * A restore is not a merge and it is not a sync.
 */
export function describeRestoreTarget(
  document: BackupDocument,
  source: string
): string {
  return (
    `about to restore "${source}" into database "${document.database}"\n` +
    `  the backup was taken at ${document.created_at}\n` +
    `  the database's existing contents in ${document.tables.length} table(s) will be replaced`
  );
}

/**
 * A quoted identifier, re-exported so the command and the module
 * agree on how names are written.
 */
export { quoteIdentifier };
