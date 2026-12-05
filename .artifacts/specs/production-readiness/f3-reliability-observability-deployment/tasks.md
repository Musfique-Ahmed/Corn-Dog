---
name: f3-reliability-observability-deployment
spec: .artifacts/specs/production-readiness/f3-reliability-observability-deployment/spec.md
design: .artifacts/specs/production-readiness/f3-reliability-observability-deployment/design.md
status: ready
---

# Tasks: Reliability, Observability, and Deployment

## Scope

This breakdown covers the reliability, observability, and deployment work for the TrustCal production-readiness programme's third feature: gating the server's start on a reachable database, bounding every call to the model runtime, reporting a timeout as a timeout, shutting down cleanly on a termination signal, keeping internal detail out of the browser's responses and out of the records shown to the user, making every log line machine-readable, giving every request a traceable identifier, separating the liveness and readiness probes, building a container image, bringing the whole stack up from one command with ordered dependencies and persisted storage, and giving the database a backup and a restore. It excludes authorization, security hardening, and every frontend concern; it excludes multi-instance deployment, log aggregation, alerting, and certificate management.

**Runner:** `npm run typecheck && npm test`

## Task List

### [x] T-1: Gate the server's start on a reachable database
- **Slice:** S-1 — The server only serves traffic it can serve
- **Description:** Add a reachability check to the bootstrap that runs before the migrations and before the server listens, and make the migration runner's strict mode raise when the database cannot be reached instead of returning normally. Give the manual migration command the same strict behavior and a failure exit status.
- **Builds:** Startup gate
- **Depends on:** none
- **Covers:** AC-1.1, AC-1.2, AC-1.3, AC-1.4
- **Test:** `tests/reliability.startup.test.ts` — the server does not begin listening when the database cannot be reached and the failure names the database
- **Test:** `tests/reliability.startup.test.ts` — the server begins listening when the database can be reached
- **Test:** `tests/reliability.startup.test.ts` — the server does not begin listening when a migration cannot be applied
- **Test:** `tests/reliability.startup.test.ts` — the manual migration command reports the failure and exits with a failure status
- **Gate:** an unreachable database stops the start and the manual command exits with a failure status
- **Done when:** the server and the migration command both fail loudly when the database is absent.

### [x] T-2: Bound every model call and report a timeout as a timeout
- **Slice:** S-2 — A stalled dependency cannot hold a request forever
- **Description:** Give the model client a per-call deadline combined with the caller's own cancellation, use the configuration value that exists but is read by nothing, and raise a typed timeout error that the fault handling can distinguish from a connection failure. Cache the resolved model name so a batch of chunks no longer pays a model-resolution round trip each.
- **Builds:** Model call timeout, Model resolution cache
- **Depends on:** none
- **Covers:** AC-2.1, AC-2.2, AC-2.3, AC-2.4
- **Test:** `tests/reliability.ollama.test.ts` — a model that accepts a request and never answers is abandoned after the configured time
- **Test:** `tests/reliability.ollama.test.ts` — the configured timeout is the one applied
- **Test:** `tests/reliability.ollama.test.ts` — a caller's cancellation abandons the upstream call
- **Test:** `tests/reliability.ollama.test.ts` — an exceeded call is identified as a timeout rather than an unknown fault
- **Gate:** a stalled model is abandoned at the configured time and the failure is identified as a timeout
- **Done when:** no model call can hold a request open past the configured bound.

### [x] T-3: Shut down cleanly on a termination signal
- **Slice:** S-3 — The process stops when it is asked
- **Description:** Capture the listening server, handle the termination signals, stop accepting new connections, end the notification stream's subscribers, abort the in-flight completions, release the database pool, and exit within a bounded grace period.
- **Builds:** Graceful shutdown
- **Depends on:** none
- **Covers:** AC-3.1, AC-3.2, AC-3.3
- **Test:** `tests/reliability.shutdown.test.ts` — a termination signal stops the acceptance of new connections, ends the held connections, releases the pool, and exits
- **Test:** `tests/reliability.shutdown.test.ts` — the process exits within the configured grace period while holding a long-lived stream
- **Test:** `tests/reliability.shutdown.test.ts` — an in-flight completion ends and the client is told the stream ended
- **Gate:** a termination signal drains and exits within the grace period
- **Done when:** the process always exits within the grace period on a termination signal.

### [x] T-4: Keep internal detail out of the caller's response
- **Slice:** S-4 — A fault does not describe itself to the caller
- **Description:** Map an unexpected fault to a generic message and a server-fault status while writing the internal detail to the log, keep the deliberate client errors' own status and message, sanitize the streamed failure event, and sanitize the reason recorded against a failed ingestion.
- **Builds:** Sanitized error reporting
- **Depends on:** none
- **Covers:** AC-4.1, AC-4.2, AC-4.3, AC-4.4, AC-4.5
- **Test:** `tests/reliability.errors.test.ts` — an unexpected fault answers a generic message naming no statement, no path, and no upstream error body
- **Test:** `tests/reliability.errors.test.ts` — the internal detail of the fault is written to the log
- **Test:** `tests/reliability.errors.test.ts` — a deliberate client error keeps its status and its message
- **Test:** `tests/reliability.errors.test.ts` — a streamed failure names the failure but not the upstream error body
- **Test:** `tests/reliability.errors.test.ts` — a recorded ingestion failure names the failure but not the upstream error body
- **Gate:** no response, streamed event, or persisted reason carries internal detail
- **Done when:** internal detail reaches only the log.

### [x] T-5: Make the log machine-readable and configurable
- **Slice:** S-5 — A request can be traced
- **Description:** Rewrite the logger to emit one parseable object per line carrying the event name, the level, the time, and the supplied fields, and add a configurable level so events below it are not written. Update the existing call sites to the new shape.
- **Builds:** Structured logger
- **Depends on:** none
- **Covers:** AC-5.4, AC-5.5
- **Test:** `tests/reliability.logging.test.ts` — a log line parses into the event name, the level, the time, and the supplied fields
- **Test:** `tests/reliability.logging.test.ts` — an event below the configured level is not written
- **Gate:** every log line is one parseable object and the level filters the output
- **Done when:** the log can be consumed without parsing a human format.

### [x] T-6: Give every request a traceable identifier
- **Slice:** S-5 — A request can be traced
- **Description:** Add a middleware that reads a supplied identifier or generates one, attaches it to the request and the response, and records the outcome, the duration, and the resolved caller in the access log once the response finishes.
- **Builds:** Request identifier and access log
- **Depends on:** T-5
- **Covers:** AC-5.1, AC-5.2, AC-5.3
- **Test:** `tests/reliability.logging.test.ts` — a request is assigned an identifier and it is returned in a response header
- **Test:** `tests/reliability.logging.test.ts` — the access log for a request carries that request's identifier
- **Test:** `tests/reliability.logging.test.ts` — a client-supplied identifier appears in the access log unchanged
- **Gate:** every request's access log line names the request's identifier
- **Done when:** a client report can be matched to the server's records.

### [x] T-7: Separate the liveness and readiness probes
- **Slice:** S-8 — The probes tell the truth
- **Description:** Add a liveness probe that consults no dependency and a readiness probe that consults the database alone and reports its verdict in the response's status code as well as its body, and remove the absolute storage path from the public health response.
- **Builds:** Liveness and readiness probes
- **Depends on:** none
- **Covers:** AC-8.1, AC-8.2, AC-8.3, AC-8.4
- **Test:** `tests/reliability.probes.test.ts` — the liveness probe answers alive while the database is unreachable
- **Test:** `tests/reliability.probes.test.ts` — the readiness probe answers not ready while the database is unreachable
- **Test:** `tests/reliability.probes.test.ts` — the readiness probe answers ready while the model runtime is unreachable
- **Test:** `tests/reliability.probes.test.ts` — the public health response names no absolute path on the host
- **Gate:** the two probes answer different questions and the public response leaks no host path
- **Done when:** a degraded model runtime does not take the application out of rotation.

### [x] T-8: Build the container image
- **Slice:** S-6 — The stack comes up in the right order
- **Description:** Add a multi-stage image definition — a stage carrying the development dependencies that compiles the server and builds the client, and a final stage carrying only the runtime dependencies, the compiled output, the built client, and the storage directory — plus an ignore file that keeps the environment file, the version-control directory, the local data, and the build output out of the build context.
- **Builds:** Container image
- **Depends on:** none
- **Covers:** AC-6.5, AC-6.6
- **Test:** `tests/reliability.image.test.ts` — the image definition compiles the server, builds the client, starts the server from the compiled path, installs only the runtime dependencies in the final stage, and copies no environment file
- **Test:** `tests/reliability.image.test.ts` — the ignore file excludes the environment file and the local data directory
- **Gate:** the image builds from a clean checkout and carries no secret
- **Done when:** a clean checkout produces a runnable image with no secret inside it.

### [x] T-9: Bring the stack up from one command
- **Slice:** S-6 — The stack comes up in the right order
- **Description:** Extend the compose file with the application service and the model runtime service, give the database a health check, make the application wait for the database's health but not for the model runtime, mount the uploaded-file storage on a named volume, and correct the port note in the project guidance to match what the compose file and the configuration actually use.
- **Builds:** Compose stack
- **Depends on:** T-8
- **Covers:** AC-6.1, AC-6.2, AC-6.3, AC-6.4
- **Test:** `tests/reliability.compose.test.ts` — the compose file defines the database, the model runtime, and the application, with the application depending on the database's health
- **Test:** `tests/reliability.compose.test.ts` — the application does not wait for the model runtime's health
- **Test:** `tests/reliability.compose.test.ts` — the storage root is mounted on a named volume
- **Test:** `tests/reliability.compose.test.ts` — the project guidance names the host port the compose file actually maps
- **Gate:** one command brings up the stack with the dependencies ordered and the storage persisted
- **Done when:** a second person can follow the documentation and run the application.

### [x] T-10: Back up and restore the database
- **Slice:** S-7 — The data can be backed up and restored
- **Description:** Add a backup command that writes a dump and reports where it went, a restore command that states the target database before writing to it, and the package scripts that invoke both.
- **Builds:** Backup and restore commands
- **Depends on:** none
- **Covers:** AC-7.1, AC-7.2, AC-7.3
- **Test:** `tests/reliability.backup.test.ts` — the backup command writes a dump file and reports its path
- **Test:** `tests/reliability.backup.test.ts` — the restore command restores the data a backup contains
- **Test:** `tests/reliability.backup.test.ts` — the restore command states the target database before writing to it
- **Gate:** a backup can be taken and restored with the project's own commands
- **Done when:** the database can be recovered from a backup without external tooling.

### [x] T-11: Stop the server's own bookkeeping from consuming its resources
- **Slice:** S-9 — The server's own bookkeeping does not consume the resources it needs
- **Description:** Release the dependency probe's connection on the failure path so a broken database no longer leaks a pool connection per probe, make the identifier form of the session guard raise the unauthorized error its sibling raises so a caller with no session receives an unauthorized status instead of a server fault, and make the readiness probe report its verdict in the response's status code so an orchestrator that reads only the status routes traffic away from an instance that cannot serve.
- **Builds:** Connection-safe dependency probe, Uniform session rejection
- **Depends on:** none
- **Covers:** AC-9.1, AC-9.2, AC-9.3
- **Test:** `tests/reliability.resourceExhaustion.test.ts` — repeated failing database probes leave the pool able to open a connection
- **Test:** `tests/reliability.resourceExhaustion.test.ts` — a route guarded by the identifier form of the session guard answers an unauthorized status for a caller with no session
- **Test:** `tests/reliability.resourceExhaustion.test.ts` — the readiness probe's response status code reports not ready while the database is unreachable
- **Gate:** a hundred failing health probes leave the pool intact, an unsigned caller receives an unauthorized status, and the readiness probe's status code reports the verdict
- **Done when:** no diagnostic path leaks a connection, every session-guarded route refuses the same way, and the readiness verdict is visible to a status-code-only reader.

### [x] T-12: Resolve the proxy, the unmatched path, and the unhandled rejection
- **Slice:** S-9 — The server's own bookkeeping does not consume the resources it needs
- **Description:** Configure the proxy trust so the recorded request address is the originating client's address rather than the proxy's, mount a not-found handler ahead of the client document so an unmatched path answers as not found, and register a rejection handler that runs the same orderly drain as a termination signal.
- **Builds:** Proxy trust and path resolution, Process-level rejection handler
- **Depends on:** T-3
- **Covers:** AC-9.4, AC-9.5, AC-9.6
- **Test:** `tests/reliability.resourceExhaustion.test.ts` — an unmatched application path answers a not-found status rather than the client document
- **Test:** `tests/reliability.resourceExhaustion.test.ts` — a request forwarded through a proxy with the originating address is recorded with that address
- **Test:** `tests/reliability.resourceExhaustion.test.ts` — an unhandled rejection drains the server and exits
- **Gate:** an unmatched path answers not found, the recorded address is the client's, and an unhandled rejection drains and exits
- **Done when:** the server records the real caller, answers unknown paths as unknown, and exits in order on an unhandled rejection.

### [x] T-13: Apply each migration exactly once
- **Slice:** S-9 — The server's own bookkeeping does not consume the resources it needs
- **Description:** Remove the transaction statements that ten of the migration files carry around their own contents, so the runner's transaction is the only one in effect and a migration is either applied and recorded or neither.
- **Builds:** Single-transaction migration runner
- **Depends on:** none
- **Covers:** AC-9.7, AC-9.8
- **Test:** `tests/reliability.migrations.test.ts` — running the migrations twice leaves each migration's changes present once and each recorded as applied
- **Test:** `tests/reliability.migrations.test.ts` — a migration that fails part-way leaves none of its changes in the schema
- **Gate:** the migrations run twice with no change and no re-application
- **Done when:** a migration is applied exactly once or not at all.

## Commit Boundary Notes

- T-1 through T-13 are one commit each.
- T-6 lands after T-5 because the access log is written through the structured logger.
- T-9 lands after T-8 because the compose file refers to the image the image definition produces.
- T-12 lands after T-3 because the rejection handler runs the shutdown sequence T-3 builds.
- T-4, T-5, T-7, T-8, T-10, T-11, and T-13 are independent of one another and of T-1 through T-3, so they may land in any order.
