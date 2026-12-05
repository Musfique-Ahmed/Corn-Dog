import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from 'pg';

/**
 * F4-T14 — the migration that cleans up the stored YouTube URLs.
 *
 * `POST /api/resources/youtube` used to store the submitted URL as it
 * arrived. The route now refuses a submission that does not carry a
 * well-formed video id, and stores the canonical watch URL — but the
 * rows that were written *before* that change are still there, still
 * carrying whatever was submitted.
 *
 * The client refuses to build an embed path from a malformed id, so
 * those rows render as "not a YouTube video" rather than as a frame at
 * an attacker-chosen path. That is the containment. The migration is
 * the cleanup: it canonicalises the rows whose id is recoverable and
 * clears the rows whose id is not.
 *
 * **The migration is verified against a real Postgres, not by reading
 * it.** The suite boots the Postgres binary that
 * `@embedded-postgres/linux-x64` ships, applies the shipped
 * `db/migrations/018_youtube_source_url.sql` to a real table, and
 * asserts on what the database then holds.
 *
 * Two lessons are baked into this suite, both learned the hard way:
 *
 *   1. **The emulator is not the database.** The first version of this
 *      suite used `pg-mem`, an in-memory Postgres emulator — and it
 *      passed sixteen tests against a migration that had done
 *      **nothing**. `pg-mem` implements neither the `~` operator nor
 *      `regexp_match`, so the migration's statements failed, and the
 *      assertions happened to hold against an untouched table. An
 *      emulator that cannot run the statement cannot verify the
 *      statement.
 *
 *   2. **The rows must exist before the migration runs.** The second
 *      version applied the migration and then inserted the rows, so
 *      the migration never saw them. The assertions still passed,
 *      because a row that was never touched happens to look the same
 *      as a row that was correctly left alone. The suite now seeds
 *      first and applies second, and `withMigratedDb` enforces that
 *      order.
 *
 * The suite **skips** when the Postgres binary is not available — on a
 * platform the package does not ship for, or when the binary cannot be
 * started. A skip is honest; a false pass is not.
 *
 * The properties pinned here:
 *
 *   1. The migration applies cleanly.
 *   2. A URL whose id is well-formed but which carries extra material
 *      is rewritten to the canonical form.
 *   3. A `youtu.be` URL is rewritten to the canonical form.
 *   4. A URL whose id is malformed has its link cleared and the row
 *      marked failed.
 *   5. A URL on a non-YouTube host has its link cleared.
 *   6. Re-running the migration changes nothing — it is idempotent.
 *   7. A row that is not a YouTube resource is never touched.
 *   8. A row that already holds the canonical URL is never touched.
 *   9. The migration carries no transaction control (F3-T13).
 */

// ---------------------------------------------------------------------------
// Finding the migration
// ---------------------------------------------------------------------------

/**
 * The migrations directory, found by walking up to the project root.
 *
 * The same walk `tests/reliability.migrations.test.ts` uses: the suite
 * runs from `dist/server/tests` after a build and from `tests` when it
 * does not, and the migrations live at the project root either way.
 */
function migrationsDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, 'db', 'migrations');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('the migrations directory was not found');
}

/** The migration's SQL, read from disk so the shipped file is what runs. */
function migrationSql(): string {
  return fs.readFileSync(
    path.join(migrationsDir(), '018_youtube_source_url.sql'),
    'utf-8'
  );
}

// ---------------------------------------------------------------------------
// The real Postgres
// ---------------------------------------------------------------------------

/** The password the test cluster is initialised with. */
const PASSWORD = 'trustcal_migration_test';

/** The port the test cluster listens on. Chosen to avoid the usual ones. */
const PORT = 55432;

/**
 * A binary from the embedded-postgres package, or null when the package
 * is not installed for this platform.
 */
function binary(name: 'pg_ctl' | 'initdb'): string | null {
  try {
    // The package is ESM and exports the paths. It is an *optional*
    // dependency that only ships for linux-x64, so its absence on
    // another platform is a normal condition and not a failure — the
    // suite skips instead.
    const entry = require.resolve('@embedded-postgres/linux-x64');
    const mod = require(entry);
    const bin = mod[name] as string | undefined;
    return bin && fs.existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

/** The reason the cluster could not be started, if it could not. */
let unavailableReason: string | null = null;

/** The cluster's data directory, removed when the suite ends. */
let dataDir: string | null = null;

/**
 * Starts a real Postgres for the suite.
 *
 * The cluster is initialised with scram authentication and a password —
 * not with `trust` — and it listens on a TCP port on the loopback
 * interface.
 */
function startCluster(): void {
  const ctl = binary('pg_ctl');
  const init = binary('initdb');
  if (!ctl || !init) {
    unavailableReason =
      'the embedded Postgres binary is not available on this platform';
    return;
  }

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-pg-'));
  // The password file lives **outside** the data directory: `initdb`
  // refuses to initialise a cluster in a directory that is not empty,
  // and the password file would make it non-empty.
  const pwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-pw-'));
  const pwFile = path.join(pwDir, 'pwfile');
  fs.writeFileSync(pwFile, PASSWORD, { mode: 0o600 });

  const initResult = spawnSync(
    init,
    [
      '-D', dataDir,
      '-U', 'postgres',
      '--auth=scram-sha-256',
      `--pwfile=${pwFile}`,
    ],
    { encoding: 'utf-8' }
  );
  fs.rmSync(pwDir, { recursive: true, force: true });
  if (initResult.status !== 0) {
    unavailableReason = `initdb failed: ${initResult.stderr || initResult.stdout}`;
    return;
  }

  const startResult = spawnSync(
    ctl,
    [
      '-D', dataDir,
      '-o', `-p ${PORT}`,
      '-l', path.join(dataDir, 'logfile'),
      'start',
    ],
    { encoding: 'utf-8' }
  );
  if (startResult.status !== 0) {
    unavailableReason = `pg_ctl start failed: ${startResult.stderr || startResult.stdout}`;
  }
}

/**
 * Stops the cluster.
 */
function stopCluster(): void {
  if (!dataDir) return;
  const ctl = binary('pg_ctl');
  if (ctl) {
    spawnSync(ctl, ['-D', dataDir, 'stop', '-m', 'immediate'], {
      encoding: 'utf-8',
    });
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = null;
}

/**
 * A client connected to the test cluster.
 */
async function connect(): Promise<Client> {
  const client = new Client({
    host: '127.0.0.1',
    port: PORT,
    user: 'postgres',
    password: PASSWORD,
    database: 'postgres',
  });
  await client.connect();
  return client;
}

/**
 * Whether the cluster is usable. The suite skips when it is not.
 */
function clusterUnavailable(): boolean {
  return unavailableReason !== null;
}

// ---------------------------------------------------------------------------
// The fixture
// ---------------------------------------------------------------------------

/**
 * A resource row as the table holds it.
 */
interface ResourceRow {
  id: string;
  type: string;
  source_url: string | null;
  status: string;
  error: string | null;
}

/**
 * Creates the `resources` table.
 *
 * Each test gets its own schema, so the tests do not see each other's
 * rows and do not have to agree on an order.
 */
async function createTable(client: Client, schema: string): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await client.query(`SET search_path TO ${schema}`);
  await client.query(`
    CREATE TABLE resources (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      type        TEXT NOT NULL,
      source_url  TEXT,
      status      TEXT NOT NULL DEFAULT 'uploading',
      error       TEXT
    );
  `);
}

/**
 * Applies the migration.
 */
async function applyMigration(client: Client): Promise<void> {
  await client.query(migrationSql());
}

/**
 * A schema name unique to one test.
 */
let schemaCounter = 0;
function nextSchema(): string {
  schemaCounter += 1;
  return `mig_${schemaCounter}`;
}

/**
 * Inserts a row and returns its id.
 */
async function insertResource(
  client: Client,
  sourceUrl: string | null,
  type = 'youtube',
  status = 'ready'
): Promise<string> {
  const res = await client.query(
    `INSERT INTO resources (type, source_url, status)
     VALUES ($1, $2, $3) RETURNING id`,
    [type, sourceUrl, status]
  );
  return res.rows[0].id;
}

/**
 * Reads a row back.
 */
async function readResource(
  client: Client,
  id: string
): Promise<ResourceRow> {
  const res = await client.query(
    `SELECT id, type, source_url, status, error FROM resources WHERE id = $1`,
    [id]
  );
  return res.rows[0];
}

// ---------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------

test.before(async () => {
  startCluster();
});

test.after(async () => {
  stopCluster();
});

/**
 * Runs a body against a database the migration has been applied to.
 *
 * The body is split into two phases, and **the order matters**: the
 * rows have to exist *before* the migration runs, because the
 * migration is what rewrites them. A body that inserted its rows
 * after the migration would assert against an untouched table — and
 * the assertions about clearing a malformed link would still hold,
 * because the link was never there to begin with. That is exactly how
 * the second version of this suite passed against a migration that did
 * nothing.
 */
async function withMigratedDb(
  seed: (client: Client) => Promise<void>,
  verify: (client: Client) => Promise<void>
): Promise<void> {
  if (clusterUnavailable()) return;
  const client = await connect();
  try {
    await createTable(client, nextSchema());
    await seed(client);
    await applyMigration(client);
    await verify(client);
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// The migration applies
// ---------------------------------------------------------------------------

test('F4-T14 — the migration applies cleanly', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  const client = await connect();
  try {
    await createTable(client, nextSchema());
    await applyMigration(client);
  } finally {
    await client.end();
  }
});

test('F4-T14 — the migration carries no transaction control', () => {
  // A `COMMIT` inside the file ends the runner's transaction early and
  // leaves the tracking insert in a separate one (F3-T13).
  const sql = migrationSql();
  assertStrict.ok(
    !/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im.test(sql),
    'the migration carries its own transaction control'
  );
});

// ---------------------------------------------------------------------------
// The rows that can be canonicalised
// ---------------------------------------------------------------------------

test('F4-T14 — a canonical URL is left exactly as it is', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  let seeded = '';
  await withMigratedDb(
    async (client) => {
      seeded = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
      await insertResource(client, seeded);
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      const row = res.rows[0];
      assertStrict.equal(row.source_url, seeded);
      assertStrict.equal(row.status, 'ready');
      assertStrict.equal(row.error, null);
    }
  );
});

test('F4-T14 — a URL carrying extra material is rewritten to the canonical form', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(
        client,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42#frag'
      );
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      const row = res.rows[0];
      assertStrict.equal(
        row.source_url,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
      assertStrict.equal(row.status, 'ready', 'a canonicalisable row was marked failed');
    }
  );
});

test('F4-T14 — a youtu.be URL is rewritten to the canonical form', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(client, 'https://youtu.be/dQw4w9WgXcQ');
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      const row = res.rows[0];
      assertStrict.equal(
        row.source_url,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
      assertStrict.equal(row.status, 'ready');
    }
  );
});

test('F4-T14 — a youtu.be URL with a timestamp is rewritten to the canonical form', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(client, 'https://youtu.be/dQw4w9WgXcQ?t=42');
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      const row = res.rows[0];
      assertStrict.equal(
        row.source_url,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
    }
  );
});

test('F4-T14 — a mobile watch URL is rewritten to the canonical form', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(client, 'https://m.youtube.com/watch?v=dQw4w9WgXcQ');
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      const row = res.rows[0];
      assertStrict.equal(
        row.source_url,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
    }
  );
});

// ---------------------------------------------------------------------------
// The rows that cannot
// ---------------------------------------------------------------------------

test('F4-T14 — a path-traversal id has its link cleared', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(client, 'https://www.youtube.com/watch?v=../../evil');
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      assertStrict.equal(
        res.rows[0].source_url,
        null,
        'the malformed link survived'
      );
    }
  );
});

test('F4-T14 — a cleared row is marked failed with a reason', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(client, 'https://www.youtube.com/watch?v=../../evil');
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      const row = res.rows[0];
      assertStrict.equal(row.status, 'failed');
      assertStrict.match(row.error ?? '', /not a valid video link/i);
    }
  );
});

test('F4-T14 — a quote-bearing id has its link cleared', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(
        client,
        'https://www.youtube.com/watch?v="onload="alert(1)'
      );
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      assertStrict.equal(res.rows[0].source_url, null);
    }
  );
});

test('F4-T14 — a short id has its link cleared', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(client, 'https://www.youtube.com/watch?v=short');
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      assertStrict.equal(res.rows[0].source_url, null);
    }
  );
});

test('F4-T14 — an over-long id has its link cleared', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(
        client,
        'https://www.youtube.com/watch?v=waaaaaaaaaaaaytoolong'
      );
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      assertStrict.equal(res.rows[0].source_url, null);
    }
  );
});

test('F4-T14 — a non-YouTube host has its link cleared', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(
        client,
        'https://evil-youtube.com/watch?v=dQw4w9WgXcQ'
      );
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      assertStrict.equal(res.rows[0].source_url, null);
    }
  );
});

test('F4-T14 — an existing error is not overwritten', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  let seededId = '';
  await withMigratedDb(
    async (client) => {
      seededId = await insertResource(
        client,
        'https://www.youtube.com/watch?v=../../evil',
        'youtube',
        'failed'
      );
      await client.query(
        `UPDATE resources SET error = $2 WHERE id = $1`,
        [seededId, 'the original reason']
      );
    },
    async (client) => {
      const row = await readResource(client, seededId);
      assertStrict.equal(row.source_url, null);
      assertStrict.equal(row.error, 'the original reason');
    }
  );
});

// ---------------------------------------------------------------------------
// The rows that are not touched
// ---------------------------------------------------------------------------

test('F4-T14 — a row that is not a YouTube resource is never touched', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(client, 'https://example.com/some/page', 'url');
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      const row = res.rows[0];
      assertStrict.equal(row.source_url, 'https://example.com/some/page');
      assertStrict.equal(row.status, 'ready');
      assertStrict.equal(row.error, null);
    }
  );
});

test('F4-T14 — a non-YouTube row with a URL-shaped value is never touched', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(
        client,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'url'
      );
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      assertStrict.equal(
        res.rows[0].source_url,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
    }
  );
});

test('F4-T14 — a YouTube row with no URL at all is not marked failed', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  await withMigratedDb(
    async (client) => {
      await insertResource(client, null);
    },
    async (client) => {
      const res = await client.query('SELECT * FROM resources');
      const row = res.rows[0];
      assertStrict.equal(row.source_url, null);
      assertStrict.equal(row.status, 'ready', 'a row with no link was marked failed');
      assertStrict.equal(row.error, null);
    }
  );
});

// ---------------------------------------------------------------------------
// Idempotence
// ---------------------------------------------------------------------------

test('F4-T14 — the migration is idempotent', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  const client = await connect();
  try {
    await createTable(client, nextSchema());
    await client.query(
      `INSERT INTO resources (type, source_url) VALUES
         ('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123'),
         ('youtube', 'https://youtu.be/dQw4w9WgXcQ'),
         ('youtube', 'https://www.youtube.com/watch?v=../../evil'),
         ('youtube', 'https://example.com/page')`
    );
    await applyMigration(client);
    const before = await client.query(
      'SELECT id, type, source_url, status, error FROM resources ORDER BY id'
    );
    await applyMigration(client);
    const after = await client.query(
      'SELECT id, type, source_url, status, error FROM resources ORDER BY id'
    );
    assertStrict.deepEqual(
      after.rows,
      before.rows,
      'the second run changed the table'
    );
  } finally {
    await client.end();
  }
});

test('F4-T14 — a canonicalised row is not marked failed on the second run', async (t) => {
  if (clusterUnavailable()) {
    t.skip(unavailableReason!);
    return;
  }
  const client = await connect();
  try {
    await createTable(client, nextSchema());
    await client.query(
      `INSERT INTO resources (type, source_url) VALUES
         ('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123')`
    );
    await applyMigration(client);
    await applyMigration(client);
    const res = await client.query('SELECT * FROM resources');
    const row = res.rows[0];
    assertStrict.equal(
      row.source_url,
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    );
    // The migration only ever *sets* `failed`; it never promotes a row to
    // `ready`. What matters on the second run is that the row was not
    // demoted — a row the first run canonicalised must not be caught by the
    // clearing statement on the next run.
    assertStrict.notEqual(row.status, 'failed');
    assertStrict.equal(row.error, null);
  } finally {
    await client.end();
  }
});
