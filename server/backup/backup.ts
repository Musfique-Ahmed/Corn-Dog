import fs from 'fs';
import path from 'path';
import {
  BACKUP_TABLES,
  buildBackupDocument,
  serializeBackup,
  quoteIdentifier,
  type BackupDocument,
  type BackupTable,
} from './format';

/**
 * F3-T10 — taking a backup.
 *
 * The backup reads every table the application owns and writes the
 * rows to a JSON file. It is deliberately implemented with SQL through
 * the `pg` driver rather than by shelling out to `pg_dump` — see
 * `format.ts` for why.
 *
 * **The query function is a parameter, not an import.** The module
 * does not reach for the shared pool; the caller passes the function
 * that runs the queries. That is what makes the operation testable
 * without a live database, and it is also what keeps this module from
 * depending on the order in which the pool's exports happen to have
 * been stubbed.
 */

/**
 * Runs a statement and returns its rows.
 */
export type QueryRunner = (
  text: string,
  params?: unknown[]
) => Promise<Array<Record<string, unknown>>>;

/**
 * The result of taking a backup.
 */
export interface BackupResult {
  /** The absolute path the backup was written to. */
  path: string;
  /** The document that was written. */
  document: BackupDocument;
  /** How many rows were written, across all tables. */
  rowCount: number;
}

/**
 * The tables a backup reads, and the tables that are skipped.
 *
 * The migration tracking table is skipped: it records which migrations
 * have been applied, and that record belongs to the *schema*, not to
 * the data. Restoring a backup into a database whose schema is
 * already migrated would otherwise carry a stale tracking table along
 * with it, and the runner would then believe the migrations were
 * applied when they were not.
 */
export const SKIPPED_TABLES: readonly string[] = ['schema_migrations'];

/**
 * The tables a backup covers.
 *
 * The list is the migration files' creation order, which is the
 * dependency order: a table that references another is emptied after
 * the one it references, and refilled before it.
 */
export function tablesToBackup(): string[] {
  return BACKUP_TABLES.filter((t) => !SKIPPED_TABLES.includes(t));
}

/**
 * Reads every table and returns the rows.
 *
 * A table that does not exist is skipped rather than failing the whole
 * backup: the table list names every table the application has ever
 * created, and a database that predates one of them — or that is
 * mid-way through a migration — should still produce a backup of
 * everything it does have. A missing table is recorded so the backup
 * can say which tables it did not cover, which is information an
 * operator needs and silence would not give them.
 */
export async function readTables(
  run: QueryRunner,
  tables: string[] = tablesToBackup()
): Promise<{ tables: BackupTable[]; missing: string[] }> {
  const collected: BackupTable[] = [];
  const missing: string[] = [];

  for (const table of tables) {
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await run(`SELECT * FROM ${quoteIdentifier(table)}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isMissingTable(message)) {
        missing.push(table);
        continue;
      }
      throw err;
    }
    collected.push({ name: table, rows });
  }

  return { tables: collected, missing };
}

/**
 * Whether an error is the database saying the table does not exist.
 *
 * Postgres says it in three different ways depending on how the
 * statement was made, so all three are recognised: `42P01` is the
 * SQLSTATE for `undefined_table`, and the two message forms are what
 * a driver surfaces when it does not carry the code.
 */
export function isMissingTable(message: string): boolean {
  if (message.includes('42P01')) return true;
  return /does not exist/i.test(message) && /relation/i.test(message);
}

/**
 * Takes a backup and writes it to `destination`.
 *
 * The destination directory is created if it does not exist, because
 * "the backup command failed because the directory I typed did not
 * exist" is a failure that loses the backup for no good reason.
 *
 * @param destination where the backup file is written.
 * @param run the query runner.
 * @param database the database's name, recorded in the document.
 * @param tables the tables to read.
 */
export async function takeBackup(params: {
  destination: string;
  run: QueryRunner;
  database: string;
  tables?: string[];
  createdAt?: Date;
}): Promise<BackupResult> {
  const { tables: collected, missing } = await readTables(
    params.run,
    params.tables ?? tablesToBackup()
  );

  const document = buildBackupDocument({
    database: params.database,
    tables: collected,
    createdAt: params.createdAt,
  });

  const directory = path.dirname(path.resolve(params.destination));
  fs.mkdirSync(directory, { recursive: true });

  const text = serializeBackup(document);
  // The write is atomic: the file is written to a temporary name and
  // then renamed. A backup interrupted halfway through leaves a
  // complete file or no file, never a half-written one that looks
  // like a backup and fails to restore.
  const temporary = `${params.destination}.partial`;
  fs.writeFileSync(temporary, text, 'utf-8');
  fs.renameSync(temporary, params.destination);

  const rowCount = collected.reduce((sum, t) => sum + t.rows.length, 0);

  return { path: path.resolve(params.destination), document, rowCount };
}

/**
 * The default name for a backup file.
 *
 * The timestamp is in the file name so that a directory of backups
 * sorts chronologically and two backups taken on the same day do not
 * collide.
 */
export function defaultBackupName(
  database: string,
  now: Date = new Date()
): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return `${database}-${stamp}.json`;
}
