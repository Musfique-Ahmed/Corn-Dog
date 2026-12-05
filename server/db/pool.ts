import { Pool } from 'pg';
import { config } from '../config';
import { log } from '../logger';

export const pool = new Pool({
  connectionString: config.database.url,
  host: config.database.host,
  port: config.database.port,
  user: config.database.user,
  password: config.database.password,
  database: config.database.name,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

pool.on('error', (err) => {
  log.error('pg pool error', { err: err.message });
});

/**
 * Detects whether the database is reachable.
 *
 * F3-T11 — the connection is released on **every** path.
 *
 * The release used to sit after the query, inside the `try`, so a
 * failed query skipped it: the client stayed checked out of the pool
 * and nothing ever returned it. A database that is down is exactly
 * when the probes run most often — the readiness probe polls, the
 * orchestrator polls, the health check polls — so a database that
 * stays down for a few hundred probes exhausts the pool's ten
 * connections, and the pool can no longer serve anything else. The
 * diagnostic path consumed the resource it was diagnosing.
 *
 * The `finally` is what makes the release unconditional. Releasing in
 * a `finally` is the whole point of a `finally`: it runs on the path
 * that throws as well as on the path that does not.
 */
export async function pingDatabase(): Promise<boolean> {
  let c: import('pg').PoolClient | null = null;
  try {
    c = await pool.connect();
    await c.query('SELECT 1');
    return true;
  } catch (err) {
    log.warn('database ping failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    // A client that was never acquired is not released — `release` on
    // a null client would throw and hide the original fault.
    if (c) {
      try {
        c.release();
      } catch (err) {
        // A release that fails must not replace the answer the caller
        // is waiting for. The connection is broken either way; the
        // pool discards it.
        log.warn('database ping could not release its connection', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

export async function withTransaction<T>(
  fn: (client: import('pg').PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export async function query<T = Record<string, unknown>>(
  text: string,
  params?: unknown[]
): Promise<T[]> {
  const res = await pool.query(text, params as never[]);
  return res.rows as T[];
}
