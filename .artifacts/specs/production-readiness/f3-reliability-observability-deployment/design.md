---
name: f3-reliability-observability-deployment
spec: .artifacts/specs/production-readiness/f3-reliability-observability-deployment/spec.md
status: ready
---

# Design: Reliability, Observability, and Deployment

## Architecture Overview

The work splits into three independent concerns that meet at the server's bootstrap.

**Startup.** The bootstrap becomes a sequence with a gate: check the database, apply the migrations, then listen. The gate is what turns an unreachable database from a running-but-broken process into a failed process. The manual migration command gains the same honesty about its exit status.

**Runtime.** Three middlewares and one client change: a request-identifier middleware in front of everything, an access-log middleware after it, an error handler that stops describing internals, and a model client that bounds its own calls and reports timeouts as timeouts. A termination handler sits beside the bootstrap and drains the process.

**Deployment.** A multi-stage image build, an extended compose file, and a backup and restore pair of commands.

```mermaid
graph TD
  B[Bootstrap] --> G{DB reachable?}
  G -- no --> X[Exit non-zero]
  G -- yes --> M[Apply migrations]
  M -- fail --> X
  M -- ok --> L[Listen]
  L --> SIG{SIGTERM/SIGINT}
  SIG --> D[Drain streams]
  D --> P[Release pool]
  P --> E[Exit]
  REQ[Request] --> RID[Request id]
  RID --> ACC[Access log]
  ACC --> RT[Route]
  RT --> EH[Sanitized error handler]
  EH --> LOG[Structured log]
```

## Components

### Startup gate
- **Purpose:** The server refuses to begin serving when its database is unreachable, and the manual migration command reports that failure in its exit status.
- **Location:** `server/index.ts`, `scripts/migrate.ts`
- **Interfaces:** `runMigrations({ strict: boolean })` — in strict mode an unreachable database raises rather than returning; `main()` — performs the reachability check, applies the migrations, and only then listens.
- **Depends on:** none
- **Reuses:** the existing database reachability check and the existing transactional migration runner.

### Model call timeout
- **Purpose:** Every call to the model runtime is bounded, and a timeout is reported as a timeout.
- **Location:** `server/ai/ollama.ts`, `server/ai/errors.ts`
- **Interfaces:** `AiTimeoutError` — a typed error naming the elapsed time and the call that timed out; `withDeadline(signal, ms)` — combines a caller's cancellation with a timeout into one signal.
- **Depends on:** none
- **Reuses:** the timeout-and-typed-error shape already present in the text-to-speech client; the existing configuration value that nothing currently reads.

### Model resolution cache
- **Purpose:** Resolving the model name costs an upstream round trip on every call, which multiplies across a batch.
- **Location:** `server/ai/ollama.ts`
- **Interfaces:** `resolveModel()` — resolves once and caches the answer for the process's lifetime, with the cache invalidated by an explicit call when the configured model changes.
- **Depends on:** none
- **Reuses:** the existing model-resolution call.

### Graceful shutdown
- **Purpose:** A termination signal stops the acceptance of new connections, ends the long-lived streams, releases the database pool, and exits within a bounded time.
- **Location:** `server/index.ts`, `server/notifications/bus.ts`, `server/routes/chat.ts`
- **Interfaces:** `shutdown(signal)` — the sequence above; `bus.shutdown()` — ends every subscriber's response; a registry of in-flight completion controllers so each can be aborted.
- **Depends on:** none
- **Reuses:** the existing subscriber registry on the notification bus; the existing abort-on-disconnect mechanism in the chat route.

### Sanitized error reporting
- **Purpose:** A fault reaches the browser as a generic message; the internal detail reaches only the log.
- **Location:** `server/index.ts`, `server/routes/chat.ts`, `server/routes/resources.ts`, `server/ai/ollama.ts`
- **Interfaces:** `describeForCaller(err): { status, message }` — maps a deliberate client error to its own status and message, and any other fault to a generic message with a server-fault status; a sanitized reason for the streamed failure event and for the persisted failure record.
- **Depends on:** none
- **Reuses:** the existing typed client-error class, whose status and message are already safe to show.

### Structured logger
- **Purpose:** Every log line is one machine-parseable object, and the level is configurable.
- **Location:** `server/logger.ts`
- **Interfaces:** `log.info(event, fields)` — writes one JSON object per line carrying the event name, the level, the time, and the supplied fields.
- **Depends on:** none
- **Reuses:** the existing logger's call sites and its level names.

### Request identifier and access log
- **Purpose:** Every request carries an identifier that appears in the access log for that request.
- **Location:** `server/middleware/requestContext.ts`, `server/index.ts`
- **Interfaces:** `requestContext(req, res, next)` — reads a supplied identifier or generates one, attaches it to the request and to the response, and records the outcome, the duration, and the caller once the response finishes.
- **Depends on:** Structured logger
- **Reuses:** the existing logger; the caller resolved by the current-user middleware.

### Liveness and readiness probes
- **Purpose:** Two probes that answer different questions — whether the process is alive, and whether it can serve traffic now.
- **Location:** `server/index.ts`
- **Interfaces:** `GET /api/health/live` — answers alive without consulting a dependency; `GET /api/health/ready` — answers ready only when the database is reachable; the existing public health response loses the absolute storage path.
- **Depends on:** none
- **Reuses:** the existing database reachability check and model liveness check; the existing public health route.

### Container image
- **Purpose:** A reproducible image that carries the compiled server and the built client and starts the server directly.
- **Location:** `Dockerfile`, `.dockerignore`
- **Interfaces:** a multi-stage build — the stage that compiles carries the development dependencies, the final stage carries only the runtime dependencies, the compiled output, and the built client.
- **Depends on:** none
- **Reuses:** the existing build scripts and the start command; the existing configuration module, which reads the environment file at import time, so the environment file's directory must exist in the image.

### Compose stack
- **Purpose:** One command brings up the database, the model runtime, and the application, in the right order, with the uploaded-file storage on a named volume.
- **Location:** `docker-compose.yml`
- **Interfaces:** three services — the database with a health check, the model runtime, and the application that depends on the database's health and treats the model runtime as optional; a named volume for the storage root.
- **Depends on:** Container image
- **Reuses:** the existing database service and its volume.

### Backup and restore commands
- **Purpose:** The database can be backed up and restored with the project's own commands.
- **Location:** `scripts/backup.ts`, `scripts/restore.ts`, `package.json`
- **Interfaces:** `npm run db:backup -- <path>` — writes a dump and reports where it went; `npm run db:restore -- <path>` — states the target database before writing to it.
- **Depends on:** none
- **Reuses:** the existing database configuration; the container runtime's dump and restore tooling.

### Connection-safe dependency probe
- **Purpose:** A dependency check that fails does not consume a connection from the pool.
- **Location:** `server/db/pool.ts`
- **Interfaces:** `pingDatabase(): Promise<boolean>` — releases the acquired client on every path, including the failure path.
- **Depends on:** none
- **Reuses:** the existing pool and the existing probe.

### Uniform session rejection
- **Purpose:** Every route that requires a session refuses a caller with no session with the same unauthorized status.
- **Location:** `server/middleware/currentUser.ts`
- **Interfaces:** `requireUserId(req)` — raises the application's unauthorized error rather than a generic one, matching its sibling.
- **Depends on:** none
- **Reuses:** the application's typed error, which already carries a status.

### Proxy trust and path resolution
- **Purpose:** The server records the address the request actually came from, and answers an unmatched path as not found.
- **Location:** `server/index.ts`, `server/config.ts`
- **Interfaces:** a configured proxy-trust setting applied to the Express application; a not-found handler mounted before the static client handler so an unmatched path never receives the client document.
- **Depends on:** none
- **Reuses:** the existing configuration module and the existing static handler.

### Process-level rejection handler
- **Purpose:** An unhandled rejection ends the process through the same orderly drain as a termination signal.
- **Location:** `server/index.ts`
- **Interfaces:** the rejection and exception handlers, which invoke the shutdown sequence rather than exiting immediately.
- **Depends on:** Graceful shutdown
- **Reuses:** the shutdown sequence.

### Single-transaction migration runner
- **Purpose:** Each migration is applied exactly once or not at all, and the migration files carry no transaction control of their own.
- **Location:** `scripts/migrate.ts`, `db/migrations/*.sql`
- **Interfaces:** `runMigrations()` — the runner owns the transaction boundary; the migration files' own `BEGIN` and `COMMIT` statements are removed.
- **Depends on:** none
- **Reuses:** the runner's existing tracking table and its existing per-file loop.

## Interfaces

| Operation | Errors | Between |
| --------- | ------ | -------- |
| `runMigrations({ strict })` | raises when the database is unreachable in strict mode, or when a migration fails | Startup gate and the bootstrap |
| `withDeadline(signal, ms)` | produces a signal that aborts at the deadline | Model call timeout and every model call |
| `shutdown(signal)` | none — the process exits | Graceful shutdown and the signal handlers |
| `describeForCaller(err)` | none — it maps a fault to a status and a message | Sanitized error reporting and the fault handler |
| `requestContext(req, res, next)` | none | Request identifier and access log and the middleware chain |
| `GET /api/health/live` | none — answers alive | Liveness and readiness probes and the orchestrator |
| `GET /api/health/ready` | answers not ready when the database is unreachable | Liveness and readiness probes and the orchestrator |
| `pingDatabase()` | none — it answers whether the database answered | Connection-safe dependency probe and the probes |
| `runMigrations()` | raises when a migration fails | Single-transaction migration runner and the bootstrap |

## Data Model

No schema change. The migration runner already keeps a tracking table of applied files, and each file applies inside its own transaction.

## Endpoints

| Endpoint | Input | Output | Responses |
| -------- | ----- | ------ | --------- |
| `GET /api/health/live` | none | the process's liveness | 200 while the process is running; it consults no dependency |
| `GET /api/health/ready` | none | the process's readiness | 200 when the database is reachable; 503 when it is not; it does not fail for a model runtime that is down |
| `GET /api/health` | none | the public health snapshot | 200 with the dependency reachability, the model names, and the environment — and no absolute path on the host |
| any endpoint | the request | the response | a fault carries a generic message; the internal detail reaches the log only |
| an unmatched path | the request | a not-found response | 404; it never receives the client document |
| any endpoint needing a session | the request | the response | 401 for a caller with no session, not a server fault |

## Decisions

| Decision | Choice | Rejected | Source |
| -------- | ------ | -------- | ------ |
| Where the database reachability check runs | In the bootstrap, before the migrations and before the server listens | After the server starts — a process that answers requests it cannot serve converts a configuration error into a stream of runtime errors | the migration runner's unreachable branch returns normally today, so the server starts regardless |
| Whether the manual migration command also fails | Yes — the command reports the failure and exits with a failure status | Continuing to exit successfully — a command that skips its work but reports success cannot be used in an automated deployment sequence | the manual command shares the runner with the server's start path, so the two need separate modes |
| Where the model timeout is applied | Per upstream call, combined with the caller's own cancellation signal | An end-to-end bound on the request — a completion performs several upstream calls in sequence, and a slow but healthy model would be failed by a bound that covers all of them | the text-to-speech client already combines a caller signal with a timeout |
| How a timeout is reported | A typed error that the fault handler maps to a caller-safe message | A generic fault — a timeout and a connection refusal are different operational problems and should be distinguishable in the log | the text-to-speech client already distinguishes a timeout from an upstream failure |
| Whether the model name is resolved per call or cached | Resolved once per process and cached | Per call — the resolution costs an upstream round trip, and the embedding path calls it once per chunk | the embedding path resolves the model inside the per-chunk call |
| What the shutdown sequence does | Stop accepting connections, end the long-lived streams, abort the in-flight completions, release the pool, exit within a grace period | Exiting immediately — an immediate exit drops in-flight responses and leaves the port bound during the restart | the notification bus holds subscriber responses open, and the chat route holds the completion response open |
| Whether the drain waits for in-flight work | It aborts the in-flight completions rather than waiting for them | Waiting — a completion against a stalled model runtime would hold the grace period open indefinitely | the model call is bounded, but the bound is longer than a deployment's patience |
| What a fault says to the caller | A generic message, with the internal detail in the log | The internal message — a database error names the failing statement and its constraint, a filesystem error names an absolute path, and the model's error carries the upstream runtime's own body | the fault handler currently returns the internal message verbatim |
| Whether a deliberate client error keeps its message | Yes — it was written to be shown | A generic message for everything — the client errors are the application's own words, such as "invalid credentials", and hiding them makes the interface less useful | the client-error class already carries a status and a safe message |
| Where the fault detail is written | The structured log, with the request's identifier | Discarded — a fault with no record is a fault nobody can investigate | the fault handler already logs the message and the stack |
| The form of a log line | One JSON object per line | A second, machine-only format beside the human format — two formats leave the operator unsure which one the tooling parses | the existing logger writes a human line with colour codes and an appended JSON blob |
| How the request identifier is chosen | A supplied identifier when the client sends one, a generated one otherwise | Always generated — a client that reports a failure with its own identifier could not be matched to the server's record | there is no identifier mechanism today |
| What the readiness probe consults | The database only | The database and the model runtime — a model runtime that is down degrades the generation feature but does not stop the application serving profiles, conversations, practice, and reports | the application's own note on the public health response states that the overall verdict follows the database alone |
| Whether the model runtime runs in the application's container | No — it is a separate service the application treats as optional | Bundling it — the weights are multi-gigabyte and would make every application rebuild expensive and slow | the application boots without contacting the model runtime today |
| Whether the uploaded-file storage is a named volume | Yes | An anonymous container filesystem — the storage root is outside version control, so an unreferenced container filesystem loses every uploaded file on rebuild | the storage root is ignored by version control, so it cannot be restored from the repository |
| What the backup covers | The database | The database and the uploaded files — the files are re-derivable from their source material, and including them makes the procedure slow | the storage root is derived material |
| Whether the restore asks before writing | It states the target database before writing | Writing without saying — a restore against the wrong target destroys the live data it was meant to replace | the project's own reset command drops the database outright and must never run against production |
| Where the transaction boundary around a migration lives | In the runner alone; the migration files carry no transaction control | Keeping the files' own transaction statements — an inner commit ends the runner's transaction before the migration is recorded, so a failure in between leaves the migration to re-run | ten of the sixteen migration files open and close their own transaction |
| How a failing dependency check treats its connection | It releases the connection on every path | Leaving the release to the success path — a broken database leaks one connection per probe from a pool of ten, and the health probe is unauthenticated | the probe releases its client only after the query succeeds |
| What an unsigned caller receives from a session-guarded route | The unauthorized status, from every route that guards on a session | A server fault from the routes that use the identifier form of the guard — the caller learns that something broke rather than that they are not signed in | the identifier form of the session guard raises a generic error while its sibling raises an unauthorized one |
| Whether the server trusts the proxy in front of it | It trusts the configured number of proxy hops, and records the forwarded address | Trusting every hop unconditionally — the forwarded address is a header the client can set, so trusting it without a bound lets a caller choose its own rate-limit key | the server sets no proxy trust today, so behind a proxy every request appears to come from the proxy |
| What an unmatched path receives | A not-found response | The client document — a mistyped API path returns a page of markup, which a caller reading a response body cannot interpret | the static handler's catch-all answers every unmatched path with the client document |
| What an unhandled rejection does | It runs the same drain as a termination signal | Exiting immediately — the drain ends the long-lived streams and releases the pool, which the runtime's default handler skips | the bootstrap registers no rejection or exception handler |

## Risks & Concerns

| Concern | Impact | Mitigation |
| -------- | ------ | ---------- |
| Failing to start when the database is unreachable changes the developer workflow | A developer running the server before the database now sees a crash rather than a running-but-broken process | The failure message names the database explicitly, and the project's developer setup brings the database up first |
| Bounding the model calls fails a slow but healthy model | A long completion on a CPU-only model runtime is abandoned rather than delivered | The bound applies per call rather than to the whole request, the value is configurable, and the existing default is generous enough for a CPU-hosted model |
| A generic fault message removes information the operator had | An operator debugging from the browser sees less than before | The internal detail is in the log, correlated by the request identifier that is also returned to the client |
| Caching the model name means a runtime that gains or loses a model is not noticed until restart | A model that is removed after the cache is populated produces a confusing upstream failure | The cache is invalidated by an explicit call, and the administrative health snapshot reports the model's actual presence |
| Ending the long-lived streams on shutdown disconnects the notification bell | A client in the browser sees its stream close during a deployment | The client already reconnects on stream error, and the deployment replaces the instance immediately |
| The final image carries only the runtime dependencies, so the manual migration command cannot run inside it | The container cannot run the migration command itself | The server's bootstrap applies the migrations on start, and the compose file orders the startup accordingly |
| The image builds the client, so an application-only change rebuilds the client too | Slower builds | The client build is cached by the build layer, and the two builds are separate layers |
| Removing the migration files' own transaction statements changes files that are already applied | A migration already recorded as applied keeps its effect; only the statement removal changes, so the file's content differs from what was applied | The statements are removed from every file, including the ones already applied, so the next fresh database applies exactly what a migrated one has |
| Trusting the proxy changes the recorded request address | The address in the access log and the rate-limit key changes from the proxy's to the client's | The trust is a configured hop count defaulting to one, matching the single reverse proxy in the deployment design |
| A not-found handler answers paths the client document used to answer | A deep link that the client document used to serve now receives a not-found | The client uses hash routing, so every real client path is the document's root; the not-found handler is mounted after the static handler's document route |
