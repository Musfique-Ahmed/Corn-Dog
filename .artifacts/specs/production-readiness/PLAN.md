---
name: production-readiness
status: ready
created: 2026-10-29
---

# TrustCal Production-Readiness Plan

## The shape of the work

The audit found that TrustCal's problems are not a list of unrelated bugs. They are four concentric rings, each one underneath the last, and each ring has to be closed before the one above it means anything:

1. **Authorization.** The application does not know who is allowed to do what. A student can promote themselves to administrator; three administrative endpoints list every user's email and every cohort's membership to anyone; the chat service reads and writes any conversation by identifier; the retrieval query draws assistant context from resources belonging to other users; and a teacher can write notes about, target assignments at, and read at-risk alerts naming students in cohorts they do not belong to.

2. **Security hardening.** The application accepts requests from anywhere, at any rate, from any origin, and fetches any URL the caller names — including one on the host's own private network. The password path blocks the event loop on every attempt. An exported spreadsheet executes whatever a student typed into their display name.

3. **Reliability, observability, and deployment.** The application starts when it cannot serve, waits forever on a model that has stopped answering, tells the browser what went wrong inside, keeps no trace of what happened, leaks a pool connection on every failed health check, re-applies a migration whose recording was lost, and cannot be run by anyone but the person who wrote it.

4. **Frontend correctness, accessibility, and performance.** Two teacher pages cannot function at all, signing in with a password never lands the user in the application, three of four evidence chips are illegible in the light theme, the upload control is unreachable from the keyboard, and the heaviest dependency downloads before the first page renders.

The plan ships these as four separately-shippable features, in that order. F1 goes first and alone: a rate limit is meaningless while the identity behind a request is untrustworthy, and a deployment is premature while the application serves another user's data.

**Total: 44 tasks across 4 features, 31 slices, 157 acceptance criteria.**

---

## F1 — Authorization and Data Isolation (P0)

`specs/production-readiness/f1-authorization-fixes/` · **9 tasks** · ships first, alone

### The defects

| # | Defect | Where | Impact |
|---|--------|-------|--------|
| 1 | Profile update builds its column list from the keys of the submitted object | `server/users/repository.ts:304` | A student sets their own role to administrator with one request |
| 2 | `requireAdmin` is called at one of four administrative handlers | `server/routes/admin.ts:100` | The user directory, the cohort directory, and the health snapshot answer anyone |
| 3 | Chat routes resolve a conversation by identifier alone | `server/routes/chat.ts:28,66` | Any signed-in user reads, writes, and streams any conversation |
| 4 | Chat-resource routes have no ownership check | `server/routes/chats.ts:98-138` | Any signed-in user reads and rewrites any conversation's attachments |
| 5 | Retrieval query has no owner predicate | `server/chat/repository.ts:157` | Assistant answers are grounded in other users' material |
| 6 | Profile endpoint resolves the default account | `server/routes/user.ts:12` | The user sees someone else's profile |
| 7 | A private note accepts any student identifier | `server/teacherNotes/service.ts:20` | A teacher writes notes about a colleague's students |
| 8 | An assignment target accepts any student identifier | `server/assignments/service.ts:251` | A teacher targets an assignment at a student in another cohort |
| 9 | The at-risk alert list is gated on membership, not on role | `server/routes/cohorts.ts:134` | The students on the watch list can read the list naming them |
| 10 | The runtime status endpoint has no session requirement | `server/routes/user.ts:55` | Anyone can read the server's model inventory |
| 11 | Authorization tests re-implement the checks | `tests/studentCantAccessTeacherApis.test.ts:52-115` | The suite passes against a permissive implementation |
| 12 | No continuous integration | — | A regression blocks nothing |
| 13 | 156 changed and 46 untracked files, uncommitted | — | The fixes would land on an unreviewable base |

### The tasks

| Task | What it does | Depends on |
|------|--------------|-----------|
| T-1 | Commit the redesign as a coherent series | — |
| T-2 | Restrict profile writes to an allowlist | T-1 |
| T-3 | Return the signed-in user's own profile | T-2 |
| T-4 | Gate the administrative endpoints | T-1 |
| T-5 | Enforce conversation ownership across the chat routes | T-1 |
| T-6 | Constrain retrieval to the caller's own resources | T-5 |
| T-7 | Add the HTTP-level authorization test seam | T-2…T-6 |
| T-8 | Run the checks automatically on every change | T-7 |
| T-9 | Bound a teacher's authority over a student to their own cohorts | T-1 |

**Gate:** a profile update carrying the role, a foreign identifier, and credential fields leaves those columns unchanged; each administrative endpoint refuses a student and an unsigned caller; a second user's requests against a foreign conversation get a not-found and the contents are unchanged; a teacher's write about a student outside their cohorts is refused; the at-risk list refuses a student; making the shipped authorization module permissive fails the suite.

---

## F2 — Security Hardening and Abuse Controls (P1)

`specs/production-readiness/f2-security-hardening/` · **9 tasks** · ships after F1

### The defects

| # | Defect | Where | Impact |
|---|--------|-------|--------|
| 1 | No rate limit on any endpoint | — | One script exhausts memory, or signs in forever |
| 2 | Password hashing and verification are synchronous scrypt | `server/auth/password.ts:44,73` | Each attempt burns 64 MiB and blocks the event loop for everyone |
| 3 | CORS approves every origin with credentials | `server/index.ts:38-43` | Any site the user visits makes credentialed API calls |
| 4 | No security headers at all | `server/index.ts` | No content security policy, no MIME-sniffing refusal, no framing refusal |
| 5 | No cross-site request forgery protection | — | A foreign page can change the user's profile, delete their data, post into their conversations |
| 6 | Cookie secret falls back to a random per-process value | `server/auth/cookie.ts:20-32` | Every restart signs everyone out; production runs without a secret and looks healthy |
| 7 | `Secure` is opt-in through a variable nothing documents | `server/auth/cookie.ts:93` | A deployment following the example file serves the cookie in clear text |
| 8 | URL ingestion validates the protocol but not the host, and follows redirects | `server/resources/ingest.ts:170-196` | The server fetches `169.254.169.254` and returns the metadata to the caller |
| 9 | Uploaded file's declared MIME type is trusted, stored, and echoed | `server/routes/resources.ts:114,135,389` | A stored file can be served as markup |
| 10 | Exported cells escape quotes and separators but not a leading formula character | `server/reports/csv.ts:14-24` | A student's name executes as a formula on the teacher's machine when the roster is opened |

### The tasks

| Task | What it does | Depends on |
|------|--------------|-----------|
| T-1 | Make password verification non-blocking | — |
| T-2 | Add the per-tier rate limiters | T-1 |
| T-3 | Cap the request body | — |
| T-4 | Add the protective headers and the origin allowlist | — |
| T-5 | Reject cross-site state changes | T-4 |
| T-6 | Keep the URL ingestion off the private network | — |
| T-7 | Derive the stored file's type from its content | — |
| T-8 | Require the cookie secret and the secure attribute in production | — |
| T-9 | Neutralise formula-leading values in the exported spreadsheets | — |

**Gate:** the sign-in allowance is exhausted and the server keeps answering; a foreign-origin state change is refused while the event stream still connects; a loopback URL is never contacted; a production start without a secret refuses and names the missing variable; a roster export containing a formula-leading name produces a cell a spreadsheet reads as text.

---

## F3 — Reliability, Observability, and Deployment (P1)

`specs/production-readiness/f3-reliability-observability-deployment/` · **13 tasks** · ships after F2

### The defects

| # | Defect | Where | Impact |
|---|--------|-------|--------|
| 1 | The server starts when the database is unreachable | `scripts/migrate.ts:12-16` | A broken instance looks healthy and fails every request |
| 2 | The model client has no timeout of its own | `server/ai/ollama.ts:88-267` | A model that stops answering holds the request forever |
| 3 | The configured model timeout is read by nothing | `server/config.ts:60` | The bound exists on paper only |
| 4 | No termination-signal handling | `server/index.ts:120-140` | Deployments drop requests and hold the port |
| 5 | The fault handler returns the internal message verbatim | `server/index.ts:115` | The browser sees SQL statements, absolute paths, and the model's error body |
| 6 | The model's raw error body is embedded in the thrown message | `server/ai/ollama.ts:96` | The same leak, through the streamed error event |
| 7 | The log is a human-formatted line with colour codes | `server/logger.ts:13-33` | No machine can read it |
| 8 | No request identifier, no access log, no metric | — | A client report cannot be matched to the server's records |
| 9 | The health endpoint probes dependencies on every call, sequentially, and leaks an absolute path | `server/index.ts:53-65` | An expensive probe, and an internal path in a public response |
| 10 | No container image, no application service, no backup | `docker-compose.yml` | Nobody but the author can run it |
| 11 | The project guidance states the wrong host port | `PUKU.md` | A newcomer copies the example file and gets a connection error |
| 12 | The database probe releases its connection only on the success path | `server/db/pool.ts:24-36` | Each failed health check leaks one of ten connections; the health endpoint is unauthenticated |
| 13 | The identifier form of the session guard raises a generic error | `server/middleware/currentUser.ts:44` | An unsigned caller receives 500 where 401 is the contract |
| 14 | The readiness verdict appears only in the body, not the status code | `server/index.ts:53-65` | A load balancer keeps routing to an instance that cannot serve a query |
| 15 | No not-found handler for an unmatched path | `server/index.ts` | A mistyped API path returns the client document with a 200 |
| 16 | The server does not trust its reverse proxy | — | The rate-limit key and the logged request address are the proxy's, not the client's |
| 17 | No unhandled-rejection handler | — | The process exits without the orderly drain |
| 18 | Ten migration files commit inside the runner's transaction | `db/migrations/00{1,2,8,9}*.sql` … `01{0,1,2,3,4,5}*.sql` | A failure between the schema change and its recording re-applies the migration |

### The tasks

| Task | What it does | Depends on |
|------|--------------|-----------|
| T-1 | Gate the server's start on a reachable database | — |
| T-2 | Bound every model call; report a timeout as a timeout | — |
| T-3 | Shut down cleanly on a termination signal | — |
| T-4 | Keep internal detail out of the caller's response | — |
| T-5 | Make the log machine-readable and configurable | — |
| T-6 | Give every request a traceable identifier | T-5 |
| T-7 | Separate the liveness and readiness probes | — |
| T-8 | Build the container image | — |
| T-9 | Bring the stack up from one command | T-8 |
| T-10 | Back up and restore the database | — |
| T-11 | Stop the server's own bookkeeping from consuming its resources | — |
| T-12 | Resolve the proxy, the unmatched path, and the unhandled rejection | T-3 |
| T-13 | Apply each migration exactly once | — |

**Gate:** an unreachable database stops the start; a stalled model is abandoned at the configured time; a termination signal drains and exits; no response carries internal detail; every request's access log names its identifier; one command brings up the stack with ordered dependencies; a hundred failing health probes leave the pool intact; the migrations run twice with no change.

---

## F4 — Frontend Correctness, Accessibility, and Performance (P2)

`specs/production-readiness/f4-frontend-correctness-a11y-performance/` · **13 tasks** · ships last

### The defects

| # | Defect | Where | Impact |
|---|--------|-------|--------|
| 1 | The cohort provider is defined and never mounted | `client/src/context/CohortContext.tsx:38` | **The assignments and announcements pages cannot function at all** — empty lists, disabled primary buttons, silent because the context's default is a no-op |
| 2 | The session is never refreshed after sign-in | `client/src/pages/SignInPage.tsx:89,118` | **A signed-in user never reaches the application** — the root keeps rendering the sign-in form |
| 3 | The raised failure carries no status | `client/src/lib/api.ts:48-63` | The two designed error messages are unreachable; the user sees raw server strings |
| 4 | The source attribution's kind is stored nowhere | `db/migrations/001_init.sql:123` | Every evidence chip reads "direct quote" |
| 5 | The forbidden state is never set | `client/src/App.tsx:94` | A dead branch |
| 6 | The superseded composer still exists | `client/src/components/chat/Composer.tsx` | Two implementations of one idea |
| 7 | `agent-browser` is a runtime dependency nothing imports | `package.json` | An unnecessary install |
| 8 | The paraphrase chip's amber accent measures 2.92:1 on its own background | `client/src/styles/global.css:120` | Below the 4.5:1 threshold for body text, in the light theme |
| 9 | The warning and synthesis chip colours measure 4.08:1 and 4.44:1 | `client/src/styles/global.css:134,132` | Also below the threshold, in the light theme |
| 10 | The low-emphasis text token measures 4.32:1 light and 3.98:1 dark | `client/src/styles/global.css:18,169` | Below the threshold on the secondary surface, in both themes |
| 11 | The upload drop zone is a plain container with pointer handlers | `client/src/components/upload/UploadModal.tsx:165` | A keyboard user cannot start an upload |
| 12 | The settings page collects two passwords with no way to submit them | `client/src/pages/SettingsPage.tsx:119` | A control that cannot be completed |
| 13 | The two-factor row describes an action the application cannot perform | `client/src/pages/SettingsPage.tsx:136` | A row that promises a protection that is not there |
| 14 | Every session-lookup failure is treated as a sign-out | `client/src/context/SessionContext.tsx:61` | A transient 500 returns the user to the sign-in form |
| 15 | The tab set has no arrow-key navigation | `client/src/components/ui/Tabs.tsx` | Not operable as the tab pattern requires |
| 16 | The document viewer is in the initial bundle | `client/src/components/viewer/ResourceViewer.tsx:4` | The heaviest dependency downloads before the first page renders |
| 17 | The announcement count is polled from two components | `Sidebar.tsx:70`, `Bell.tsx:46` | Two identical 30-second timers alongside a working event stream |
| 18 | The session lookup queries per cohort | `server/routes/auth.ts:117,158,215` | Queries grow with cohorts on every sign-in and session read |

### The tasks

| Task | What it does | Depends on |
|------|--------------|-----------|
| T-1 | Mount the cohort context | — |
| T-2 | Enter the application after signing in | — |
| T-3 | Carry the status on the raised failure | — |
| T-4 | Store and return the source attribution's kind | — |
| T-5 | Remove the dead code and the unreachable branch | — |
| T-6 | Correct the failing text tokens' contrast | — |
| T-7 | Make the upload control reachable from the keyboard | — |
| T-8 | Make the tab set operable from the keyboard | — |
| T-9 | Move the document viewer behind a lazy boundary | — |
| T-10 | Keep one announcement-count source | — |
| T-11 | Bound the session lookup's queries | — |
| T-12 | Distinguish a failed session lookup from a signed-out one | T-3 |
| T-13 | Add the client test suite | T-1…T-12 |

**Gate:** a teacher with a cohort sees content on both pages; signing in lands the user in the application with their own details; the two designed error messages appear; every token rendered as text meets the threshold in both themes; the upload control is reachable from the keyboard; the initial bundle excludes the viewer library; a failed session lookup keeps the user signed in.

---

## Sequencing

```mermaid
graph LR
  F1[F1 Authorization<br/>P0 · 9 tasks] --> F2[F2 Security Hardening<br/>P1 · 9 tasks]
  F2 --> F3[F3 Reliability & Deployment<br/>P1 · 13 tasks]
  F3 --> F4[F4 Frontend<br/>P2 · 13 tasks]
```

**Why this order.**

- F1 before F2: the rate limiter keys on the resolved caller's identifier. While the identity behind a request is untrustworthy, the key is not trustworthy either.
- F2 before F3: the container image, the environment file, and the configuration guard all document and enforce variables F2 introduces. Doing F3 first would document a configuration that F2 then changes.
- F3 before F4: F4 adds a client test suite and a migration. The migration runs on the server's boot path, which F3 gates on a reachable database — so F4's migration is exercised against a start-up path that is already trustworthy. F3's migration-transaction fix must land first, or F4's new migration inherits the double-commit defect.
- F1's T-1 first, within F1: the redesign lands as reviewable commits so every authorization fix is reviewed against a base a human can read.

**What can run in parallel.** Within each feature, the tasks' `Depends on` chains are short. In F3, eight of the thirteen tasks are mutually independent. In F4, eleven of the thirteen are independent of each other and depend only on T-13 landing last.

---

## Verification gates

Every feature is gated on the repository's own runner:

```
npm run typecheck && npm test
```

and each feature's tasks carry a behavioural gate beyond the runner — the observable fact that proves the defect is closed. The gates are written as behaviour, not as implementation, so a fix that satisfies the behaviour passes and a fix that merely satisfies a code review does not.

F1 additionally ships the continuous integration workflow (T-8) that runs the typecheck and the test suite on every push and pull request, so the gate is enforced from that point on.

---

## The verification that closes each feature

| Feature | Independent test |
|---------|------------------|
| F1 | Sign in as a student; send a profile update carrying the account role and another user's identifier; observe the role and the other account unchanged and an entitled field applied. Request each administrative endpoint; observe a refusal; sign in as an administrator; observe data. Attempt to read, post into, and ground an answer in another user's conversation and resource; observe refusals. Sign in as a teacher in one cohort; write a note about, target an assignment at, and read the at-risk alerts naming a student in a second cohort; observe refusals. |
| F2 | From a signed-in browser, call the profile endpoint with a foreign `Origin` and observe a refusal; open the notification stream and observe it connects; submit a loopback URL for ingestion and observe a refusal; submit a public URL and observe it ingests; inspect the response headers. Export a roster whose student name begins with an equals sign and open it in a spreadsheet; observe the cell read as text. |
| F3 | Bring the stack up from a clean checkout, confirm the application answers, take a backup, restore it, confirm the data survives, send a termination signal, confirm the process exits promptly and the port is released. Point the server at an unreachable database, call the health probe a hundred times, restore the database, and confirm the server still serves requests. Run the migrations twice and confirm each is recorded once. |
| F4 | Sign in as a teacher, open the assignments and announcements pages and confirm both show content; sign out, sign in with a password, confirm the application loads; submit a wrong password and read the message; measure each evidence chip's contrast against its own background in the light theme; move through the upload panel with the keyboard alone. |

---

## What remains after this programme

These are recorded rather than scheduled. Each was found in the audit and deliberately left out of scope.

| Item | Why it is out of scope |
|------|-----------------------|
| ~~The YouTube ingestion route stores the submitted URL without validating its host, and the client renders it as an embedded frame's source~~ | **Closed by F4-T14 and F4-T15.** The plan's original reasoning was partly wrong: the fetch was indeed built from a hardcoded base (so there was no SSRF), but the stored value *did* reach the embed path — `YouTubeEmbed` read the id out of `source_url` and interpolated it into the iframe's `src`, and the server interpolated it into the watch-page and timedtext fetch URLs. The id is now constrained to YouTube's own shape (`/^[A-Za-z0-9_-]{11}$/`) by one shared rule both sides use, the host is matched exactly, the route refuses the submission before a row is created, and the row stores the canonical watch URL. The **rows written before the change** are handled by `db/migrations/018_youtube_source_url.sql`: the rows whose id is recoverable are rewritten to the canonical watch URL, and the rows whose id is not recoverable have their link cleared and their status set to `failed` with a reason, keeping the row's name, text and transcript. Nothing remains |
| Multi-instance deployment | The notification bus and the session cache are in-process, so a second instance would not see the first's events or share its rate-limit counters |
| The rate limit's counters live in process memory | A shared store belongs with multi-instance deployment |
| The administrative user directory has no row limit | A data-volume concern rather than a security one |
| The retrieval query loads every chunk of every attached resource and scores them in JavaScript | A scale concern rather than a correctness one; the owner predicate F1 adds is what makes the result safe. A vector index and a bounded candidate set are their own piece of work |
| The embedding model is resolved over the network once per chunk during ingestion | The same scale concern; F3's model-resolution cache bounds the repeated probe, but the per-chunk embedding round trip remains |
| Several teacher-facing reads issue a query per student | A scale concern; the session lookup F4 bounds is the one that runs on every sign-in |
| The sign-up endpoint's conflict response confirms that an email is registered | A deliberate trade: the message helps a legitimate user and the rate limit F2 adds bounds the enumeration |
| Full WCAG conformance audit beyond the findings in F4 | F4 fixes what the evidence pass found; a broader audit is its own piece of work |
| TLS termination, log aggregation, alerting, certificate management | An operator's infrastructure, not the application's |
| Encryption at rest and key management for the database | A platform concern |

---

## The artifacts

| Artifact | Path |
|----------|------|
| The audit this plan is grounded in | `.artifacts/research/production-readiness-audit.md` |
| F1 spec / design / tasks | `.artifacts/specs/production-readiness/f1-authorization-fixes/` |
| F2 spec / design / tasks | `.artifacts/specs/production-readiness/f2-security-hardening/` |
| F3 spec / design / tasks | `.artifacts/specs/production-readiness/f3-reliability-observability-deployment/` |
| F4 spec / design / tasks | `.artifacts/specs/production-readiness/f4-frontend-correctness-a11y-performance/` |
| The project's own guidance | `PUKU.md` |
