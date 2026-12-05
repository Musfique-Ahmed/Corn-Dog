import path from 'path';
import { log } from '../server/logger';
import { pool, withTransaction } from '../server/db/pool';
import {
  readBackupFile,
  restoreBackup,
  describeRestoreTarget,
} from '../server/backup/restore';

/**
 * F3-T10 — the restore command.
 *
 *   npm run db:restore -- <path>
 *
 * The command **states its target before it writes to it**. The
 * database's name and the file's path are printed, along with a
 * statement that the database's contents are replaced rather than
 * merged, and only then is anything written.
 *
 * The reason is that a restore is irreversible and a person running
 * one has usually just lost something. The two things they can get
 * wrong — the file and the database — are both named, before the
 * first write, while they can still stop it.
 *
 * The path is required. A restore with no path would have to guess
 * which backup to restore, and the guess would be wrong at exactly
 * the moment it matters.
 */
export async function runRestoreCommand(
  source: string | undefined,
  opts: {
    write?: (text: string) => void;
    /**
     * The transaction the restore runs in.
     *
     * It is a parameter rather than an import so that the command can
     * be driven without a live database — which is what the test
     * suite has to do, and what a person running the command in an
     * environment without one would have to do too.
     */
    transact?: <T>(
      fn: (client: {
        query: (text: string, values?: unknown[]) => Promise<unknown>;
      }) => Promise<T>
    ) => Promise<T>;
  } = {}
): Promise<void> {
  const write = opts.write ?? ((text: string) => console.log(text));
  const transact = opts.transact ?? withTransaction;

  if (!source) {
    throw new Error(
      'a restore needs the path of a backup file: npm run db:restore -- <path>'
    );
  }

  const file = path.resolve(source);
  const document = readBackupFile(file);

  // The target is named before anything is written. This is the
  // requirement, so it happens before the first statement, not after
  // it.
  write(describeRestoreTarget(document, file));

  const result = await restoreBackup({
    document,
    transact,
  });

  log.info('restore complete', {
    path: file,
    database: result.database,
    tables: result.tables.length,
    rows: result.rowCount,
  });
  write(
    `restored ${result.rowCount} row(s) into ${result.tables.length} table(s) of "${result.database}"`
  );
}

if (require.main === module) {
  (async () => {
    try {
      await runRestoreCommand(process.argv[2]);
      await pool.end();
      process.exit(0);
    } catch (err) {
      log.error('restore failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      await pool.end();
      process.exit(1);
    }
  })();
}
