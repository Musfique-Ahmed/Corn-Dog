import path from 'path';
import { config } from '../server/config';
import { log } from '../server/logger';
import { pool, query } from '../server/db/pool';
import { takeBackup, defaultBackupName } from '../server/backup/backup';

/**
 * F3-T10 — the backup command.
 *
 *   npm run db:backup -- [path]
 *
 * With no path, the backup is written to `data/backups/` with a name
 * derived from the database and the time. With a path, the backup is
 * written there — the path is resolved against the working directory,
 * so a relative path means what the person who typed it meant.
 *
 * The command prints where the backup went. A backup that is taken
 * but not reported is a backup nobody knows to restore.
 */
export async function runBackupCommand(
  destination?: string,
  now: Date = new Date()
): Promise<string> {
  const target = destination
    ? path.resolve(destination)
    : path.resolve(
        config.storage.root,
        'backups',
        defaultBackupName(config.database.name, now)
      );

  const result = await takeBackup({
    destination: target,
    // The project's own query wrapper, which returns the rows rather
    // than the driver's result envelope.
    run: (text, params) => query(text, params),
    database: config.database.name,
    createdAt: now,
  });

  log.info('backup written', {
    path: result.path,
    tables: result.document.tables.length,
    rows: result.rowCount,
  });
  // The path is printed on its own line as well as being in the log,
  // so that `npm run db:backup` is useful to a person reading the
  // terminal and not only to a log collector.
  console.log(result.path);

  return result.path;
}

if (require.main === module) {
  (async () => {
    try {
      await runBackupCommand(process.argv[2]);
      await pool.end();
      process.exit(0);
    } catch (err) {
      log.error('backup failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      await pool.end();
      process.exit(1);
    }
  })();
}
