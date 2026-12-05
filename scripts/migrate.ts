import fs from 'fs';
import path from 'path';
import { config } from '../server/config';
import { log } from '../server/logger';
import { pool, pingDatabase } from '../server/db/pool';
import { DatabaseUnreachableError } from '../server/startup';

/**
 * How the migration runner behaves when the database cannot be
 * reached.
 *
 *   strict — raise. The server's start path and the manual migration
 *           command both use this: a process that cannot reach its
 *           database cannot do its work, and reporting success would
 *           turn a configuration error into a stream of runtime
 *           errors.
 *   lenient — log and return. Used by the paths that only want to
 *           know whether there is anything to apply.
 */
export interface MigrationOptions {
  /** Whether an unreachable database raises rather than returning. */
  strict?: boolean;
}

/**
 * F3-T13 — the connection the runner applies the migrations over.
 *
 * This is the subset of `pg`'s client the runner uses. It is declared
 * here, as an interface, so that the runner's *transaction
 * discipline* can be exercised without a live database: the shipped
 * code — the statements it issues and the order it issues them in —
 * is what runs against a fake, rather than a copy of it.
 *
 * This mirrors the shape `server/backup/backup.ts` already uses for
 * its query runner.
 */
export interface MigrationClient {
  /** Runs a statement and returns its rows. */
  query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/**
 * F3-T13 — the dependencies of the runner, all injectable.
 */
export interface MigrationDeps {
  /**
   * Whether the database can be reached.
   *
   * Defaults to the shared pool's own probe. Injecting it lets a test
   * reach the "unreachable" branch without a database.
   */
  ping?: () => Promise<boolean>;
  /**
   * The connection the migrations are applied over.
   *
   * Defaults to the shared pool. Injecting it lets a test observe the
   * exact statement sequence.
   */
  connect?: () => Promise<MigrationClient>;
  /**
   * The directory the migration files are read from.
   *
   * Defaults to `db/migrations` under the project root. Injecting it
   * lets a test supply its own migration files.
   */
  migrationsDir?: string;
  /**
   * Where the database is, for the refusal message.
   *
   * Defaults to the configured host, port and name.
   */
  describeDatabase?: () => string;
}

/**
 * F3-T13 — the transaction statements a migration file must not carry.
 *
 * The runner owns the transaction. A migration file that carries its
 * own `COMMIT` ends the runner's transaction early, and the tracking
 * insert that follows then runs in a *separate* transaction: a
 * failure between the two leaves the schema changed and the migration
 * unrecorded, so the next boot applies it again.
 *
 * The check below is a **guard against the defect returning**, not
 * the fix for it. The fix is that the files no longer carry these
 * statements. This guard is what makes the removal durable: a
 * contributor who adds a `COMMIT;` to a migration file gets a failing
 * test rather than a silent corruption.
 *
 * The pattern is deliberately anchored to a *statement* rather than
 * to the word: a `BEGIN`/`END` pair inside a PL/pgSQL `DO $$ … $$`
 * block is part of the block's syntax, not a transaction, and
 * stripping or rejecting it would break the file. So the match
 * requires the statement to stand alone on its own line, and the
 * PL/pgSQL forms — `BEGIN` with nothing after it on the line, or
 * `END;`/`END$$;` — are recognised and allowed.
 */
const TRANSACTION_STATEMENT = /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\b/i;

/**
 * F3-T13 — reports the transaction statements a SQL file carries.
 *
 * Only statements that stand alone on their own line are reported. A
 * PL/pgSQL `BEGIN` is written as the first token of a block:
 *
 *     DO $$
 *     BEGIN
 *       …
 *     END$$;
 *
 * Here `BEGIN` stands alone on its line too — so the PL/pgSQL form
 * must be excluded explicitly. The way to tell them apart is the
 * `DO $$` opener: a PL/pgSQL block always opens with a dollar-quoted
 * tag. This function therefore tracks dollar-quoted regions and
 * ignores anything inside them.
 *
 * @param sql the file's contents.
 * @param file the file's name, for the message.
 * @returns one message per offending statement; empty when the file
 *   carries none.
 */
export function findTransactionStatements(sql: string, file = '<sql>'): string[] {
  const problems: string[] = [];
  let inDollarQuote = false;
  let tag = '';

  const lines = sql.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (inDollarQuote) {
      // The block ends at its matching closing tag.
      if (line.includes(tag)) {
        inDollarQuote = false;
        tag = '';
      }
      continue;
    }

    // A dollar-quoted opener: `$$` or `$tag$`.
    const opener = line.match(/\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$/);
    if (opener) {
      inDollarQuote = true;
      tag = opener[0];
      continue;
    }

    const match = line.match(TRANSACTION_STATEMENT);
    if (!match) continue;

    // `BEGIN` alone on a line, outside a dollar-quoted block, is a
    // transaction statement. `START TRANSACTION` likewise.
    problems.push(
      `${file}:${i + 1} — "${line.trim()}" is a transaction statement. ` +
        'The migration runner owns the transaction; a file must not end it.'
    );
  }

  return problems;
}

/**
 * F3-T13 — the result of applying the migrations.
 */
export interface MigrationReport {
  /** The files that were applied by this run. */
  applied: string[];
  /** The files that were already recorded as applied. */
  skipped: string[];
}

/**
 * F3-T13 — the error a migration raised.
 *
 * It names the file, because "migration failed" without a file sends
 * an operator looking through sixteen files rather than one.
 */
export class MigrationFailedError extends Error {
  /** The file that failed. */
  readonly filename: string;
  /** The fault that caused it. */
  readonly cause: unknown;

  constructor(filename: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`migration ${filename} failed: ${detail}`);
    this.name = 'MigrationFailedError';
    this.filename = filename;
    this.cause = cause;
  }
}

/**
 * Applies SQL migrations from db/migrations in lexicographic order.
 * Tracks applied migrations in a schema_migrations table.
 *
 * F3-T1 — in strict mode an unreachable database raises rather than
 * returning normally. The runner used to log a warning and return,
 * so the server started with no database and every request failed at
 * runtime.
 *
 * F3-T13 — each migration is applied **exactly once or not at all**.
 *
 * The runner owns the transaction for each file: `BEGIN`, the
 * file's statements, the tracking insert, `COMMIT`. If any statement
 * fails, the transaction is rolled back and the migration is *not*
 * recorded, so the next run applies it from the beginning.
 *
 * Two things could break that, and both are now handled:
 *
 *   1. A file that carries its own `COMMIT` ends the runner's
 *      transaction early, orphaning the tracking insert. The files
 *      no longer carry one, and `findTransactionStatements` is the
 *      guard that keeps it that way.
 *
 *   2. The `ROLLBACK` in the failure path could itself fail — the
 *      transaction may already have been ended — and a rollback that
 *      throws would *replace* the original fault with the rollback's
 *      fault. The original fault is the one an operator needs, so it
 *      is preserved and the rollback's own failure is logged.
 */
export async function runMigrations(
  options: MigrationOptions = {},
  deps: MigrationDeps = {}
): Promise<MigrationReport> {
  const strict = options.strict ?? false;
  const ping = deps.ping ?? (() => pingDatabase());
  const describeDatabase =
    deps.describeDatabase ??
    (() => `${config.database.host}:${config.database.port}/${config.database.name}`);

  const ok = await ping();
  if (!ok) {
    if (strict) {
      log.error('database unreachable — refusing to apply migrations');
      throw new DatabaseUnreachableError(describeDatabase());
    }
    log.warn('database unreachable — skipping migrations');
    return { applied: [], skipped: [] };
  }

  const connect = deps.connect ?? (() => pool.connect() as unknown as Promise<MigrationClient>);
  const client = await connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const dir = deps.migrationsDir ?? path.resolve(config.projectRoot, 'db/migrations');
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const file of files) {
      const { rows } = await client.query(
        'SELECT 1 FROM schema_migrations WHERE filename = $1',
        [file]
      );
      if (rows.length > 0) {
        log.debug(`migration already applied: ${file}`);
        skipped.push(file);
        continue;
      }
      const sql = fs.readFileSync(path.join(dir, file), 'utf-8');
      log.info(`applying migration: ${file}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1)',
          [file]
        );
        await client.query('COMMIT');
        log.info(`migration applied: ${file}`);
        applied.push(file);
      } catch (e) {
        // The rollback can fail on its own — the transaction may
        // already have been ended, which is precisely what happens
        // when the file carried its own COMMIT. A rollback that
        // throws would replace the original fault, and the original
        // fault is the one that says what actually went wrong. So the
        // rollback's failure is logged and the original fault is
        // re-thrown.
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          log.warn('the migration rollback failed', {
            file,
            err:
              rollbackError instanceof Error
                ? rollbackError.message
                : String(rollbackError),
          });
        }
        throw new MigrationFailedError(file, e);
      }
    }

    return { applied, skipped };
  } finally {
    const releasable = client as { release?: () => void };
    if (typeof releasable.release === 'function') releasable.release();
  }
}

if (require.main === module) {
  (async () => {
    try {
      // F3-T1 — the manual command is strict: it reports the failure
      // in its exit status, so an automated deployment sequence can
      // act on it. A command that skips its work and reports success
      // cannot be used in such a sequence.
      await runMigrations({ strict: true });
      log.info('migrations complete');
      await pool.end();
      process.exit(0);
    } catch (err) {
      log.error('migration failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      await pool.end();
      process.exit(1);
    }
  })();
}
