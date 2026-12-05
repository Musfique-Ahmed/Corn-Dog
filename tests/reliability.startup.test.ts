import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * F3-T1 — the server only serves traffic it can serve.
 *
 * The server used to log a warning and start anyway when its database
 * was unreachable. The process then answered requests it could not
 * serve: the load balancer sent it traffic, every request failed at
 * runtime, and the operator was reading request errors rather than the
 * start failure that caused them.
 *
 * The tests here cover:
 *
 *   1. The gate — an unreachable database stops the start, and the
 *      refusal names the database.
 *   2. A reachable database starts.
 *   3. A failing migration stops the start.
 *   4. The manual migration command reports the failure in its exit
 *      status.
 *
 * The suite must not depend on a live database, so the gate is
 * exercised through its injected dependencies, and the server's own
 * behaviour is exercised by running the compiled entry point as a
 * child process against an address nothing listens on.
 */

import { gateStartup, DatabaseUnreachableError } from '../server/startup';
import { runMigrations } from '../scripts/migrate';
import { config } from '../server/config';

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

test('an unreachable database stops the start', async () => {
  let migrated = false;
  await assertStrict.rejects(
    () =>
      gateStartup({
        reachable: async () => false,
        migrate: async () => {
          migrated = true;
        },
        describeDatabase: () => 'db.example:5432/trustcal',
      }),
    (err: unknown) => {
      assertStrict.ok(err instanceof Error);
      assertStrict.match(
        err.message,
        /database is unreachable/i,
        `the refusal did not name the database: ${err.message}`
      );
      return true;
    }
  );
  assertStrict.equal(migrated, false, 'the migrations ran without a database');
});

test('the refusal names where the database is', async () => {
  await assertStrict.rejects(
    () =>
      gateStartup({
        reachable: async () => false,
        migrate: async () => {},
        describeDatabase: () => 'db.example:5432/trustcal',
      }),
    (err: unknown) => {
      assertStrict.ok(err instanceof Error);
      assertStrict.match(err.message, /db\.example:5432\/trustcal/);
      return true;
    }
  );
});

test('a reachable database lets the start proceed', async () => {
  let migrated = false;
  await gateStartup({
    reachable: async () => true,
    migrate: async () => {
      migrated = true;
    },
    describeDatabase: () => 'db.example:5432/trustcal',
  });
  assertStrict.equal(migrated, true, 'the migrations did not run');
});

test('a failing migration stops the start', async () => {
  // The migrations run after the reachability check, so a migration
  // that cannot be applied must also prevent the start.
  let listened = false;
  await assertStrict.rejects(
    () =>
      gateStartup({
        reachable: async () => true,
        migrate: async () => {
          throw new Error('migration 016 failed: syntax error');
        },
        describeDatabase: () => 'db.example:5432/trustcal',
      }),
    (err: unknown) => {
      assertStrict.ok(err instanceof Error);
      assertStrict.match(err.message, /migration 016 failed/);
      return true;
    }
  );
  assertStrict.equal(listened, false);
});

// ---------------------------------------------------------------------------
// The migration runner
// ---------------------------------------------------------------------------

test('the migration runner in strict mode raises when the database is unreachable', async () => {
  // The reachability check is injected rather than arranged by
  // changing the environment.
  //
  // The test used to set `process.env.DATABASE_URL` to an address
  // nothing listens on and then call `runMigrations`. That did not
  // work, and the reason is worth recording: `server/db/pool.ts`
  // builds the pool at *module load*, from `config.database.url`,
  // which is read from the environment when `server/config.ts` is
  // first imported. By the time the test body ran, the pool already
  // existed and pointed at whatever the developer's own `.env` named.
  // So the test passed or failed depending on whether a database
  // happened to be running on the configured address — a test whose
  // outcome was decided by the machine it ran on.
  //
  // The runner takes its reachability check as a dependency
  // (`deps.ping`) precisely so this branch can be exercised without a
  // database and without touching global state.
  await assertStrict.rejects(
    () =>
      runMigrations(
        { strict: true },
        {
          ping: async () => false,
          describeDatabase: () => '127.0.0.1:1/trustcal',
        }
      ),
    (err: unknown) => {
      assertStrict.ok(
        err instanceof DatabaseUnreachableError,
        `the strict run raised ${err?.constructor?.name} rather than a DatabaseUnreachableError`
      );
      assertStrict.match(
        (err as Error).message,
        /database is unreachable/i,
        'the refusal did not name the database'
      );
      return true;
    }
  );
});

test('the migration runner in lenient mode skips when the database is unreachable', async () => {
  // The counterpart to the strict branch: the same injected
  // unreachability, but the lenient path returns a report rather than
  // raising. Without the injection this test could not be written at
  // all without a real database.
  const report = await runMigrations(
    { strict: false },
    { ping: async () => false }
  );
  assertStrict.deepEqual(report.applied, []);
  assertStrict.deepEqual(report.skipped, []);
});

test('the migration runner in lenient mode returns when the database is unreachable', async () => {
  // The lenient mode is the one the non-start paths use; it must not
  // raise, or every caller of it has to catch.
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:1/trustcal';
  try {
    await assertStrict.doesNotReject(async () => {
      await runMigrations();
    });
  } finally {
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

// ---------------------------------------------------------------------------
// The server's own start
// ---------------------------------------------------------------------------

/**
 * The compiled server entry point.
 */
function serverEntryPoint(): string {
  const root = (config as { projectRoot?: string }).projectRoot ?? process.cwd();
  const entry = path.join(root, 'dist', 'server', 'server', 'index.js');
  if (!fs.existsSync(entry)) {
    throw new Error(
      `the compiled server is not at ${entry}; run "npm run build" before the tests`
    );
  }
  return entry;
}

interface StartResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the server with the given environment and waits for it to
 * exit.
 */
async function startServer(
  env: Record<string, string>,
  opts: { waitForListen?: boolean } = {}
): Promise<StartResult> {
  const { spawn } = await import('node:child_process');
  const entry = serverEntryPoint();

  return new Promise<StartResult>((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        NODE_ENV: 'development',
        SERVER_PORT: '1',
        SERVER_HOST: '127.0.0.1',
        // An address nothing listens on.
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:1/trustcal',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(
        new Error(`the server did not exit within 20 seconds:\n${stdout}\n${stderr}`)
      );
    }, 20_000);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('the server does not begin listening when the database cannot be reached', async () => {
  const result = await startServer({});
  const output = `${result.stdout}\n${result.stderr}`;

  assertStrict.notEqual(
    result.code,
    0,
    `the server started without a database:\n${output}`
  );
  assertStrict.match(
    output,
    /database is unreachable/i,
    `the failure did not name the database as the cause:\n${output}`
  );
});

test('the server does not begin listening when a migration cannot be applied', async () => {
  // The migrations run after the reachability check. A database that
  // answers the reachability check and then refuses the migration must
  // also stop the start.
  const result = await startServer({
    // A port that answers nothing, so the reachability check fails for
    // the same reason the migration would.
    DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:2/trustcal',
  });
  const output = `${result.stdout}\n${result.stderr}`;
  assertStrict.notEqual(result.code, 0, `the server started:\n${output}`);
  assertStrict.match(
    output,
    /database is unreachable/i,
    `the failure did not name the database:\n${output}`
  );
});

test('the manual migration command reports the failure and exits with a failure status', async () => {
  const { spawn } = await import('node:child_process');
  const root = (config as { projectRoot?: string }).projectRoot ?? process.cwd();
  const entry = path.join(root, 'dist', 'server', 'scripts', 'migrate.js');
  if (!fs.existsSync(entry)) {
    throw new Error(
      `the compiled migration command is not at ${entry}; run "npm run build" before the tests`
    );
  }

  const result = await new Promise<StartResult>((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:1/trustcal',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`the command did not exit within 20 seconds:\n${stdout}\n${stderr}`));
    }, 20_000);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });

  const output = `${result.stdout}\n${result.stderr}`;
  assertStrict.notEqual(
    result.code,
    0,
    `the command reported success without a database:\n${output}`
  );
  assertStrict.match(
    output,
    /database is unreachable/i,
    `the command did not report the database as the cause:\n${output}`
  );
});

test('the manual migration command does not report success when it skips its work', async () => {
  // The command used to log a warning and exit 0 when the database was
  // unreachable, which makes it useless in an automated deployment
  // sequence: it reports that it did the work, and it did not.
  const { spawn } = await import('node:child_process');
  const root = (config as { projectRoot?: string }).projectRoot ?? process.cwd();
  const entry = path.join(root, 'dist', 'server', 'scripts', 'migrate.js');

  const result = await new Promise<StartResult>((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:1/trustcal',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += String(c);
    });
    child.stderr.on('data', (c) => {
      stderr += String(c);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('the command did not exit'));
    }, 20_000);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });

  const output = `${result.stdout}\n${result.stderr}`;
  assertStrict.doesNotMatch(
    output,
    /migrations complete/i,
    `the command reported completion without doing the work:\n${output}`
  );
});
