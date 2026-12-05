import { Router, type Request, type Response } from 'express';
import { pingDatabase } from '../db/pool';
import { ai } from '../ai/ollama';
import { config } from '../config';
import { log } from '../logger';

/**
 * F3-T7 — the probes tell the truth.
 *
 * There was one health endpoint, and it answered the wrong question.
 * It reported the database, the model runtime, and a handful of
 * configuration values in a single response whose `ok` field followed
 * the database alone. An orchestrator reading that response had two
 * problems:
 *
 *   1. **It could not tell "alive" from "ready".** A process whose
 *      model runtime was down reported `ok: true` — but the
 *      orchestrator had no way to ask "can this process serve traffic
 *      *now*?" without inferring it from a response that also carried
 *      a database answer, a model answer, and a configuration dump.
 *   2. **It leaked the host's directory layout.** The response carried
 *      `storage`, an absolute path on the host. A health endpoint is
 *      unauthenticated and widely polled, so it is exactly the wrong
 *      place to publish the deployment's filesystem.
 *
 * Two probes replace the guessing:
 *
 *   - `GET /api/health/live` — is the process alive? It consults no
 *     dependency at all, so it answers even when the database is gone.
 *     A liveness probe that consulted a dependency would restart a
 *     process that was working perfectly well, because a dependency
 *     was down.
 *   - `GET /api/health/ready` — can the process serve traffic now? It
 *     consults the database alone, and reports its verdict in the
 *     **status code** as well as the body, because that is what an
 *     orchestrator reads.
 *
 * **Why the readiness probe does not consult the model runtime.** A
 * model runtime that is down degrades the generation feature; it does
 * not stop the application serving profiles, conversations, practice,
 * reports, or the uploaded resources. Taking the process out of
 * rotation for it would turn a partial outage into a total one. The
 * model runtime's state is still reported — in the public health
 * response, and in the readiness response's own diagnostic field — so
 * an operator can see it without the orchestrator acting on it.
 *
 * The public `GET /api/health` remains, for a human or a dashboard. It
 * keeps reporting the database and the model runtime, and it no longer
 * names an absolute path on the host.
 */

/**
 * When the process started, in milliseconds since the epoch.
 *
 * Read once at import, so the reported start time does not move.
 */
const startedAtMs = Date.now() - Math.round(process.uptime() * 1000);

/**
 * The router the probes are mounted on.
 */
export const healthRouter = Router();

/**
 * The liveness probe.
 *
 * It answers "is this process running?" and nothing else. The
 * `alive: true` literal is the whole answer — there is no dependency
 * to consult, so there is nothing that can make this endpoint fail.
 *
 * The `startedAt` field lets an operator see that the process has been
 * up for a while, which distinguishes a process that is serving from
 * one that is crash-looping.
 */
healthRouter.get('/live', (_req: Request, res: Response) => {
  res.status(200).json({
    ok: true,
    alive: true,
    started_at: new Date(startedAtMs).toISOString(),
    uptime_s: Math.round(process.uptime()),
  });
});

/**
 * The readiness probe.
 *
 * The verdict is in the status code: 200 when the database is
 * reachable, 503 when it is not. A body alone would force every
 * consumer to parse JSON and read a field, and an orchestrator's
 * probe does not do that — it looks at the status code.
 *
 * The model runtime's state is reported as a diagnostic but does not
 * affect the verdict, for the reason given above.
 */
healthRouter.get('/ready', async (_req: Request, res: Response) => {
  const dbOk = await pingDatabase();
  // The model runtime is consulted for the report, not for the
  // verdict. A failure to reach it is a degraded feature, not an
  // inability to serve.
  const modelOk = await ai.ping().catch(() => false);

  const ready = dbOk;
  res.status(ready ? 200 : 503).json({
    ok: ready,
    ready,
    database: dbOk,
    // Named `model` rather than `ollama`, so the field says what it
    // means rather than naming the implementation.
    model: modelOk,
    // The runtime that was consulted, so a report of "model: false"
    // says *which* model was unreachable.
    ai_backend: config.ai.backend,
  });

  if (!ready) {
    // A readiness probe that keeps failing is worth a record: it is
    // the moment the process stops serving traffic.
    log.warn('readiness probe failed', { database: dbOk, model: modelOk });
  }
});

/**
 * The public health response.
 *
 * For a dashboard and a human. It reports the state of every
 * dependency, and it reports no absolute path on the host.
 *
 * The field names are unchanged from the response this replaced —
 * `db`, `ollama`, `ollama_model` — because the project's own tooling
 * reads them. A field renamed for tidiness is a field a script
 * silently stops finding. The one thing that *was* removed is the
 * storage path, and the one thing that was added is a readiness
 * verdict.
 *
 * The overall verdict follows the database alone, for the same reason
 * the readiness probe's does: a model runtime that is down does not
 * stop the application serving the rest of its work.
 */
healthRouter.get('/', async (_req: Request, res: Response) => {
  const dbOk = await pingDatabase();
  const runtimeOk = await ai.ping().catch(() => false);
  res.status(dbOk ? 200 : 503).json({
    ok: dbOk, // do not report overall ok unless DB ok
    db: dbOk,
    ollama: runtimeOk,
    ollama_model: config.chatModel,
    ollama_embed_model: config.embedModel || '(auto / fallback)',
    // The active runtime, named explicitly. The `ollama*` fields above
    // keep their names because the project's own tooling reads them —
    // a field renamed for tidiness is a field a script silently stops
    // finding. These two fields say what is actually running, so a
    // deployment on LM Studio is not reported as an Ollama one.
    ai_backend: config.ai.backend,
    ai_runtime: config.runtimeLabel,
    ai_runtime_reachable: runtimeOk,
    // F3-T7 — the absolute storage path is not published. A health
    // endpoint is unauthenticated and widely polled, so it is the
    // wrong place to disclose the deployment's directory layout. The
    // fact that a storage root is configured is still useful and names
    // no path.
    storage_configured: Boolean(config.storage.root),
    node_env: config.env,
  });
});
