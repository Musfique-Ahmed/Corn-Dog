---
name: f3-reliability-observability-deployment
sources:
  - none
user-facing: false
status: ready
created: 2026-10-29
branch: f3-reliability-observability-deployment
---

# Feature: Reliability, Observability, and Deployment

## Overview

TrustCal starts without checking whether its database is reachable, waits indefinitely on a model that has stopped answering, answers a server fault by sending the internal error text to the browser, keeps no record of what happened during a request, and cannot be deployed by a second person following its own documentation — the project has no container image, no application service in its compose file, and a port note in its own guidance that contradicts the code.

This feature makes the application operable: it refuses to start when the database is unreachable, bounds every call to the model runtime, shuts down cleanly when the orchestrator asks it to, answers faults without leaking internals, records what happened in a form a machine can read, and ships with a container image and a compose file that brings the whole stack up with its dependencies in the right order and its data in the right places.

## Baseline

The server boots by running migrations and then listening, unconditionally. When the database is unreachable, the migration step logs a warning and returns normally, and the server starts anyway — so a container that comes up healthy serves nothing but errors. Migrations that fail on bad SQL do stop the process, and each migration file runs inside its own transaction against a tracking table, so that half of the schema is the only failure mode.

The model client has no timeout of its own. Its one timeout signal comes from the caller aborting when the browser disconnects, so a model that accepts a connection and then stops answering holds the HTTP request open forever. A configuration value for the model timeout exists in the configuration module and is read by nothing. The model's failure text — including the upstream runtime's own error body — is embedded in the thrown message, which reaches the browser both in the streamed error events and in the server-fault response body. Batch embedding is a serial loop, and each call in it re-resolves the model name, so embedding a document costs one sequential upstream round trip per chunk plus one per batch.

Nothing handles a termination signal. The process holds the database pool open, holds every open notification stream open, and exits only when it is killed outright. The application's own text-to-speech client already demonstrates the correct shape — a timeout signal and a typed timeout error — and the model client does not use it.

The fault handler returns the internal error message verbatim in the server-fault response body. A database error message carries the failing statement and its constraint; a filesystem error carries an absolute path; the model's message carries the upstream runtime's own error body. Three separate paths also write caught error messages into a persisted column that is later returned to the browser.

Logging is a human-formatted line with ANSI colour and a JSON blob appended, at three call sites in one file. There is no request identifier, no access log, no metric, and no error tracker. The health endpoint performs a live database check and a live model check on every call, sequentially, and reports an absolute server path in a public response.

There is no container image and no ignore file for one. The compose file brings up a database alone, mapping host port 5433 to container port 5432 — and the project guidance states that the host port is 5432, which the code and the example environment file both contradict. There is no application service, no model service, no health check, no ordered startup, no volume for uploaded files, and no way to back up or restore the database.

Several of the server's own mechanisms consume the resources it needs. The database health check releases its connection only on the success path, so a broken database leaks one connection per probe from a pool of ten, and the health endpoint is unauthenticated. The session resolver raises a generic error where its sibling raises an unauthorized one, so a caller with no session receives a server error instead of an unauthorized status. The migration runner wraps each migration in a transaction that ten of the migration files commit from the inside, so a failure between the schema change and its recording leaves the migration to re-run. The server does not trust its reverse proxy, so the request address it records and rate-limits against is the proxy's, and it registers no handler for an unhandled rejection.

## Goals

- [ ] **G-1** — The server refuses to serve traffic it cannot serve, bounds every call to an external runtime, and shuts down cleanly when asked.
- [ ] **G-2** — A fault never reaches the browser as internal detail.
- [ ] **G-3** — Every request can be traced through the logs, and the logs are readable by a machine.
- [ ] **G-4** — The application can be built, started, backed up, and restored by following the project's own documentation.
- [ ] **G-5** — The server's own diagnostics, routing, and bookkeeping do not consume the resources it needs to serve traffic, and a migration is applied exactly once or not at all.

## Non-Goals

- Authorization and data isolation — F1.
- Rate limiting, response headers, cross-site rejection, and URL safety — F2.
- Frontend correctness, accessibility, and performance — F4.
- Multi-instance deployment, horizontal scaling, and a shared session or notification bus — the notification bus is in-process, so a second instance would not see the first's events. A single-instance deployment is the target.
- TLS termination and certificate management — a reverse proxy's job.
- Log aggregation, dashboarding, and alerting infrastructure — the application emits the signals; collecting them is an operator's job.
- Frontend performance and bundle work.

## Glossary

| Term | Definition |
| --- | --- |
| Liveness | Whether the process is running and should be kept running. It does not consult any dependency. |
| Readiness | Whether the process can serve traffic now. It consults the database but not the model runtime, because a model that is down is a degradation, not a crash. |
| Graceful shutdown | Stopping the acceptance of new connections, ending the connections that are already open, releasing the database pool, and exiting within a bounded time. |
| Structured log | A log line that is a single machine-parseable object, carrying the event name, the level, the time, and the fields relevant to the event. |
| Request identifier | A value assigned to one request and carried in the log line for that request, so a client's report can be matched to the server's records. |
| Restore | Returning a database to a state captured by a backup. |
| Drain | Ending the long-lived response streams so the process can exit. |

## User Stories

### S-1: The server only serves traffic it can serve (P-1)

**As a** platform operator, **I want** the server to refuse to start when its database is unreachable, **so that** a broken instance is visible as a failed instance rather than as a running service that fails every request.

**Acceptance Criteria:**

#### AC-1.1: An unreachable database stops the start
```gherkin
Scenario: The server refuses to start without its database
  Given a configuration whose database cannot be reached
  When the server starts
  Then the server does not begin listening
  And the failure names the database as the cause
```
#### AC-1.2: A reachable database still starts
```gherkin
Scenario: The server starts with its database
  Given a configuration whose database can be reached
  When the server starts
  Then the server begins listening
```
#### AC-1.3: A failing migration still stops the start
```gherkin
Scenario: The server refuses to start on a failing migration
  Given a migration that cannot be applied
  When the server starts
  Then the server does not begin listening
```
#### AC-1.4: The manual migration command reports the failure
```gherkin
Scenario: The migration command fails when the database is unreachable
  Given a configuration whose database cannot be reached
  When the migration command runs
  Then the command reports the failure and exits with a failure status
```

### S-2: A stalled dependency cannot hold a request forever (P-1)

**As a** signed-in user, **I want** a stalled model runtime to fail my request promptly, **so that** the page tells me something went wrong instead of spinning indefinitely.

**Acceptance Criteria:**

#### AC-2.1: Every model call is bounded
```gherkin
Scenario: A stalled model call is abandoned
  Given a model runtime that accepts a request and never answers
  When a caller requests a completion
  Then the call is abandoned after the configured time
  And the caller receives a failure
```
#### AC-2.2: The timeout is configurable
```gherkin
Scenario: The configured timeout is honored
  Given a configured model timeout
  When a model call exceeds it
  Then the call is abandoned at the configured time
```
#### AC-2.3: A client's own cancellation still cancels
```gherkin
Scenario: A disconnected client cancels its call
  Given a caller who disconnects while a completion is running
  When the disconnection happens
  Then the upstream call is abandoned rather than continuing
```
#### AC-2.4: A timeout is distinguishable from other failures
```gherkin
Scenario: A timeout is reported as a timeout
  Given a model call that exceeded the configured time
  When the failure is reported
  Then the failure is identified as a timeout rather than an unknown fault
```

### S-3: The process stops when it is asked (P-1)

**As a** platform operator, **I want** the server to shut down cleanly on a termination signal, **so that** a deployment can roll without dropping a request or holding the port.

**Acceptance Criteria:**

#### AC-3.1: A termination signal drains and exits
```gherkin
Scenario: The server exits on a termination signal
  Given a running server
  When it receives a termination signal
  Then it stops accepting new connections
  And it ends the connections it is holding
  And it releases the database pool
  And it exits
```
#### AC-3.2: The drain is bounded
```gherkin
Scenario: The server exits within the grace period
  Given a running server holding a long-lived stream
  When it receives a termination signal
  Then it exits within the configured grace period
```
#### AC-3.3: An in-flight completion is abandoned on shutdown
```gherkin
Scenario: Shutdown ends an in-flight completion
  Given a running server producing a completion
  When it receives a termination signal
  Then the completion ends and the client is told the stream ended
```

### S-4: A fault does not describe itself to the caller (P-1)

**As a** signed-in user, **I want** a failure to tell me what went wrong in terms I can act on, **so that** I am not shown the server's internals.

**Acceptance Criteria:**

#### AC-4.1: A server fault carries no internal detail
```gherkin
Scenario: A server fault carries a generic message
  Given a request that fails with an unexpected fault
  When the response is received
  Then the response carries a generic failure message
  And it names no statement, no path, and no upstream error body
```
#### AC-4.2: The internal detail is still recorded
```gherkin
Scenario: The fault is recorded internally
  Given a request that fails with an unexpected fault
  When the failure is handled
  Then the internal detail is written to the log
```
#### AC-4.3: A deliberate client error still explains itself
```gherkin
Scenario: A client error keeps its message
  Given a request that fails with a deliberate client error
  When the response is received
  Then the response carries the message the application chose
  And the status is the one the application chose
```
#### AC-4.4: A streamed failure carries no upstream error body
```gherkin
Scenario: A streamed failure is sanitized
  Given a completion whose upstream call fails with a detailed error
  When the failure is streamed to the client
  Then the streamed message names the failure but not the upstream error body
```
#### AC-4.5: A persisted failure record carries no internal detail
```gherkin
Scenario: A stored failure reason is sanitized
  Given an ingestion whose upstream call fails with a detailed error
  When the failure is recorded against the resource
  Then the record names the failure but not the upstream error body
```

### S-5: A request can be traced (P-1)

**As a** platform operator, **I want** every request to carry an identifier that appears in the log line for that request, **so that** a client report can be matched to the server's records.

**Acceptance Criteria:**

#### AC-5.1: Every request receives an identifier
```gherkin
Scenario: A request is assigned an identifier
  Given any request
  When it is received
  Then the request is assigned an identifier
  And the identifier is returned in a response header
```
#### AC-5.2: The identifier appears in the access log
```gherkin
Scenario: The access log names the request
  Given a request that has been answered
  When the access log for that request is read
  Then it carries the request's identifier
```
#### AC-5.3: A supplied identifier is preserved
```gherkin
Scenario: A client-supplied identifier is used
  Given a request carrying an identifier
  When the request is received
  Then the same identifier appears in the access log
```
#### AC-5.4: The log is machine readable
```gherkin
Scenario: A log line is one parseable object
  Given a log line
  When it is parsed
  Then it yields the event name, the level, the time, and the request identifier
```
#### AC-5.5: The log level is configurable
```gherkin
Scenario: The configured level filters the log
  Given a configured log level
  When events below that level are emitted
  Then they are not written
```

### S-6: The stack comes up in the right order (P-1)

**As a** platform operator, **I want** the whole application to come up from one command with its dependencies ordered and its data persisted, **so that** I can hand the project to someone else and they can run it.

**Acceptance Criteria:**

#### AC-6.1: One command brings up the application
```gherkin
Scenario: The stack starts from one command
  Given a machine with the container runtime available
  When the stack is brought up
  Then the application is reachable and answers a request
```
#### AC-6.2: The application waits for its database
```gherkin
Scenario: The application starts after its database is healthy
  Given the stack is brought up from cold
  When the application container starts
  Then it begins serving only after its database reports healthy
```
#### AC-6.3: The model runtime is not a startup dependency
```gherkin
Scenario: The application starts while the model runtime is unavailable
  Given the model runtime is not reachable
  When the stack is brought up
  Then the application still starts and reports the model runtime as unavailable
```
#### AC-6.4: The uploaded files survive a rebuild
```gherkin
Scenario: Stored files persist across an image rebuild
  Given an uploaded file
  When the application image is rebuilt and restarted
  Then the file is still present
```
#### AC-6.5: The build is reproducible from the repository
```gherkin
Scenario: The image builds from a clean checkout
  Given a clean checkout of the repository
  When the image is built
  Then the build succeeds and produces a runnable image
```
#### AC-6.6: Nothing secret enters the image
```gherkin
Scenario: The image carries no secret
  Given a built image
  When its contents are inspected
  Then it carries no environment file and no credential
```

### S-7: The data can be backed up and restored (P-1)

**As a** platform operator, **I want** the database to be backed up and restorable with the project's own commands, **so that** a mistake or a lost volume is recoverable.

**Acceptance Criteria:**

#### AC-7.1: A backup can be taken
```gherkin
Scenario: A backup file is written
  Given a running database
  When the backup command runs
  Then a backup file is written
  And the command reports where it was written
```
#### AC-7.2: A backup can be restored
```gherkin
Scenario: A backup is restored
  Given a backup file
  When the restore command runs
  Then the database holds the data the backup contains
```
#### AC-7.3: The restore refuses to run against the wrong target
```gherkin
Scenario: A restore names its target
  Given a restore command
  When it runs
  Then it states which database it will write to before writing to it
```

### S-8: The probes tell the truth (P-1)

**As a** platform operator, **I want** separate liveness and readiness probes, **so that** a degraded model runtime does not take the application out of rotation while a lost database does.

**Acceptance Criteria:**

#### AC-8.1: The liveness probe does not consult a dependency
```gherkin
Scenario: Liveness answers while the database is down
  Given a running server whose database is unreachable
  When the liveness probe is called
  Then it answers that the process is alive
```
#### AC-8.2: The readiness probe reflects the database
```gherkin
Scenario: Readiness answers false without the database
  Given a running server whose database is unreachable
  When the readiness probe is called
  Then it answers that the server is not ready
```
#### AC-8.3: The readiness probe does not fail for a model that is down
```gherkin
Scenario: Readiness answers true while the model runtime is down
  Given a running server whose model runtime is unreachable
  When the readiness probe is called
  Then it answers that the server is ready
```
#### AC-8.4: The public health response carries no internal path
```gherkin
Scenario: The public health response hides the storage path
  Given a running server
  When the public health response is read
  Then it names no absolute path on the host
```

**Independent Test:** Bring the stack up from a clean checkout, confirm the application answers, take a backup, restore it, confirm the data survives, then send a termination signal and confirm the process exits promptly and the port is released.

### S-9: The server's own bookkeeping does not consume the resources it needs (P-1)

**As a** platform operator, **I want** the server's diagnostics, routing, and bookkeeping not to consume the resources it needs to serve traffic, **so that** a dependency outage does not turn into a self-inflicted outage.

**Acceptance Criteria:**

#### AC-9.1: A failed dependency check does not consume a connection
```gherkin
Scenario: A failing database check leaves the pool intact
  Given a running server whose database is unreachable
  When the health probe is called repeatedly
  Then the server can still open connections
```
#### AC-9.2: A caller with no session receives an unauthorized status, not a server error
```gherkin
Scenario: A caller with no session receives an unauthorized status
  Given a caller with no session
  When the caller requests an endpoint that needs a session
  Then the request is refused with an unauthorized status
```
#### AC-9.3: A readiness probe that cannot reach the database answers a failing status code
```gherkin
Scenario: Readiness answers a failing status code without the database
  Given a running server whose database is unreachable
  When the readiness probe is called
  Then the response's status code reports the server is not ready
```
#### AC-9.4: An unmatched application path answers as not found
```gherkin
Scenario: An unmatched application path is not found
  Given a running server
  When a caller requests an application path that does not exist
  Then the response reports that the path was not found
```
#### AC-9.5: The server records the address the request actually came from
```gherkin
Scenario: The request address is the originating address behind a proxy
  Given a running server behind a reverse proxy
  When the proxy forwards a request carrying the originating address
  Then the recorded request address is the originating address
```
#### AC-9.6: An unhandled rejection ends the process in an orderly way
```gherkin
Scenario: An unhandled rejection drains and exits
  Given a running server
  When an unhandled rejection occurs
  Then the process drains its connections and exits
```
#### AC-9.7: A migration is applied exactly once
```gherkin
Scenario: A migration is recorded as applied
  Given a database with no applied migrations
  When the migrations run twice
  Then each migration's changes are present once and each is recorded as applied
```
#### AC-9.8: A migration that fails part-way leaves nothing behind
```gherkin
Scenario: A failing migration leaves no partial schema
  Given a database with no applied migrations
  When a migration fails part-way
  Then the schema contains none of that migration's changes
```

**Independent Test:** Point the server at an unreachable database, call the health probe repeatedly until the pool's connection limit, then restore the database and confirm the server still serves requests; then run the migrations twice and confirm each migration's changes are present once and recorded once.

## Assumptions

| ID | Assumption | Rationale | Status |
| --- | --- | --- | --- |
| ASM-1 | The database is the only dependency whose absence makes the server unable to serve traffic. | Every request path resolves the caller or reads application data through the database; the model runtime is consulted only for generation, which can degrade. | confirmed |
| ASM-2 | The deployment target is a single application instance. | The notification bus and the session cache are in-process, so a second instance would not receive the first's events or share its rate-limit counters. | confirmed |
| ASM-3 | The model timeout applies per upstream call, not to the whole request. | A completion legitimately performs several upstream calls — retrieval, embedding, then generation — and a slow but healthy model must not be failed by an end-to-end bound. | confirmed |
| ASM-4 | The application image carries the compiled server and the built client, and starts the server directly. | The server serves the built client from the same process, so one image and one process serve both. | confirmed |
| ASM-5 | The model runtime runs outside the application container and is reached over the network. | The model and its weights are multi-gigabyte and are not rebuilt with the application; the application must tolerate its absence at start. | confirmed |
| ASM-6 | The database is the only state that must be backed up. | The uploaded-file storage is derived material that can be re-ingested; the application data cannot. | confirmed |
| ASM-7 | Log output becomes machine-readable rather than gaining a second format. | Two formats would leave the operator unsure which to parse; one parseable format serves both human and machine readers. | confirmed |
| ASM-8 | The migration command's exit status reflects its outcome. | A command that reports failure but exits successfully cannot be used in an automated deployment sequence. | confirmed |
| ASM-9 | The migration files' own transaction control is removed, so the runner's transaction is the only one in effect. | Ten of the sixteen files open and close a transaction around their own contents, which ends the runner's transaction before the migration is recorded. The runner is the single place that can decide what a migration's boundary is. | confirmed |
| ASM-10 | The server trusts the proxy it is deployed behind, configured rather than assumed. | The rate limiter F2 introduces keys on the request address when no user is resolved, and the access log F3 introduces records it. Both are wrong behind a proxy that does not declare itself. | confirmed |
| ASM-11 | An unmatched application path is answered as not found rather than falling through to the client document. | The static handler's catch-all answers every unmatched path with the client document, so a mistyped API path returns a page of markup instead of an error. | confirmed |

## Open Questions

| ID | Question | Answer | Status |
| --- | --- | --- | --- |
| OQ-1 | Should the migration command remain non-failing when the database is unreachable, so that a developer can run the server before starting the database? | No. The command reports the failure and exits with a failure status. The server's own start path is where the developer-facing leniency lives, and a command that reports success after skipping its work cannot be trusted in a deployment sequence. | answered |
| OQ-2 | Should the container include the model runtime and its weights? | No. The model runtime runs as its own service and the application treats it as an optional dependency. This keeps the application image small and its rebuild fast, and it makes the degradation path the default rather than the exception. | answered |
| OQ-3 | Should the uploaded-file storage be included in the backup? | No. The backup covers the database. The uploaded files are re-derivable from their source material, and including a growing file tree would make the backup procedure heavy and slow. | answered |

## References

- TrustCal production readiness audit — `.artifacts/research/production-readiness-audit.md`
- TrustCal project guidance — `PUKU.md`
- F1 authorization and data isolation — `.artifacts/specs/production-readiness/f1-authorization-fixes/spec.md`
- F2 security hardening — `.artifacts/specs/production-readiness/f2-security-hardening/spec.md`
