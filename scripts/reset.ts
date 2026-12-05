import { log } from '../server/logger';
import { pool } from '../server/db/pool';

/**
 * Destroys and recreates the trustcal database. Requires the postgres superuser
 * because we drop the entire database. The user must explicitly invoke this.
 */
export async function resetDatabase(): Promise<void> {
  log.warn('DESTRUCTIVE: dropping trustcal database and recreating empty');
  const { Client } = await import('pg');
  const admin = new Client({
    host: process.env.DATABASE_HOST || 'localhost',
    port: Number(process.env.DATABASE_PORT || 5433),
    user: process.env.DATABASE_USER || 'postgres',
    password: process.env.DATABASE_PASSWORD || 'postgres',
    database: 'postgres',
  });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS trustcal`);
  await admin.query(`CREATE DATABASE trustcal`);
  await admin.end();
  log.info('reset complete');
}

if (require.main === module) {
  (async () => {
    try {
      await resetDatabase();
      await pool.end();
      process.exit(0);
    } catch (err) {
      log.error('reset failed', { err: err instanceof Error ? err.message : String(err) });
      await pool.end();
      process.exit(1);
    }
  })();
}
