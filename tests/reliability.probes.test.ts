import test from 'node:test';
import assertStrict from 'node:assert/strict';

import { startHarness } from './helpers/httpHarness';
import { config } from '../server/config';

/**
 * F3-T7 — the probes tell the truth.
 *
 * There was one health endpoint, and it answered the wrong question. It
 * reported the database, the model runtime, and a configuration dump in
 * a single response, so an orchestrator could not tell "alive" from
 * "ready" — and the response published the host's absolute storage
 * path to anyone who asked.
 *
 * Two probes now answer two separate questions:
 *
 *   GET /api/health/live   — is the process running?
 *   GET /api/health/ready  — can it serve traffic now?
 *
 * The tests here pin the properties that make them useful:
 *
 *   1. The liveness probe answers while the database is unreachable.
 *   2. The readiness probe answers not-ready while the database is
 *      unreachable.
 *   3. The readiness probe answers ready while the *model runtime* is
 *      unreachable — a degraded generation feature must not take the
 *      process out of rotation.
 *   4. The public health response names no absolute path on the host.
 */

/**
 * The body of a health response.
 */
interface HealthBody {
  ok?: boolean;
  alive?: boolean;
  ready?: boolean;
  database?: boolean;
  model?: boolean;
  [key: string]: unknown;
}

/**
 * A path that is absolute on the host.
 *
 * The check is deliberately structural rather than a search for the
 * literal storage root: the response must name no absolute path *at
 * all*, so a test that only looked for `config.storage.root` would
 * pass even if the response leaked some other path.
 */
function absolutePathsIn(value: unknown): string[] {
  const found: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === 'string') {
      // An absolute POSIX path, or a Windows drive path.
      if (/^\/(?:[\w.\-@+ ]+\/)+[\w.\-@+ ]*$/.test(node) || /^[A-Za-z]:\\/.test(node)) {
        found.push(node);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node && typeof node === 'object') {
      for (const item of Object.values(node)) walk(item);
    }
  };
  walk(value);
  return found;
}

// ---------------------------------------------------------------------------
// AC-8.1 — the liveness probe consults no dependency
// ---------------------------------------------------------------------------

test('the liveness probe answers alive while the database is unreachable', async () => {
  const h = await startHarness({ databaseReachable: false });
  try {
    const res = await h.get('/api/health/live');
    assertStrict.equal(res.status, 200, 'the liveness probe did not answer');
    const body = res.body as HealthBody;
    assertStrict.equal(body.alive, true, 'the liveness probe did not report alive');
  } finally {
    await h.close();
  }
});

test('the liveness probe consults no dependency at all', async () => {
  // The database being *down* is not the same as the database check
  // *failing loudly*. A probe that called `pingDatabase` and the call
  // threw would answer a server error, and a liveness probe that can
  // fail on a dependency restarts a process that was working perfectly
  // well.
  //
  // So the check itself is made to throw. A liveness probe that does
  // not consult it cannot be affected.
  //
  // The patch is applied *after* the harness starts, because the
  // harness installs its own stub over the module's exports.
  const h = await startHarness({});
  const poolModule = require('../server/db/pool') as {
    pingDatabase: () => Promise<boolean>;
  };
  const original = poolModule.pingDatabase;
  poolModule.pingDatabase = async () => {
    throw new Error('the database check itself failed');
  };

  try {
    const res = await h.get('/api/health/live');
    assertStrict.equal(
      res.status,
      200,
      `the liveness probe answered ${res.status}: ${JSON.stringify(res.body)}`
    );
    const body = res.body as HealthBody;
    assertStrict.equal(body.alive, true);
  } finally {
    poolModule.pingDatabase = original;
    await h.close();
  }
});

test('the liveness probe answers the same while the model runtime is unreachable', async () => {
  const h = await startHarness({ modelReachable: false });
  try {
    const res = await h.get('/api/health/live');
    assertStrict.equal(res.status, 200);
    assertStrict.equal((res.body as HealthBody).alive, true);
  } finally {
    await h.close();
  }
});

test('the liveness probe consults no model runtime either', async () => {
  // The same argument as for the database, applied to the model
  // runtime. A model runtime that is merely *down* answers `false`
  // rather than throwing, so a probe that consulted it would still
  // answer 200 — the test above cannot tell the difference. Making the
  // check itself throw is what distinguishes "not consulted" from
  // "consulted and answered false".
  //
  // The patch is applied after the harness starts, because the harness
  // installs its own stub over the module's exports.
  const h = await startHarness({});
  const aiModule = require('../server/ai/ollama') as {
    ai: { ping: () => Promise<boolean> };
  };
  const original = aiModule.ai.ping;
  aiModule.ai.ping = async () => {
    throw new Error('the model runtime check itself failed');
  };

  try {
    const res = await h.get('/api/health/live');
    assertStrict.equal(
      res.status,
      200,
      `the liveness probe answered ${res.status}: ${JSON.stringify(res.body)}`
    );
    assertStrict.equal((res.body as HealthBody).alive, true);
  } finally {
    aiModule.ai.ping = original;
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// AC-8.2 — the readiness probe reflects the database
// ---------------------------------------------------------------------------

test('the readiness probe answers not ready while the database is unreachable', async () => {
  const h = await startHarness({ databaseReachable: false });
  try {
    const res = await h.get('/api/health/ready');
    assertStrict.equal(
      res.status,
      503,
      `the readiness probe answered ${res.status} for an unreachable database`
    );
    const body = res.body as HealthBody;
    assertStrict.equal(body.ready, false, 'the readiness probe reported ready');
    assertStrict.equal(body.database, false);
  } finally {
    await h.close();
  }
});

test('the readiness probe answers ready while the database is reachable', async () => {
  const h = await startHarness({});
  try {
    const res = await h.get('/api/health/ready');
    assertStrict.equal(res.status, 200, `the readiness probe answered ${res.status}`);
    const body = res.body as HealthBody;
    assertStrict.equal(body.ready, true, 'the readiness probe did not report ready');
    assertStrict.equal(body.database, true);
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// AC-8.3 — the readiness probe does not fail for a model that is down
// ---------------------------------------------------------------------------

test('the readiness probe answers ready while the model runtime is unreachable', async () => {
  // The model runtime that is down degrades the generation feature. It
  // does not stop the application serving profiles, conversations,
  // practice, reports, or the uploaded resources. Taking the process
  // out of rotation for it would turn a partial outage into a total
  // one.
  const h = await startHarness({ modelReachable: false });
  try {
    const res = await h.get('/api/health/ready');
    assertStrict.equal(
      res.status,
      200,
      `the readiness probe answered ${res.status} for an unreachable model runtime`
    );
    const body = res.body as HealthBody;
    assertStrict.equal(body.ready, true, 'the readiness probe reported not ready');
    // The model runtime's state is still reported — an operator can
    // see it — it just does not decide the verdict.
    assertStrict.equal(body.model, false, 'the model runtime\'s state was not reported');
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// AC-8.4 — the public health response carries no internal path
// ---------------------------------------------------------------------------

test('the public health response names no absolute path on the host', async () => {
  const h = await startHarness({});
  try {
    const res = await h.get('/api/health');
    assertStrict.equal(res.status, 200);
    const paths = absolutePathsIn(res.body);
    assertStrict.deepEqual(
      paths,
      [],
      `the health response named an absolute path: ${paths.join(', ')}`
    );
  } finally {
    await h.close();
  }
});

test('the public health response does not carry the storage root', async () => {
  const h = await startHarness({});
  try {
    const res = await h.get('/api/health');
    const serialized = JSON.stringify(res.body);
    assertStrict.ok(
      !serialized.includes(config.storage.root),
      `the health response carried the storage root: ${config.storage.root}`
    );
  } finally {
    await h.close();
  }
});

test('the public health response still reports the state of every dependency', async () => {
  // The path is removed; the *information* is not. An operator still
  // needs to know whether the database and the model runtime are up.
  //
  // The field names are the ones the response has always used — the
  // project's own `/dev-up` tooling reads `db` and `ollama` — so they
  // are pinned here. A field renamed for tidiness is a field a script
  // silently stops finding.
  const h = await startHarness({ databaseReachable: true, modelReachable: false });
  try {
    const res = await h.get('/api/health');
    const body = res.body as HealthBody;
    assertStrict.equal(body.db, true);
    assertStrict.equal(body.ollama, false);
    assertStrict.equal(body.ok, true);
  } finally {
    await h.close();
  }
});

test('the public health response keeps its original field names', async () => {
  const h = await startHarness({});
  try {
    const res = await h.get('/api/health');
    const body = res.body as HealthBody;
    for (const field of ['ok', 'db', 'ollama', 'ollama_model', 'ollama_embed_model', 'node_env']) {
      assertStrict.ok(
        field in body,
        `the public health response no longer carries "${field}"`
      );
    }
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The probes are not throttled
// ---------------------------------------------------------------------------

test('the probes are not refused by the rate limiter', async () => {
  // An orchestrator polls these. A probe that exhausts an allowance is
  // a probe that reports the process as down because it was probed too
  // often.
  const h = await startHarness({});
  try {
    for (let i = 0; i < 40; i += 1) {
      const live = await h.get('/api/health/live');
      assertStrict.equal(live.status, 200, `the liveness probe was refused on call ${i}`);
      const ready = await h.get('/api/health/ready');
      assertStrict.equal(ready.status, 200, `the readiness probe was refused on call ${i}`);
    }
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The probes carry the request identifier
// ---------------------------------------------------------------------------

test('a probe response carries the request identifier', async () => {
  // The probe is a request like any other, so it is traced like any
  // other. An operator reading the log sees the probe in the same
  // stream as everything else.
  const h = await startHarness({});
  try {
    const res = await h.get('/api/health/live', {
      headers: { 'X-Request-Id': 'probe-abc-123' },
    });
    assertStrict.equal(res.status, 200);
    assertStrict.equal(
      res.headers.get('x-request-id'),
      'probe-abc-123',
      'the probe response carried no request identifier'
    );
  } finally {
    await h.close();
  }
});
