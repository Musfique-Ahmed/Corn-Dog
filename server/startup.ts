import { log } from './logger';

/**
 * F3-T1 — the startup gate.
 *
 * The server used to log a warning and start anyway when its database
 * was unreachable. The process then answered requests it could not
 * serve: the load balancer sent it traffic, every request failed at
 * runtime, and the operator was reading request errors rather than the
 * start failure that caused them.
 *
 * The gate lives in its own module so it can be exercised without
 * importing the bootstrap — importing `server/index.ts` would *run*
 * the bootstrap, which is exactly what the gate is meant to prevent.
 */

/**
 * The dependencies of the gate.
 */
export interface StartupGateDeps {
  /** Whether the database can be reached. */
  reachable: () => Promise<boolean>;
  /** Applies the migrations. */
  migrate: () => Promise<void>;
  /** Where the database is, for the message. */
  describeDatabase: () => string;
}

/**
 * The error thrown when the database cannot be reached.
 *
 * It names the database, because "the server did not start" without a
 * cause sends an operator looking in the wrong place — the process
 * prints this and exits, and the operator reads only the output.
 */
export class DatabaseUnreachableError extends Error {
  constructor(where: string) {
    super(
      `the database is unreachable at ${where}. The server will not start without it.`
    );
    this.name = 'DatabaseUnreachableError';
  }
}

/**
 * The server only serves traffic it can serve.
 *
 * The reachability check runs **before** the migrations and **before**
 * the server listens. The migrations run in strict mode, so a
 * database that becomes unreachable between the check and the
 * migration also stops the start — and a migration that cannot be
 * applied does the same.
 *
 * @throws DatabaseUnreachableError when the database cannot be reached.
 */
export async function gateStartup(deps: StartupGateDeps): Promise<void> {
  const reachable = await deps.reachable();
  if (!reachable) {
    const where = deps.describeDatabase();
    log.error('database unreachable — refusing to start', { database: where });
    throw new DatabaseUnreachableError(where);
  }
  await deps.migrate();
}
