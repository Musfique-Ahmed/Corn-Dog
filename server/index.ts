import { config, assertProductionConfig } from './config';
import { ensureStorageDirs } from './storage';
import { runMigrations } from '../scripts/migrate';
import { pingDatabase, pool } from './db/pool';
import { gateStartup } from './startup';
import { installSignalHandlers, installRejectionHandler, inFlight } from './shutdown';
import { notificationBus } from './notifications/bus';
import { log } from './logger';
import { createApp } from './app';
import type { Server } from 'node:http';

// F2-T8 — a production deployment that is missing a required variable
// refuses to start, and the refusal names the variable. The check runs
// before the migrations, so a misconfigured deployment does not touch
// the database before it is refused.
assertProductionConfig();

ensureStorageDirs();

const app = createApp();

async function main() {
  // F3-T1 — the server only serves traffic it can serve. The
  // reachability check runs before the migrations and before the
  // server listens, so a process that cannot serve never starts.
  await gateStartup({
    reachable: pingDatabase,
    migrate: async () => {
      // F3-T13 — the runner reports what it applied and what it
      // skipped. The gate does not need the report; the run's own log
      // already names each file.
      await runMigrations({ strict: true });
    },
    describeDatabase: () =>
      `${config.database.host}:${config.database.port}/${config.database.name}`,
  });

  const server: Server = app.listen(config.server.port, config.server.host, () => {
    log.info(`TrustCal server listening`, {
      host: config.server.host,
      port: config.server.port,
    });
    log.info(`AI runtime`, {
      backend: config.ai.backend,
      base_url: config.runtimeBaseUrl,
      chat: config.chatModel,
    });
    log.info(`Database`, {
      host: config.database.host,
      port: config.database.port,
      db: config.database.name,
    });
  });

  // F3-T3 — the process stops when it is asked. The handlers are
  // installed once the server exists, so the drain has something to
  // close and the port is released rather than held by a process that
  // is on its way out.
  //
  // F3-T12 — the same dependencies serve the unhandled-rejection
  // handler, so a rejected promise drains the server in order rather
  // than killing the process where it stands.
  const shutdownDeps = {
    server,
    endStreams: () => notificationBus.shutdown(),
    abortInFlight: () => {
      inFlight.abortAll();
    },
    releasePool: async () => {
      await pool.end();
    },
  };
  installSignalHandlers(shutdownDeps);
  installRejectionHandler(shutdownDeps);
}

main().catch((err) => {
  log.error('server start failed', { err: err instanceof Error ? err.message : String(err) });
  // F3-T1 — the pool is released before the process exits, so a failed
  // start does not leave the connection hanging.
  pool.end().catch(() => {});
  process.exit(1);
});
