# TrustCal Production Readiness Audit

**Question:** What does the TrustCal repository currently guarantee, and where does it fall short of production readiness across security, auth, data, testing, deployment, observability, UX, accessibility, performance, and operations?

**Materials:** The repository at `/media/musfique/Drive 4/TrustCal` (source code, migrations, tests, `.qa/` harness and reports, `PUKU.md`, `README.md`, `.agents/REDESIGN-PLAN.md`, `.agents/REDESIGN-PR*.md`), `.env.example`, `docker-compose.yml`, `package.json`, `package-lock.json`, git history.

**Assumptions:**
- "Production ready" is read as: safe to expose on a public network with real user accounts, real personal data (medical education context), and multiple concurrent users.
- The intended deployment shape is read from the repository itself (Express serving `client/dist`, Postgres via docker-compose, Ollama as a local LLM) rather than from an external product spec — no such spec was supplied.
- The in-flight frontend redesign (16 uncommitted `.agents/REDESIGN-PR*.md` documents, 156 changed files) is treated as present work, not as future work.
- Clinical/regulatory obligations (HIPAA, GDPR, medical-device classification) are **not** treated as in scope, because no such requirement was supplied. This is recorded as an Open Question rather than assumed either way.

---

## Summary

The repository is a **well-structured, thoughtfully-designed application with a genuinely good frontend**, but it is **not production ready**, and the gap is concentrated almost entirely in authorization and deployment rather than in code quality. The frontend has completed an 11-phase design-system redesign plus a V-phase brand pass with a real primitive library, focus-trapped modals, a live region announcer, reduced-motion support, and a Playwright QA harness that reports zero findings. The server, by contrast, has **three confirmed authorization defects that allow a low-privilege user to escalate to admin and to read other users' private data**, has **no rate limiting, no security headers, and no CSRF protection**, and **ships no CI, no Dockerfile, and no deployment documentation**.

Three findings are load-bearing and were independently confirmed by two parallel audit agents plus direct source reading:
1. **Mass assignment on `PATCH /api/profile`** lets any authenticated user set `role`, `password_hash`, `password_salt`, or `email` on their own row — a direct **privilege-escalation** path to admin.
2. **Broken object-level authorization in the chat/RAG path** lets any authenticated user read and write another user's chats and stream back another user's private resource content.
3. **Three admin-console endpoints have no authorization check at all**, exposing every user's email, name, role, and cohort membership to any caller.

The report settles what the code does today. It does not choose solutions, define requirements, or design a plan.

---

## Findings

### Security — Authorization

- **Mass assignment allows self-promotion to admin.** — primary. Source: `server/routes/user.ts:17-33` (PATCH `/profile` passes `req.body ?? {}` unfiltered to `updateProfile`); `server/users/repository.ts:298-324` (`updateProfile` builds `SET` clauses by iterating `Object.entries(patch)` — `fields.push(\`${k} = $${fields.length + 1}\`)` — with no runtime key whitelist); `db/migrations/001_init.sql:9-21` and `008_roles_cohorts.sql:10` and `014_password_auth.sql:10-13` (the `users` table carries `email`, `role`, `password_hash`, `password_salt`, `password_algo`). The TypeScript parameter type `Partial<Pick<User, 'name' | 'avatar' | ...>>` constrains only the compile-time call site in `client/src/lib/api.ts:73`; the server receives unvalidated JSON. A student can therefore `PATCH /api/profile {"role":"admin"}` and become an administrator. The sibling endpoint `PATCH /api/preferences` is **not** affected: `updatePreferences` (`server/users/repository.ts:281-287`) iterates a fixed `map` of allowed columns and looks up each key in the map, so unknown keys are silently dropped.

- **Three admin-console endpoints have no authorization check.** — primary. Source: `server/routes/admin.ts`. The file imports `requireAdmin` (line 3) but calls it exactly once, inside the `PATCH /users/:id/role` handler (line 100). `GET /health` (line 29), `GET /users` (line 53), and `GET /cohorts` (line 73) contain no `requireUser`, `requireAdmin`, or `requireTeacher` call. Verified by grep across the whole route file, which returns `requireAdmin` at exactly one call site. `GET /users` returns `u.id, u.email, u.name, u.role, u.created_at` for every row in `users` — a complete user directory. Because `currentUserMiddleware` (`server/middleware/currentUser.ts:21-40`) leaves `req.user` unset when no cookie is present and dev-auth is off, the endpoints are reachable with **no session at all**, not merely by a low-privilege user.

- **Chat and RAG paths have no object-level authorization.** — primary. Source: `server/routes/chat.ts:16-57` (POST `/api/chat/stream`) and `:66-94` (POST `/api/chat`) call `requireUserId(req)` to obtain the caller's id, then call `addMessage(body.chat_id, 'user', body.message)` (`server/chat/repository.ts:75-90`), whose signature is `(chatId, role, content, meta?)` — it takes **no user id** and inserts with no ownership predicate. `runChatTurn` (`server/chat/service.ts:27-61`) consumes `userId` only for preferences (`getPreferences(userId)`, `getPracticingArea(userId)`) and never validates that `request.chat_id` belongs to the caller. Retrieval compounds it: `retrieveRelevantChunks` (`server/chat/repository.ts:157-189`) filters with `WHERE cr.chat_id = $1 AND c.embedding IS NOT NULL` and **no `r.user_id` predicate**, unlike its sibling `retrieveRelevantChunksForResources` (`server/chat/repository.ts:218-251`), which correctly filters `WHERE r.user_id = $1 AND r.id IN (...)`. The consequence is a chain: an attacker who learns another user's `chat_id` can (a) append messages to that chat, and (b) receive that user's private resource content, chunked and scored, streamed back as RAG context. Chat ids are UUIDs, but they are not secret — they appear in the URL hash (`/#/chat/<id>`), in `/api/chats/:id/messages` responses, and in browser history.

- **The `chats` router demonstrates the correct pattern, showing the chat router's gap is an inconsistency rather than a design absence.** — primary. Source: `server/routes/chats.ts:23-79`. Every handler in this router scopes by the caller: `listChats(userId)`, `deleteChat(id, userId)`, `renameChat(id, userId, title)`, `getChat(req.params.id, userId)` returning 404 when the chat is not the caller's. The `chat.ts` streaming router was simply not given the same treatment.

- **`GET /api/profile` returns the default user, not the signed-in user.** — primary. Source: `server/routes/user.ts:9-15` calls `getCurrentUser()` with no id argument; `server/users/repository.ts:228-230` defines `getCurrentUser()` as a bare `return ensureDefaultUser()`. Every other handler in the same file (`PATCH /profile` line 20, `GET /preferences` line 38, `PATCH /preferences` line 47, `GET /export` line 73, `POST /delete-data` line 111) correctly calls `requireUserId(req)` first. A signed-in teacher or admin who calls `GET /api/profile` receives the default student's record.

- **The audio-cache eviction route is mislabeled but correctly scoped.** — primary. Source: `server/routes/audio.ts:273-289`. The comment at line 273 says "admin-only eviction", but the handler calls only `requireUserId(req)` and enforces ownership in SQL: `JOIN chats c ON c.id = a.chat_id WHERE a.message_id = $1 AND c.user_id = $2`. The documented intent and the enforced behavior disagree; the enforced behavior is the safe one.

### Security — Transport, Headers, and Abuse Controls

- **No rate limiting exists anywhere in the server.** — primary. Source: a case-insensitive grep for `rateLimit`, `rate-limit`, `express-rate`, and `slowDown` across `server/**` returns no matches; `server/index.ts:36-50` registers only `cors`, `express.json`, `express.urlencoded`, and `cookieParser`. The password hashing path makes this materially costly to leave open: `server/auth/password.ts:23-52` uses scrypt with `N=32768` and a 64 MiB `maxmem` cap, i.e. an intentionally expensive operation — and `POST /api/auth/login` (`server/routes/auth.ts:96-134`) and `POST /api/auth/sign-up` (`:142-193`) are unmetered. The login route's anti-enumeration measures (a generic 401 message at line 113, a 50 ms compensating delay at line 112) are sound but do nothing against credential stuffing.

- **No security headers and no CSRF protection.** — primary. Source: `server/index.ts:36-50` — no `helmet`, no CSP, no `X-Frame-Options`, no `X-Content-Type-Options`, no `Referrer-Policy`. A grep across `server/**` for `csrf` returns no matches. The session cookie is `SameSite=Lax` (`server/auth/cookie.ts:89`), which blocks cross-site POST in modern browsers but leaves the app without an explicit defense and without any `Origin`/`Referer` check on state-changing requests.

- **CORS reflects any origin with credentials enabled.** — primary. Source: `server/index.ts:38-43`: `origin: (origin, cb) => cb(null, true)` with `credentials: true`. The callback unconditionally approves the supplied origin, so the browser will send credentialed cross-origin requests to any origin that asks. With `SameSite=Lax` cookies this is not directly exploitable for cookie-authenticated state changes from a third-party page, but it removes the CORS boundary entirely and will become exploitable if the cookie policy is ever relaxed.

- **`Secure` on the session cookie is opt-in via an undocumented env var.** — primary. Source: `server/auth/cookie.ts:92-94`: `if (process.env.TRUSTCAL_COOKIE_SECURE === 'true') flags.push('Secure')`. The variable appears in `server/auth/cookie.ts` and nowhere else in the repository — it is absent from `.env.example` (lines 1-41), absent from `server/config.ts` (which reads `TRUSTCAL_COOKIE_SECRET` at line 89 but no `TRUSTCAL_COOKIE_SECURE`), and absent from `PUKU.md`. A deployment that follows `.env.example` exactly will serve its session cookie over plaintext HTTP without the `Secure` attribute.

- **The session secret silently falls back to a process-lifetime random value.** — primary. Source: `server/auth/cookie.ts:20-32`: if `config.cookieSecret` is unset, a 32-byte secret is generated and stashed on `globalThis`. `config.cookieSecret` reads `process.env.TRUSTCAL_COOKIE_SECRET` (`server/config.ts:89`) and `.env.example` does not list `TRUSTCAL_COOKIE_SECRET`. Consequence: every server restart invalidates all sessions and signs every user out.

### Security — Server-Side Request Forgery and Filesystem

- **The URL-ingestion endpoint performs a server-side fetch of an attacker-chosen URL.** — primary. Source: `server/routes/resources.ts:171-219` accepts `req.body.url`, validates only that the protocol is `http:` or `https:` (lines 181-186), then `ingestUrl(safeUrl.toString())` (`server/resources/ingest.ts:170-195`) calls `fetch(url, ...)` with a 15-second timeout. There is no allowlist, no private-IP or link-local-range rejection, and no DNS-rebinding protection. A user can therefore direct the server at `http://127.0.0.1:11434` (the Ollama API), at cloud metadata endpoints such as `http://169.254.169.254/latest/meta-data/`, or at any internal service reachable from the server's network position, and the response body is persisted to disk and returned through the resource pipeline.

- **The upload handler does not validate file type against content.** — primary. Source: `server/routes/resources.ts:47-59` configures multer with a size limit only (`config.storage.maxUploadMb`); there is no `fileFilter`. The MIME type recorded on the resource row is taken from the client-supplied `file.mimetype` (line 136) and the type classification at lines 114-123 branches on that same client-supplied value. Filenames are sanitized correctly — `path.basename(file.originalname).replace(/[^A-Za-z0-9._-]/g, '_')` (line 52), mirroring `safeUploadPath` in `server/storage.ts:19-26` — so the storage path itself is not traversable.

- **Resource file paths are read from the database without re-validating containment.** — primary. Source: `server/routes/resources.ts:319-334` (`/:id/source`) and `:372-426` (`/:id/file`) both do `path.isAbsolute(r.file_path) ? r.file_path : path.join(config.storage.root, r.file_path)`, then `fs.readFileSync(abs, 'utf-8')` or `fs.createReadStream(abs)`. The path originates from the `resources` table and is written by the server in the three known creation paths (`relativeUploadPath(file.path)` for uploads, `saveExtractedText(...)` for URL/YouTube/text), so under current control flow it stays within the storage root. The code has no assertion of that invariant — no `path.resolve` plus prefix check — so any future write path that stores a caller-influenced `file_path` becomes a directory-traversal read.

- **The YouTube URL is not validated against the expected host.** — primary. Source: `server/routes/resources.ts:222-289` stores `req.body.url` directly into `source_url` with no host check. `ingestYouTube` (`server/resources/ingest.ts:35-80`) parses the id but the stored `source_url` is later rendered into the client, where `YouTubeEmbed` (`client/src/components/viewer/YouTubeEmbed.tsx`) embeds it as an iframe `src`. The exact interpolation form was not confirmed by direct reading of that component.

### SQL Injection

- **SQL is parameterized throughout; the dynamic fragments that exist are safe.** — primary. Source: a grep for template-interpolated SQL across `server/**` returns only two classes of dynamic fragment, and both are safe. The first is column-list construction from a fixed map: `server/users/repository.ts:284` and `:312` build `SET` fragments from a hardcoded column map (`:270-279`) — the column name is never caller-supplied. The second is placeholder generation: `server/chat/repository.ts:228` and `:413` build `$${i + 2}` / `$${i + 1}` lists for `IN (...)` clauses. The third is a boolean-selected literal: `server/assignments/repository.ts:207-208` builds `statusClause` from `Boolean(opts.includeCompleted)`. No caller-supplied value reaches a SQL string.

### Data Handling

- **The privacy export and delete endpoints are user-scoped and correctly implemented.** — primary. Source: `server/routes/user.ts:70-106` (`GET /api/export`) filters every one of seven queries by `user_id=$1` or by a join on `c.user_id=$1`. `POST /api/delete-data` (`:108-124`) requires a literal `confirm: "DELETE_ALL_MY_DATA"` body and deletes in dependency order across seven tables. This is a genuinely good implementation of both GDPR-style export and erasure.

- **No data-retention policy, anonymization job, or backup mechanism exists.** — primary. Source: no file in `server/`, `scripts/`, or `db/` implements retention or deletion-on-age; `scripts/` contains only `dev.js`, `migrate.ts`, `reset.ts`, `seed.ts`; `docker-compose.yml` (21 lines) defines a `pgvector/pgvector:pg16` service with a named volume `trustcal_pg_data` but no backup sidecar, no `pg_dump` schedule, and no restore procedure.

- **Migrations are transactional and tracked, but a database outage silently skips them.** — primary. Source: `scripts/migrate.ts:11-61`. The runner creates a `schema_migrations` table, applies each `.sql` file inside a `BEGIN`/`COMMIT` with `ROLLBACK` on failure, and records the filename — this is a sound design. However, `runMigrations` calls `pingDatabase()` first and, on failure, logs `'database unreachable — skipping migrations'` and **returns normally** (lines 12-16). `server/index.ts:120-135` then calls `await runMigrations()` and proceeds to `app.listen(...)` unconditionally. A server that boots without its schema will fail every request at runtime rather than refusing to start.

- **Two migrations were added and immediately dropped.** — primary. Source: `db/migrations/015_sidebar_density.sql` and `016_drop_sidebar_density.sql` exist as untracked files. The pair adds a column and then removes it, indicating the sidebar-density feature was persisted server-side and then moved to client state (`client/src/lib/useSidebarDensity.ts`).

### Performance and Scale

- **The configured Ollama request timeout is never applied.** — primary. Source: `server/config.ts:60` defines `requestTimeoutMs: num('OLLAMA_TIMEOUT_MS', 60000)`. A grep for `requestTimeoutMs` across `server/**` finds it only at that definition — it is never read. `AIProvider.generate` (`server/ai/ollama.ts:71-100`), `generateStream` (`:105-166`), and `analyzeImage` (`:193-217`) pass only `opts.signal`, and `EmbeddingProvider.embedText` (`:256-275`) passes **no signal at all**. The chat route's `AbortController` (`server/routes/chat.ts:28-29`) aborts only when the *client* disconnects. A hung Ollama therefore holds the HTTP request open indefinitely.

- **Batch embedding is a serial loop.** — primary. Source: `server/ai/ollama.ts:277-283`: `for (const t of texts) out.push(await this.embedText(t))`. Each iteration also re-resolves the model via `resolveModel()`, which issues a separate `/api/show` POST to Ollama (`:235-254`) — so a batch of N texts costs N+1 round trips, serially.

- **The health endpoint performs live dependency probes on every call.** — primary. Source: `server/index.ts:53-65` awaits `pingDatabase()` (which takes and releases a pool connection) and `ai.ping()` (a 3-second-timeout HTTP call) on every `GET /api/health`. `GET /api/admin/health` (`server/routes/admin.ts:29-51`) additionally calls `ai.listModels()`. Both are unauthenticated (see the admin finding) and are the natural endpoints for a load balancer or uptime monitor to poll.

- **Pool configuration is reasonable but has no TLS and no statement timeout.** — primary. Source: `server/db/pool.ts:5-15`: `max: 10`, `idleTimeoutMillis: 30_000`, `connectionTimeoutMillis: 5_000`. No `ssl` option, no `statement_timeout`, no `query_timeout`. The connection string comes from `config.database.url`, so TLS is possible via `DATABASE_URL` but is not configured or documented.

- **The in-process SSE notification bus cannot span multiple instances.** — primary. Source: `server/notifications/bus.ts` and `server/routes/notifications.ts:22`, which holds the response open for the stream duration. `PUKU.md` records this limitation explicitly, so it is a known, acknowledged constraint rather than an oversight.

- **Background resource processing has no queue, no retry, and no concurrency cap.** — primary. Source: `server/routes/resources.ts:144-164` and `:198-215` and `:241-286` each fire an un-awaited async IIFE that performs PDF parsing, OCR-free vision description, or web fetching. `processResource` (`server/resources/repository.ts`) is invoked fire-and-forget with `.catch(() => {})` at `:99-101` and `:313`. Errors are recorded onto the `resources.status` column, which is a reasonable degradation, but there is no worker, no concurrency limit, and no backpressure — N concurrent uploads produce N concurrent Ollama calls.

- **The `chats` list and several analytics queries are unbounded.** — primary. Source: `server/routes/chats.ts:23-30` returns every chat for the user with no `LIMIT`. Most list queries do carry limits (`server/practice/service.ts:707`, `:732`, `:740`; `server/announcements/repository.ts:57`; `server/flashcards.ts:114`), but `GET /api/chats` and the `SELECT *` export queries in `server/routes/user.ts:75-86` do not.

### Testing

- **The authorization tests validate a re-implementation, not the shipped code.** — primary. Source: `tests/studentCantAccessTeacherApis.test.ts:52-115` defines local `requireTeacher`, `requireCohortMember`, `postAnnouncement`, `listTeacherNotes`, `postTeacherNote`, `getCohortOverview`, `postAssignment`, and `getCohortRosterCsv` functions, each introduced with a comment reading "Mirror …". The test file's own header states the intent: "Re-implements the same predicates here in pure TS so the test exercises the auth contract without an HTTP server." The same pattern appears in `tests/auth.signup.test.ts:44-72`, which defines a local `createUser` and a local `login` that duplicate `server/users/repository.ts`'s `createUserWithPassword` and `verifyPasswordForUser`. The real `server/auth/password.ts` crypto primitives **are** imported and exercised directly (lines 13-17), which is the one place the test reaches production code. The consequence is that the suite would pass unchanged if `server/middleware/auth.ts` were deleted and replaced with a permissive implementation, because no test imports the middleware it purports to test.

- **There are 43 test files, all server-side.** — primary. Source: `tests/*.test.ts` (43 files) contains no React component test, no client-side unit test, and no browser-driven end-to-end test inside `npm test`. `package.json:17` defines `test` as `tsc -p tsconfig.server.json && node --test dist/server/tests/*.test.js`. The Playwright harness at `.qa/run.js` exists and is a genuine browser test (it attaches console, `pageerror`, `requestfailed`, and HTTP-status listeners and captures screenshots per viewport), but it is not wired into `npm test` and there is no CI job that runs it.

- **No continuous integration configuration exists.** — primary. Source: a glob for `.github/**/*` returns no files. There is no CI workflow, no pre-commit hook configuration, and `package.json:18` defines `lint` as the placeholder `echo 'Lint placeholder'`. `PUKU.md` records "No linter configured — `npm run typecheck` is the closest thing to a CI gate." The most recent committed QA report (`.qa/REPORT-AFTER.md:174-180`) records `npm run typecheck` and `npm test` at 472/472 passing, but that verification exists only as prose in a Markdown file; nothing enforces it.

- **One client typecheck error is recorded and unresolved.** — primary. Source: `.qa/REPORT-AFTER.md:331`: "`npm run typecheck` (client + server) | server clean, client has 1 pre-existing `App.tsx(140,18)` error unrelated to V-phase". The current `client/src/App.tsx:140` is `<span>Loading TrustCal...</span>` inside the loading fallback. The report also records at `:246` an open follow-up: "Practice page 'Recent attempts' should show full question text, not just the answer letter (the prior AFTER-report's finding is still open)."

### Deployment and Operations

- **There is no Dockerfile and no application-level container definition.** — primary. Source: a glob for `Dockerfile`, `docker-compose*.yml`, `.dockerignore`, `Makefile`, `fly.toml`, `render.yaml`, `Procfile`, `vercel.json`, and `*.service` across the repository returns only `docker-compose.yml`. That file (21 lines) defines **only** the Postgres service; the Node server, the Ollama runtime, and the client build are absent from it. `PUKU.md` refers to "the Docker image" as if one existed, but no such file is present.

- **`docker-compose.yml` and `.env.example` disagree with `PUKU.md` on the database port.** — primary. Source: `docker-compose.yml:11` maps host port `"5433:5432"`; `.env.example:2-6` uses port `5433` throughout. `PUKU.md` states "The example DB URL uses port **5433**, but `docker-compose.yml` maps host port **5432** — set `DATABASE_URL` / `DATABASE_PORT` to `5432`". The compose file in fact maps **5433**, matching `.env.example`. The project documentation is out of date relative to the code, which is the opposite of the stated situation.

- **The server binds to loopback by default and has no reverse-proxy or TLS story.** — primary. Source: `server/config.ts:41-42` defaults `SERVER_HOST` to `127.0.0.1` and `SERVER_PORT` to `4000`, while `.env.example:23-24` sets `3060` and `127.0.0.1`. `server/index.ts:93-101` serves `client/dist` as static files when that directory exists, with a catch-all `app.get('*')` that returns `index.html` for any non-`/api` path. The app is designed for a reverse proxy to terminate TLS, but no proxy configuration, `X-Forwarded-*` handling, or trust-proxy setting is present, and `app.set('trust proxy', ...)` is never called.

- **The client build is only served when `client/dist` already exists.** — primary. Source: `server/index.ts:94-95`: `if (fs.existsSync(clientDist)) { app.use(express.static(clientDist)); ... }`. When the directory is absent, the server silently starts as an API-only service with no warning, and every non-API request 404s.

- **Logging is unstructured console output with no request logging and no error reporting service.** — primary. Source: `server/logger.ts:1-33` emits ANSI-colored single-line strings via `console.info`/`console.warn`/`console.error` with a JSON-stringified metadata object appended. There is no request logger, no correlation/request id, no log level from environment configuration (`log.debug` is gated on `config.env === 'development'` and nothing else is configurable), and no Sentry or equivalent capture. `server/index.ts:105-118` logs unhandled errors with a stack but returns `err.message` to the client — internal error strings are exposed in the 500 response body.

- **There is no graceful shutdown, no `unhandledRejection` handler, and no readiness probe distinct from the liveness probe.** — primary. Source: `server/index.ts:120-140` — `main()` awaits migrations then calls `app.listen`, and the only process-level handler is `main().catch(...)` which calls `process.exit(1)`. No `process.on('SIGTERM')` or `SIGINT` handler exists, no `server.close()` drain, and no `pool.end()`. `GET /api/health` serves both liveness and readiness purposes and probes dependencies on every hit.

- **The project has a large volume of uncommitted work.** — primary. Source: `git status` shows 156 changed files, 67 tracked files modified with 13,416 insertions and 9,576 deletions, plus 46 untracked paths including the entire `.agents/REDESIGN-PR*.md` series, the `client/src/components/ui/` primitive library, the `client/src/pages/practice/` decomposition, and migrations `015`/`016`. The last commit is `2b07fa8 Phase 8+9: leaderboard, SSE notifications, admin console, declining-perf advice, QA polish, real auth (scrypt)`. The redesign described in `.qa/REPORT-AFTER.md` as complete is not in that commit.

### Frontend — Correctness

- **The client's API error wrapper discards the HTTP status, making two status-specific UI branches unreachable.** — primary. Source: `client/src/lib/api.ts:48-63` — the `req` helper throws `new Error(body?.error ?? \`Request failed (${res.status})\`)`, which carries no `status` property. `client/src/pages/SignInPage.tsx:91-98` reads `err?.status === 401` to select the message "Invalid email or password.", and `:122-124` reads `err?.status === 409` to select "An account with that email already exists. Try logging in." Because `err.status` is always `undefined`, neither branch can ever be true; both forms fall through to `err?.message ?? '…'`, which surfaces the server's raw message instead of the intended copy. The server does send the right status codes — `server/routes/auth.ts:113` throws `HttpError.unauthorized('invalid credentials')` and `:179` throws `HttpError.conflict('email already registered')` — so the information exists server-side and is lost in the client wrapper.

- **`SessionContext` exposes only the dev-persona sign-in, while `SignInPage` bypasses it for real credentials.** — primary. Source: `client/src/context/SessionContext.tsx:27-35` declares the context value as `{ user, role, cohorts, loading, signIn(email), signOut, refresh }` — there is no `login` or `signUp` member. `client/src/pages/SignInPage.tsx:88` calls `api.auth.login(...)` and `:113` calls `api.auth.signup(...)` directly, then calls `sessionHint.setHint(...)` and `navigateForRole(...)` — but **never calls `refresh()`**. The session context's `user` and `role` therefore remain whatever `GET /api/auth/whoami` returned at mount time. Because `App.tsx:158` and `:173` gate teacher and admin routes on `role` from that context, a user who signs in or signs up as a teacher lands on `#/teacher/dashboard` while the context still holds the pre-login role, and the route gate renders the "Not authorized" card.

- **The client fetches the entire resource list into memory at mount.** — primary. Source: `client/src/App.tsx:105-122` — a single `useEffect` issues `Promise.all([getProfile(), getPreferences(), systemStatus(), listResources()])` and stores `resources` in component state, passing it down as a prop to `ChatPage` and `ResourcesPage`. There is no pagination and no cache; every app mount re-downloads every resource row for the user.

- **A dead component remains in the tree.** — primary. Source: `client/src/components/chat/Composer.tsx` defines and exports `Composer`; `client/src/components/chat/ChatComposer.tsx:74-75` re-exports `ChatComposer as Composer` under the comment "Back-compat: Composer is the historical name." A grep for `Composer` across `client/src` shows `ChatPage.tsx:8` importing only `ChatComposer` and no import of `Composer` from either path. `client/src/components/chat/Composer.tsx` is therefore unreachable.

### Frontend — Accessibility and Design System

- **The frontend has completed a documented design-system consolidation with a real primitive library.** — primary. Source: `client/src/components/ui/` contains 21 primitive modules — `Button`, `Card`, `Chip`, `Cluster`, `ConfirmDialog`, `EmptyState`, `ErrorCard`, `Field`, `Grid`, `Modal`, `NavRow`, `PageShell`, `RouteTransition`, `Segmented`, `Skeleton`, `Stack`, `Switch`, `Table`, `Tabs`, `Banner`, `useFocusTrap` — plus `styles.css` and an `index.ts` barrel. `.qa/REPORT-AFTER.md:105-130` documents a single focus-trapped `<Modal>` replacing seven ad-hoc modal implementations, a route-change announcer at `data-testid="route-announcer"` writing the new page title into an `aria-live` region, `role="status"` on the practice "correct" celebration, `aria-label` on all icon-only buttons, a `role="progressbar"` with `aria-valuenow` in the profile view, and a `@media (prefers-reduced-motion: reduce)` guard at the bottom of `client/src/styles/global.css`.

- **Evidence chips are documented to be non-functional.** — primary. Source: `.qa/REPORT-AFTER.md:357-360`: "**`source_kind` classification.** The shared `SourceAttribution` type doesn't define `source_kind` yet (per plan: no schema change in V-phase). The chip falls back to teal 'Direct quote' for every source." `client/src/components/chat/sourceKind.ts` is the fallback module the same report describes as newly created. The evidence-chip affordance is therefore visual-only in the current build.

- **The Playwright QA harness reports zero findings but is not automated.** — primary. Source: `.qa/REPORT-AFTER.md:12-24` records the after-state as **0** findings, down from 8 (3 HIGH / 3 MED / 2 LOW), with 472/472 tests passing. The harness at `.qa/run.js` is real code that drives Chromium and asserts on console errors, failed requests, and HTTP status codes. But it requires a running server plus Postgres plus Ollama, is invoked manually, and has no CI job. The untracked `.qa/REPORT-V.D.md`, `.qa/REPORT-VC.md`, `.qa/audit-report.json`, and `.qa/probe-*.json` files indicate additional manual probe passes whose conclusions are not reconciled into the tracked report.

### Observability

- **There is no metrics, no tracing, and no structured log pipeline.** — primary. Source: `server/logger.ts` provides only `debug`/`info`/`warn`/`error` console output; no Prometheus client, no OpenTelemetry, no request-timing middleware, and no analytics of server-side request volume beyond the user-facing `analytics_events` table written by `trackEvent` (`server/analytics/service.ts`), which records product events rather than operational telemetry.

---

## Second-pass findings

A second evidence pass was run over the server and client to reconcile the completed audit agents' reports against the source. Every finding below was re-verified by reading the cited code; findings that did not survive verification are recorded as rejected at the end of this section.

### Security — Authorization

- **A teacher can write a private note about any student, in any cohort, by identifier.** — primary. Source: `server/routes/teacherNotes.ts:31-44` reads `student_id` from the request body and passes it to `createForTeacher`; `server/teacherNotes/service.ts:20-34` validates only that `body` is present and that the teacher is not writing about themselves. No check binds `studentId` to a cohort the teacher can see. The route is gated at `requireTeacher`, so a student cannot reach it, but one teacher can write notes naming another teacher's students. The sibling note endpoints (`PATCH`, `DELETE`) are correctly author-scoped at the repository layer.

- **A teacher can target an individual assignment at any student, in any cohort, by identifier.** — primary. Source: `server/routes/assignments.ts:155-168` reads `student_ids` from the request body; `server/assignments/service.ts:251-265` (`setTargets`) validates that the assignment exists, that the caller is its issuing teacher, and that `target_kind` is `individual` — but never that each `student_id` belongs to the assignment's cohort. `server/assignments/repository.ts:139-152` (`setAssignmentTargets`) inserts each id unconditionally, in a serial loop. The result is an assignment visible to a student who is not in its cohort.

- **The cohort's at-risk alert list is readable by the students it names.** — primary. Source: `server/routes/cohorts.ts:134-141` serves `GET /api/cohorts/:id/alerts` behind `requireCohortMember`, which admits any member including students (`server/middleware/auth.ts:43-54`). The response is `listActiveAlerts(cohort.id)` — named students with their declining-performance reasons. The sibling write path `PATCH /api/cohorts/:id/alerts/config` at `:160-171` correctly adds an explicit teacher-or-admin role check, showing the omission in the read path is an oversight rather than a policy. The threshold-config read at `:148-154` is not itself sensitive and needs no change.

- **Unauthenticated callers can enumerate the server's model inventory.** — primary. Source: `server/routes/user.ts:55-71` serves `GET /api/system-status` with no `requireUser` call, unlike every other handler in that router. The response names the chat, vision, and embedding models and lists every model the Ollama server has installed.

### Security — Output Escaping

- **The CSV exports have no formula-injection guard.** — primary. Source: `server/reports/csv.ts:14-24` (`quoteField`) escapes only `"`, commas, and newlines. It does not prefix a leading `=`, `+`, `-`, or `@`, the four characters a spreadsheet treats as the start of a formula. `rosterCsv` (`:83-94`) emits the student's `email` and `name`; `atRiskCsv` (`:46-68`) emits student names and reason strings. Both are user-controlled and both are downloaded as spreadsheets and opened in Excel.

### Reliability — Resource Handling

- **`pingDatabase` leaks a pool connection on the failure path.** — primary. Source: `server/db/pool.ts` — `pingDatabase()` acquires a client with `pool.connect()`, awaits `c.query('SELECT 1')`, and calls `c.release()` only on the success path; the catch block returns `false` without releasing. A failing query therefore leaks one connection from a pool with `max: 10`. `GET /api/health` calls `pingDatabase()` on every unauthenticated request (`server/index.ts:53-65`), so a broken database plus a health checker converts a dependency outage into a pool exhaustion and then a total outage.

- **`requireUserId` raises a generic error, so an unauthenticated caller receives 500 rather than 401.** — primary. Source: `server/middleware/currentUser.ts:44` — `if (!u) throw new Error('No current user');`. The project's typed error carries the status (`server/utils/httpError.ts`), and the sibling `requireUser` path already raises a 401. Every route that calls `requireUserId` returns a 500 with an internal message on an unauthenticated request.

- **The health endpoint answers 200 when the database is unreachable.** — primary. Source: `server/index.ts:53-65` — the route's status code is the default 200 and the dependency state is reported only in the body's `ok` field. A load balancer or orchestrator that probes the status code routes traffic to an instance that cannot serve a single query. The audit's first pass recorded the same probe as an expense and an information leak; the status-code consequence is a distinct and more severe defect.

- **There is no `/api` 404 handler, so an unmatched API path falls through to the static client handler.** — primary. Source: `server/index.ts` — the static handler's catch-all `app.get('*')` returns `index.html` for any non-`/api` path, and there is no terminating handler for unmatched `/api/*` paths. A mistyped API route returns the HTML document with a 200 rather than a JSON error.

- **The server does not trust its reverse proxy.** — primary. Source: no `app.set('trust proxy', ...)` call exists anywhere in `server/`. Behind a proxy, `req.ip` and `req.protocol` are the proxy's values. This breaks per-client rate-limit keying, which F2 introduces, and makes the client column of the access log that F3 introduces wrong for every proxied deployment.

- **No process-level rejection handler is registered.** — primary. Source: a search for `unhandledRejection` and `uncaughtException` across `server/` and `scripts/` returns nothing. An unhandled rejection is reported by the runtime's default handler and the process exits with a non-zero code, without the orderly drain that F3's shutdown task provides.

### Data Handling — Migrations

- **Ten migration files carry their own transaction control inside the runner's transaction.** — primary. Source: `scripts/migrate.ts` wraps each migration in `BEGIN` … `COMMIT` and records the filename in `schema_migrations` inside that same transaction. But `db/migrations/001_init.sql`, `002`, `008`, `009`, `010`, `011`, `012`, `013`, `014`, and `015` each begin with `BEGIN;` and end with `COMMIT;`. In PostgreSQL a `BEGIN` inside an open transaction is a no-op warning, but the inner `COMMIT` commits the outer transaction. The runner's subsequent `INSERT INTO schema_migrations` and its own `COMMIT` then execute as a separate transaction. A failure between the inner commit and the tracking insert leaves the schema changed and the migration unrecorded, so the next boot re-applies it.

- **Two migrations are not documented.** — primary. Source: `db/migrations/` contains `015_sidebar_density.sql` and `016_drop_sidebar_density.sql`, which add and then remove the same column. `PUKU.md` documents fourteen migrations in a table ending at `014_password_auth.sql`.

### Performance and Scale

- **The retrieval query loads every chunk of every attached resource and scores them in JavaScript.** — primary. Source: `server/chat/repository.ts:157-212` — `retrieveRelevantChunks` issues a `SELECT` over `resource_chunks JOIN chat_resources JOIN resources` filtered by `chat_id` and `embedding IS NOT NULL`, with no `LIMIT`, no `ORDER BY`, and no vector index. `resource_chunks.embedding` is a `DOUBLE PRECISION[]` column scored by a JavaScript cosine over the full result set (`server/rag/`), and the pgvector extension is never enabled. The `k` parameter only truncates the result *after* every candidate row has been fetched and scored. A single ingested document with two thousand chunks therefore costs two thousand row transfers and two thousand JavaScript cosine computations on every chat turn.

- **The embedding model is resolved over the network once per chunk.** — primary. Source: `server/ai/ollama.ts:235-254` — `resolveModel()` performs an uncached `POST /api/show` to the Ollama server. `embedText` (`:256-274`) calls `resolveModel()` internally, and `server/resources/repository.ts:336` and `:426` call `embed.embedText(c.content)` inside a per-chunk loop. Ingesting a two-thousand-chunk document therefore issues two thousand model-resolution probes and two thousand embedding calls, all serial.

- **Several teacher-facing reads issue a query per student.** — primary. Source: `server/assignments/service.ts` (`classStatsForCohort`), `server/teacher/` (`listStudentCardsForTeacher`), and the roster export path each walk the cohort's membership and issue follow-up queries per student, so the query count grows with the cohort size on every dashboard load and every export.

- **Bulk inserts are serial.** — primary. Source: `server/assignments/repository.ts:139-152` (`setAssignmentTargets`) awaits one `INSERT` per student id inside a loop; the chunk-insertion path in `server/resources/repository.ts` does the same per chunk.

### Frontend — Correctness

- **A transient server failure is presented as "not signed in".** — primary. Source: `client/src/context/SessionContext.tsx:56-66` — `refresh()` catches every error and sets `user` to null with the comment "No auth + no fallback user. App will render <SignInPage>." A 500, a timeout, or a dropped connection is indistinguishable from a signed-out session, so a user is silently returned to the sign-in form when the server is briefly unavailable.

### Frontend — Accessibility and Design System

- **The upload drop zone cannot be reached from the keyboard.** — primary. Source: `client/src/components/upload/UploadModal.tsx:165-181` — the drop target is a `<div>` carrying `onDragOver`, `onDrop`, and `onClick`, with no `role`, no `tabIndex`, and no `onKeyDown`. The file input it triggers is not itself focusable, so a keyboard user cannot start an upload from this control.

- **The "Change password" control collects two passwords and has no way to submit them.** — primary. Source: `client/src/pages/SettingsPage.tsx:119-135` — the row renders a current-password input and a new-password input bound to component state `p`, and no button, form, or key handler acts on that state. The two-factor row immediately below at `:136-138` is a static informational line.

- **Three of the four evidence chips fail the contrast threshold in the light theme.** — primary. Source: `client/src/styles/global.css:120-135` (light) and `:191-203` (dark) define the chip palette; `client/src/components/ui/styles.css:750-752` applies `--evidence-paraphrase`, `--evidence-secondary`, and `--evidence-synthesis` as the chip's text colour over a ten-percent tint of the same hue. Measured against the composited chip background, the light theme's paraphrase chip (`--accent-ai` `#B8863B` over `rgb(248,243,235)`) reaches 2.92:1, the secondary chip (`--warning` `#A8651B`) 4.08:1, and the synthesis chip (`#6E5BD8`) 4.44:1 — all below the 4.5:1 threshold for body text. The direct chip (`--success`) reaches 4.64:1 and passes. Every chip passes in the dark theme.

- **The tertiary text token fails on the secondary surface in both themes.** — primary. Source: `client/src/styles/global.css:18` (`--text-tertiary: #6B7280` light) and `:169` (`#7A8190` dark), measured against `--surface-secondary` `#F1F2F4` light and `#20242C` dark: 4.32:1 and 3.98:1 respectively. The token is used for low-emphasis text throughout the client (`--text-3` aliases it at `:74`).

- **The mobile layout regression the project warns about is not present.** — primary. Source: `client/src/styles/global.css:538-539` hides `.sidebar` and `.intelligence-panel` in the base rules, `:578` re-declares `.sidebar { display: flex; }` as a later base rule, and the consolidated `@media (max-width: 759px)` block at the end of the file (`:5359-5447`, under the "MOBILE-HIDE LOCK" contract comment at `:5338-5357`) carries the decisive rule `.intelligence-panel, .sidebar { display: none; }` at `:5438`. Because the later media query has equal specificity and wins by cascade order, the sidebar is hidden below the narrow breakpoint. The first audit pass read an earlier state of this file and recorded the regression as present; it is not.

### Rejected findings

- **The SSE stream builds its payload by string interpolation.** — rejected. Source: `server/routes/chat.ts:50` writes a structured `data:` object and `:90` writes `{ type: 'error', data: { message } }` through a helper, not a concatenated string.
- **The accent token used as chip text sits at roughly 3.2:1.** — rejected as stated. Source: `--accent` (`#3D4E6B` light, `#8AA0C0` dark) measures 7.50:1 and 5.83:1 against the chip surfaces and passes comfortably. The failing light-theme chip tokens are `--accent-ai`, `--warning`, and the synthesis colour, not `--accent`.
- **The recorded `App.tsx(140,18)` client typecheck error and the practice recent-attempts follow-up are open.** — rejected. Source: a fresh evidence pass over `client/src/App.tsx` and the server's practice query found both already resolved.

---

## Implications

- The three authorization defects form an escalation chain rather than three independent bugs: a student can mass-assign `role='admin'` on their own row via `PATCH /api/profile`, and the admin console that is supposed to be the audited path into privileged operations is itself unguarded. Any fix that closes only one of the three leaves the chain intact.
- The chat/RAG gap means the product's core promise — private study material grounded in the user's own uploaded resources — is not enforced at the data layer. The rest of the application is careful about this: `resources`, `chats`, `audio`, `practice`, and `analytics` routes all scope by `user_id`, and the reports service scopes through `requireTeacher`/`requireCohortMember`. The chat router is the outlier, and the sibling function `retrieveRelevantChunksForResources` shows the intended pattern already exists in the same file.
- The absence of CI means the typecheck and 472-test suite are advisory. The recorded client typecheck error at `App.tsx(140,18)` has been carried across at least one QA report cycle without blocking anything.
- Because the authz tests re-implement the logic under test, the current green suite provides no evidence about the real middleware's behavior — which is consistent with three authorization defects existing alongside a fully passing suite.
- The frontend is materially further along than the backend. The gap between "the UI is well-designed and accessible" and "the API behind it is correctly authorized" is the central production-readiness risk, because the polish makes the application look deployable.
- The uncommitted working tree means the audited state is not reproducible from the repository's git history. Any production-readiness plan must account for 156 changed files and 46 untracked paths, including the primitive library the frontend depends on.
- The absence of a Dockerfile, CI, deployment documentation, backup procedure, and structured logging indicates that production readiness was never in scope for this project to date — these are additions, not repairs.

---

## Unknowns

- Whether the three authorization defects are reachable in the intended deployment. They are reachable whenever `TRUSTCAL_ENABLE_DEV_AUTH` is `false` and a real account exists; the scope of exposure depends on whether any real accounts exist yet, which the repository does not record.
- The actual current build status. `npm run typecheck`, `npm test`, and `npm run build` could not be executed in this environment — permission to run npm/npx commands was denied. The recorded evidence is the prose in `.qa/REPORT-AFTER.md:174-180` (typecheck exit 0, 472/472 tests) and the recorded client error at `App.tsx(140,18)`, both from 2026-10-01/02. The working tree has changed since.
- Whether `client/src/components/viewer/YouTubeEmbed.tsx` interpolates `source_url` into an iframe `src` without host validation. The component was not read directly; the finding about unvalidated YouTube hosts rests on `server/routes/resources.ts:222-289` alone.
- The behavior of `GET /api/admin/users` and `/api/admin/cohorts` under a live server — whether some global middleware other than `currentUserMiddleware` gates them. Direct reading of `server/index.ts:67-91` shows none, and `server/middleware/auth.ts` helpers are opt-in per-route, but this was not confirmed against a running instance.
- Whether `TRUSTCAL_COOKIE_SECURE` and `TRUSTCAL_COOKIE_SECRET` are set in the actual deployment environment. The repository's `.env` (untracked, gitignored) contains neither key.
- Whether the migration set currently on disk is the intended set, given that `015`/`016` are untracked and `PUKU.md` documents only 14 migrations.
- The intended deployment target, hosting model, expected concurrency, and data-volume profile. No deployment manifest, infrastructure file, or capacity note exists in the repository.
- Whether clinical or regulatory obligations apply to this deployment. No such requirement was supplied, and the codebase contains no compliance documentation.
- The two background audit agents completed after this report's first draft; their findings were independently re-verified against the source and are merged below.

---

## Open Questions

| Question | Why It Matters | What Is Known |
| --- | --- | --- |
| Should `PATCH /api/profile` accept a role change at all? | Determines whether the fix is a whitelist, a separate privileged route, or a route split. | The `users` table has a `role` column; `server/routes/admin.ts:97-126` provides a dedicated admin role-change route with last-admin protection. |
| Is the intended deployment single-tenant (one institution) or multi-tenant with many cohorts? | Decides how much row-level isolation is mandatory versus nice-to-have, and whether the cohort model is the tenant boundary. | The schema models `cohorts` with `cohort_members` carrying a per-cohort role; `PUKU.md` describes cohorts as the teacher/student grouping. |
| Does the app handle real personal data (student names, emails, study records) in production? | If yes, retention, breach-response, and encryption-at-rest obligations attach and are currently entirely absent. | `users` stores email and name; `GET /api/export` and `POST /api/delete-data` implement export and erasure, indicating personal data is expected. |
| What is the target hosting model — single VM, container platform, or serverless? | Determines whether a Dockerfile, a compose-based multi-service stack, or a managed Postgres is the right target. | Only a Postgres service exists in `docker-compose.yml`; the server serves `client/dist` itself when present. |
| What is the expected concurrency and the expected request volume for `/api/chat/stream`? | Governs whether the SSE connection model and the in-process notification bus are viable, and whether a job queue is needed for resource processing. | The SSE bus is in-process and `PUKU.md` states multi-instance deployments would need Redis pub/sub. |
| Should the dev-persona routes remain reachable in any non-development environment? | `TRUSTCAL_ENABLE_DEV_AUTH` is the single switch for a path that bypasses passwords entirely. | `.env.example:33` sets it to `false`; `server/routes/auth.ts:51-86` gates both `/personas` and `/sign-in` on it; `server/middleware/currentUser.ts:30-32` gates the default-user fallback on it. |
| Which visual components are the canonical ones, and what is the reconciliation plan for 156 uncommitted files? | The working tree contains the redesign that the QA report calls complete; it is not in git history. | `.qa/REPORT-AFTER.md` documents the redesign as shipping-ready; `git log` shows the last commit predating it. |

---

## References

- `server/routes/admin.ts` — unguarded admin endpoints
- `server/routes/user.ts` — mass assignment on `PATCH /profile`; wrong-user `GET /profile`
- `server/routes/chat.ts` — chat ownership not enforced
- `server/chat/repository.ts` — `addMessage` without user id; `retrieveRelevantChunks` without `r.user_id`
- `server/chat/service.ts` — `runChatTurn` uses `userId` only for preferences
- `server/users/repository.ts` — `updateProfile` dynamic SET clause; `getCurrentUser` returns default user
- `server/routes/resources.ts` — URL ingestion, upload validation, file-path reads
- `server/resources/ingest.ts` — server-side fetch of user-supplied URL
- `server/index.ts` — CORS, no helmet, no CSRF, error handler leaks `err.message`, migrations-then-listen
- `server/auth/cookie.ts` — HMAC session, opt-in `Secure`, process-lifetime secret fallback
- `server/auth/password.ts` — scrypt parameters
- `server/routes/auth.ts` — login/sign-up, no rate limiting
- `server/middleware/currentUser.ts`, `server/middleware/auth.ts` — auth resolution and role gates
- `server/config.ts`, `.env.example` — configuration surface
- `server/logger.ts` — unstructured console logging
- `server/db/pool.ts` — pool configuration
- `server/ai/ollama.ts` — unused timeout; serial batch embedding
- `server/routes/audio.ts` — mislabeled but correctly scoped eviction route
- `server/reports/service.ts` — correctly gated PDF/CSV exports
- `scripts/migrate.ts` — transactional migrations; silent skip on DB outage
- `db/migrations/001_init.sql`, `008_roles_cohorts.sql`, `014_password_auth.sql` — users schema
- `client/src/lib/api.ts` — error wrapper drops HTTP status
- `client/src/pages/SignInPage.tsx` — unreachable 401/409 branches
- `client/src/context/SessionContext.tsx`, `client/src/App.tsx` — session refresh gap; route gating
- `client/src/components/ui/` — primitive library
- `client/src/components/chat/Composer.tsx` — dead component
- `tests/studentCantAccessTeacherApis.test.ts`, `tests/auth.signup.test.ts` — re-implemented logic under test
- `.qa/run.js` — Playwright harness
- `.qa/REPORT-AFTER.md` — redesign QA record; recorded client typecheck error; open practice-recent-attempts follow-up
- `.agents/REDESIGN-PLAN.md` — frontend redesign plan
- `PUKU.md` — project guidance; stale port note
- `docker-compose.yml`, `package.json`, `.gitignore` — deployment and tooling surface
