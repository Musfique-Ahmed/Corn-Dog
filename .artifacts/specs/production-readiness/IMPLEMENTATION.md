# Implementation Progress — Production Readiness

Tracking file for the production-readiness programme. One section per feature, one
row per task. Updated as each task lands so a handoff can pick up mid-feature.

**Plan:** `.artifacts/specs/production-readiness/PLAN.md` (44 tasks, 31 slices, 157 ACs)
**Evidence:** `.artifacts/research/production-readiness-audit.md`

**Status legend:** `pending` · `in-progress` · `done` · `blocked`

---

## Overall

| Feature | Priority | Tasks | Status |
|---|---|---|---|
| F1 — Authorization and Data Isolation | P0 | 9 | done |
| F2 — Security Hardening and Abuse Controls | P1 | 9 | done |
| F3 — Reliability, Observability, Deployment | P1 | 13 | done |
| F4 — Frontend Correctness, A11y, Performance | P2 | 15 | done |

**Runner for every feature:** `npm run typecheck && npm test`

**Verification at the close of the programme:** `npm run typecheck` clean;
979 server tests pass; 142 client tests pass; the working tree is clean.

**One hole found at the close.** The CI workflow ran `npm test`, which
is the **server** suite only. The 129 client tests that cover every F4
frontend fix never ran in CI — so a revert of any of them would have
landed green. F4-T13's requirement was that the client suite "runs as
part of the repository's test command"; the suite existed and was
reachable by hand, but nothing enforced it.

The workflow now has a separate `Test (client)` step. The dependencies
(`vitest`, `jsdom`, `@testing-library/*`) are in `devDependencies`, so
`npm ci` installs them.

**The remaining items are recorded, not scheduled** — see "What remains
after this programme" in `PLAN.md`. Each was found in the audit and
deliberately left out of scope, with the reason stated there.

---

## F1 — Authorization and Data Isolation

Spec: `f1-authorization-fixes/spec.md` · Design: `f1-authorization-fixes/design.md` · Tasks: `f1-authorization-fixes/tasks.md`

| Task | Slice | Status | Commit | Notes |
|---|---|---|---|---|
| T-1 Commit the frontend redesign as a reviewable series | S-6 | done | 15 commits, `2b07fa8..e237b47` | 68 modified + 46 untracked → 15 coherent commits; local-only artifacts excluded |
| T-2 Restrict profile writes to an allowlist | S-1 | done | `7a908b9` | `PROFILE_FIELD_MAP` in `server/users/repository.ts` |
| T-3 Return the signed-in user's own profile | S-4 | done | `95d6443` | `requireUser(req)` in `server/routes/user.ts` |
| T-4 Gate the administrative endpoints | S-2 | done | `91c524d` | `router.use(requireAdmin)` in `server/routes/admin.ts` |
| T-5 Enforce conversation ownership across the chat routes | S-3 | done | — | `requireOwnedChat` in `server/middleware/chatOwnership.ts`; applied to 6 message/resource routes + both chat routes |
| T-6 Constrain retrieval to the caller's own resources | S-3 | done | — | `retrieveRelevantChunks` now takes `userId`; `WHERE … AND r.user_id = $2` |
| T-7 Add the HTTP-level authorization test seam | S-5 | done | `294eb1e`, `7a908b9` | App split into `server/app.ts`; harness at `tests/helpers/httpHarness.ts`; SQL evaluator at `tests/helpers/sqlEval.ts` |
| T-8 Run the checks automatically on every change | S-5 | done | — | `.github/workflows/ci.yml` — `verify` (typecheck + test) and `build` jobs |
| T-9 Bound a teacher's authority over a student to their own cohorts | S-7 | done | — | `requireStudentsWithinCohorts` in `server/middleware/auth.ts`; applied to teacher-notes, assignment targets, at-risk alerts, `/api/system-status` |

### Mutation checks (F1)

Each fix was reverted and the suite re-run, to confirm the tests detect the
defect rather than merely agreeing with the implementation.

| Reverted change | Tests that failed |
|---|---|
| T-2 — profile SET clause built from the patch keys | 4 of 8 (role, foreign id, credentials, email) |
| T-3 — profile subject not the caller's | 2 of 8 (own-profile, unauthorized) |
| T-4 — admin router gate removed | 4 of 5 (all three refusal tests + the no-session test) |
| T-5 — ownership guard removed from the chat-**resource** routes | 8 of 14 (all four resource refusals, both message refusals, the unknown-chat case, the foreign-chat case, the owner-append case) |
| T-5 — ownership guard removed from the streaming chat routes | 10 of 14 (the 8 above + both `/api/chat` and `/api/chat/stream` refusals) |
| T-6 — `AND r.user_id = $2` dropped from the retrieval query | 2 of 14 (both retrieval tests) |
| T-7 — `requireTeacher` made permissive | 6 of 36 (the direct pin + the five student refusals) |
| T-7 — `requireCohortMember` made permissive | 4 of 36 (both direct pins + the two cross-cohort refusals) |
| T-9 — all four cohort-scope checks removed at once | 5 of 12 (the cross-cohort note, the cross-cohort target, the mixed-target list, the student's alert list, the unsigned status) |

### Verified source facts (F1)

These were read from the source during implementation; re-check them before relying on them.

- `server/users/repository.ts:298` — `updateProfile` iterates `Object.entries(patch)` and
  pushes each key as a column. `role`, `email`, `id`, `password_hash`, `password_salt`,
  `password_algo` are all writable through it. `updatePreferences` (line 260) already uses
  the fixed-column-map pattern to copy.
- `server/routes/user.ts:12` — `GET /profile` calls `getCurrentUser()`, which is
  `ensureDefaultUser()` — the default account, not the caller.
- `server/routes/user.ts:56` — `GET /system-status` has no `requireUser`; every sibling
  handler in the router has one.
- `server/routes/admin.ts` — `requireAdmin` is called only at line 100 (the role-change
  handler). The health, users, and cohorts handlers are ungated.
- `server/routes/chats.ts:99-127` — the four chat-resource handlers call
  `listChatResources` / `setChatResources` / `addChatResource` / `removeChatResource`
  with only the chat id; no ownership check. The messages handlers do check via `getChat`.
- `server/chat/repository.ts:157` — `retrieveRelevantChunks(queryText, chatId, k, region)`
  has no `userId` parameter and no owner predicate. `retrieveRelevantChunksForResources`
  (line 218) does filter `r.user_id = $1`.
- `server/index.ts:36-118` — the Express app is assembled in the module body and
  `main()` (line 120) runs on import. The test seam needs the app extracted.
- `server/middleware/currentUser.ts:44` — `requireUserId` throws a plain `Error`
  (→ 500), while `requireUser` throws `HttpError.unauthorized` (→ 401).

### Cohort-scoped authority (F1-T9)

`requireStudentsWithinCohorts(req, studentIds)` in `server/middleware/auth.ts`
is the new gate. Facts about it worth carrying forward:

- A user's `role` is only ever `'student' | 'teacher' | 'admin'`
  (`shared/types.ts:553`). `'ta'` is a **cohort membership** role
  (`CohortMemberRole`), not a user role — a TA is a user whose `role` is
  `'teacher'` and whose `cohort_members.role` is `'ta'`.
- The scope comes from `listSharedStudentIds(teacherId)` in
  `server/cohorts/repository.ts:101`, whose SQL requires
  `cm1.role IN ('teacher','ta')`. A user whose role is `'teacher'` but who
  holds no teacher-role membership in any cohort therefore has an empty
  shared list and reaches no students.
- The check is all-or-nothing: one out-of-scope student refuses the whole
  write, so a reachable student cannot be smuggled through alongside an
  unreachable one.
- Applied at four places: `POST /api/teacher-notes`,
  `POST /api/assignments` (when `student_ids` is present),
  `POST /api/assignments/:id/targets`, and — as a role gate rather than a
  scope gate — `GET /api/cohorts/:id/alerts`, which now requires a teacher
  or admin while `GET /api/cohorts/:id/alerts/config` stays readable by any
  member.
- `GET /api/system-status` now calls `requireUser(req)`. Its `ai.ping()`
  call has its own 3-second timeout and returns `false` when Ollama is not
  reachable, so the test does not need a model.

### Test seam design notes (F1-T7)

The harness stubs two things and nothing else: the session resolution (via
`createApp({ resolveCaller })`) and the SQL (via `installQueryStub`, which
replaces the exports of the compiled `server/db/pool` module — the compiled
CommonJS reads `pool_1.query(...)` at call time, so every call site is
intercepted). A query that matches no rule throws, so an unexpected statement
fails the test rather than silently returning empty.

**The SQL stub must not decide what a query returns.** An earlier draft of the
retrieval tests read the statement text, detected whether it carried
`r.user_id = $2`, and filtered the fixture rows accordingly. That version
passed against a query with the predicate removed — the stub was enforcing the
predicate the test was meant to check. `tests/helpers/sqlEval.ts` replaces it
with a small evaluator that *runs* the shipped statement against fixture
tables: it parses the projection, the JOINs and the WHERE conjuncts out of the
statement text and applies them to in-memory rows. Removing the owner
predicate now genuinely admits the foreign chunk, and the tests fail.

The evaluator models only what the authorization tests need — a SELECT with a
flat projection, INNER JOINs with `ON` comparisons, and WHERE conjuncts of the
form `alias.column = $N`, `alias.column = other.column`, or
`alias.column IS NOT NULL`. Anything outside that grammar raises, so a
statement the evaluator cannot model fails loudly.

### Legacy authorization tests, replaced (F1-T7)

Three test files re-implemented the shipped predicates inside the test file:
`tests/studentCantAccessTeacherApis.test.ts` (copies of `requireTeacher`,
`requireCohortMember` and four route bodies), `tests/requireTeacher.test.ts`
(a copy of `requireRole`) and `tests/requireCohortMember.test.ts` (a copy of
`requireCohortMember`). A copy that agrees with the implementation it is
checking proves nothing — a shipped middleware that admitted every caller
would still have passed all three files.

All three now call the shipped code:

- `requireTeacher.test.ts` calls `requireRole`, `requireTeacher` and
  `requireAdmin` from `server/middleware/auth.ts` directly. These are
  synchronous and read only `req.user`, so no database is involved.
- `requireCohortMember.test.ts` calls the shipped async
  `requireCohortMember` and `requireStudentVisibleToTeacher`, with only the
  SQL they issue answered from the two-user fixture by
  `cohortFixtureQueries` in `tests/helpers/httpHarness.ts`.
- `studentCantAccessTeacherApis.test.ts` drives the assembled Express
  application over HTTP and asserts on the status codes the real routers
  produce.

Two notes for anyone extending these tests:

- The assignments POST needs `practice_question_id` and `resource_ids` in
  the request body. `validateInput` in `server/assignments/service.ts`
  rejects an AI-generated assignment with no resource scope, and with no
  `practice_question_id` the service tries to generate a question, which
  needs a model and the question pools.
- The roster CSV route lives at `/api/reports/cohorts/:id/roster.csv`, not
  under `/api/cohorts`.

### CI (F1-T8)

`.github/workflows/ci.yml` runs on every push to `main` and every pull
request against `main`. Two jobs:

- `verify` — `npm ci`, `npm run typecheck`, `npm test`.
- `build` — `npm ci`, `npm run build`, `npm run build:client`, then asserts
  `dist/server/server/index.js` and `client/dist/index.html` exist.

Facts worth knowing before extending it:

- The test suite needs no database and no Ollama. `pg.Pool` connects lazily,
  so constructing it does not open a connection, and every test that needs
  SQL answers it from the harness.
- Every value in `server/config.ts` has a default, so CI needs no `.env`.
  `.env` is gitignored; `.env.example` documents the variables.
- `package-lock.json` is lockfileVersion 3 and is in sync with
  `package.json` — `npm ci` will not fail on a dependency mismatch.
- There is no linter in the project (`npm run lint` is a placeholder), so
  `typecheck` is the static-analysis gate. Adding ESLint is F2/F3 work.


---

## F2 — Security Hardening and Abuse Controls

Spec: `f2-security-hardening/spec.md` · Design: `f2-security-hardening/design.md` · Tasks: `f2-security-hardening/tasks.md`

| Task | Slice | Status | Commit | Notes |
|---|---|---|---|---|
| T-1 Make password verification non-blocking | S-1 | done | `969f8ff` | `crypto.scrypt` promisified; `hashPassword`/`verifyPassword` are async |
| T-2 Add the per-tier rate limiters | S-1 | done | — | `server/middleware/rateLimit.ts`; four tiers; `express-rate-limit@7.5.1` |
| T-3 Cap the request body | S-1 | done | — | `config.bodyLimitMb` (default 2 MiB); 413 for an oversized body |
| T-4 Add the protective headers and the origin allowlist | S-2 | done | — | `server/middleware/securityHeaders.ts`, `server/middleware/origins.ts`; `helmet@8.3.0` |
| T-5 Reject cross-site state changes | S-3 | done | — | `server/middleware/originCheck.ts`; state-changing methods only |
| T-6 Keep the URL ingestion off the private network | S-4 | done | — | `server/resources/urlSafety.ts`; the address is checked and the connection is pinned to it |
| T-7 Derive the stored file's type from its content | S-6 | done | — | `server/resources/fileTypes.ts`; the stored type is the sniffed type, the declaration is metadata only |
| T-8 Require the cookie secret and the secure attribute in production | S-5 | done | — | `assertProductionConfig` in `server/config.ts`; the guard runs in `server/index.ts` before the migrations |
| T-9 Neutralise formula-leading values in the exported spreadsheets | S-7 | done | — | `server/reports/csv.ts`; a formula-leading value is written with a leading quote, so the spreadsheet reads it as text |

### Mutation checks (F2)

| Reverted change | Tests that failed |
|---|---|
| T-1 — `scryptAsync` delegating to `crypto.scryptSync` | 3 of 535 (all three event-loop tests) |
| T-2 — the authentication tier mount removed | 5 of 546 |
| T-2 — the generation tier mount removed | 2 of 546 |
| T-2 — the ingestion tier mount removed | 1 of 546 |
| T-2 — the general tier mount removed | 2 of 546 |
| T-2 — the key falling back to the address alone | 2 of 546 |
| T-3 — the body cap removed from the parsers | 4 of 555 |
| T-3 — the `entity.too.large` error branch removed | 4 of 555 |
| T-4 — the cross-origin grant accepting every origin | 4 of 573 |
| T-4 — the security-headers middleware removed | 11 of 573 |
| T-4 — the font and video hosts dropped from the policy | 2 of 573 |
| T-5 — the origin guard removed | 9 of 589 |
| T-5 — the guard applied to the safe methods as well | 2 of 589 |
| T-5 — the missing-header branch made permissive | 1 of 589 |
| T-6 — the link-local range (`169.254.0.0/16`) dropped from the refusal table | 3 of 612 (the link-local test, the metadata-address test, the metadata route test) |
| T-6 — the address check run only on the first redirect hop | 1 of 612 (the redirect-to-private test) |
| T-6 — the body cap raised above what the test produces | 1 of 612 (the body-cap test) |
| T-6 — the route's pre-fetch check removed | 4 of 612 (all four route refusal tests) |
| T-6 — the connection pinning removed | 7 of 612 (the pinning test, the three redirect tests, the two body-cap tests, the public-URL route test) |
| T-6 — only the first resolved address checked | 1 of 612 (the mixed public/private host test) |
| T-6 — the **default** body cap raised above what the ingestion path produces | 1 of 983 (the ingestion body-cap test — see "The production call site was never tested") |
| T-7 — the declared type stored instead of the sniffed one | 2 of 636 (the declared-type test, the image-type test) |
| T-7 — the `nosniff` header removed from the file route | 1 of 636 (the isolated-router test) |
| T-7 — the `Content-Disposition` attachment removed from the file route | 2 of 636 (the inline-document test, the served-name test) |
| T-7 — the markup-signature refusal removed | 2 of 636 (the markup sniff test, the markup route test) |
| T-7 — the signature/extension contradiction refusal removed | 1 of 636 (the contradicting-name test) |
| T-7 — the refused upload left on disk instead of removed | 1 of 636 (the disk-cleanup test) |
| T-8 — the production guard made permissive | 5 of 666 (the refusal, the naming, the explanation, the completeness, the empty-secret test) |
| T-8 — the `Secure` attribute never set on the session cookie | 1 of 666 (the production-cookie test) |
| T-8 — the `Secure` attribute dropped from the clearing cookie | 1 of 666 (the clearing-cookie test) |
| T-8 — the secure default no longer following the environment | 1 of 666 (the production-default test) |
| T-8 — the security variables removed from `.env.example` | 7 of 666 (all seven documentation tests) |
| T-8 — the guard not called by the server bootstrap | 2 of 666 (the subprocess refusal test, the before-the-database test) |
| T-8 — the log level ignored by the logger | 2 of 666 (the warn-level test, the error-level test) |
| T-9 — the neutralisation removed from the writer | 7 of 684 (the exported-cell tests, the roster tests, the at-risk test, the writer test) |
| T-9 — the data rows written without the writer | 6 of 684 (the exported-cell tests, the roster tests, the at-risk test) |
| T-9 — the `+` and `-` leaders dropped from the leader set | 4 of 684 (the leader test, the every-leader test, the at-risk test, the writer test) |
| T-9 — the neutralisation moved after the quoting | 0 of 684 — **not a defect**: the two orderings were proven equivalent over 30 inputs |

### Verified source facts (F2-T9)

Read from the source before changing it; these are what shaped the
implementation.

- `server/reports/csv.ts` — `quoteField` implemented RFC 4180 §2
  quoting and nothing else. A value that began with `=` was written
  verbatim, and a spreadsheet reads such a cell as a formula.
- `server/reports/service.ts` — `rosterCsvStream` joins
  `cohort_members` with `users` and puts **`u.name`** and **`u.email`**
  into the export. Those are the values the student chose when they
  signed up, so the roster export is the reachable path: a student
  signs up with a formula-leading name, and a teacher opens the file
  on the teacher's own machine.
- `shared/types.ts` — `AtRiskReason` is a closed union of five fixed
  codes, so the at-risk `reason` cannot carry user text through the
  type system. The type is a compile-time guarantee only; the value in
  the database is still whatever was stored, and the export does not
  depend on the type being narrow. The at-risk test therefore uses a
  fixture the type forbids.
- The neutralisation is a **leading single quote**, which is the
  spreadsheet's own convention for "the rest of this cell is text".
  Excel, LibreOffice and Google Sheets all honour it. The value is not
  lost — the cell displays the value without the quote.
- The leader set is `=`, `+`, `-`, `@`, a tab and a carriage return.
  `+` and `-` are formulas too: a cell reading `+1+1` is evaluated as
  the number 2. A leading tab or carriage return is included because a
  check that only looks at the first printable character is bypassed
  by a leading whitespace.
- The neutralisation happens **before** the quoting. The two orderings
  were proven equivalent over 30 inputs — the value's own first
  character is what decides, and the quoting only wraps the result
  either way — so the order is a style choice, not a correctness one.
  It is written the way it is because "the value is made text, and
  then the text is quoted" is easier to reason about.

### A test that could not detect its defect (F2-T9)

**The assertions used the implementation's own predicate.** The tests
asked `isFormulaLeading(cell)` to decide whether the exported cell was
safe. That predicate is the thing under test, so a mutation to it
cannot be detected: the mutated predicate agrees with itself.

The mutation that dropped `+` and `-` from the leader set — the
classic incomplete fix — was caught by **one** test, the one that
called the predicate directly. The export tests passed, because the
cell `+cmd` was written unprefixed and `isFormulaLeading('+cmd')`
returned `false` under the mutated predicate. The suite said the
export was safe, and the export was not.

The tests now spell out the leading characters themselves, in a
`cellIsFormula` helper that the implementation does not share. The
same mutation is now caught by four tests, including the export-level
ones.

This is the tenth time the mutation check has caught a test that
passed against the defect it claimed to cover, and the first time the
defect was in the *assertion* rather than in the code.

### Verified source facts (F2-T8)

Read from the source before changing it; these are what shaped the
implementation.

- `server/auth/cookie.ts` — `buildSetCookie` read
  `process.env.TRUSTCAL_COOKIE_SECURE === 'true'` directly, so the
  secure attribute was **off** unless the variable was set. A
  production deployment that forgot it issued a session cookie that
  could travel over plain HTTP. The attribute now comes from the
  configuration, which turns it on by default in production.
- `server/auth/cookie.ts` — `buildClearCookie` never carried the
  secure attribute. A browser will not let a `Secure` cookie be
  overwritten by a cookie without the attribute, so the clearing
  cookie now carries it too when the configuration asks for it.
- `server/config.ts` — `cookieSecret` was optional in every
  environment. `server/auth/cookie.ts` falls back to a secret
  generated at startup and kept in process memory, which is a
  reasonable development convenience and a production defect: every
  restart invalidates every session, and two instances behind a load
  balancer sign with different secrets, so a cookie issued by one is
  rejected by the other.
- `server/index.ts` — the bootstrap ran `runMigrations()` before
  anything else. The configuration guard now runs **before** the
  migrations, so a misconfigured deployment does not touch the
  production database before it is refused.
- `server/logger.ts` — the logger wrote `debug` only when
  `config.env === 'development'`, and wrote everything else
  unconditionally. There was no log level at all, so the AC could
  not be met by documenting one. `LOG_LEVEL` was added
  (`debug` < `info` < `warn` < `error`) and the logger now honours
  it; the development default is unchanged.
- `.env.example` — the file named the database, Ollama, storage,
  server, client and the dev-auth switch. It named **none** of the
  security variables the code reads: the cookie secret, the cookie
  secure switch, the permitted origins, the body cap, the rate
  limits, or the log level. A deployment configured from the file
  alone could not have set the security configuration.

### Test seams (F2-T8)

- **The environment.** `assertProductionConfig(env)` and
  `cookieSecureFromEnv(env)` take the environment as a parameter
  rather than reading `process.env`. That is what lets the suite
  assert what a *production* deployment gets without starting a
  production server.
- **The subprocess.** The tests that assert the *server* refuses to
  start run `dist/server/server/index.js` as a child process with a
  controlled environment, a port nothing listens on, and a database
  URL that cannot be reached. The guard is called by the bootstrap, so
  the only way to assert that the server refuses is to start the
  server. The tests require `npm run build` to have run, and say so
  if the compiled entry point is missing.
- **The console.** The logger tests capture `console.debug`,
  `console.info`, `console.warn` and `console.error` and restore them
  afterwards.

### A test that could not detect its defect (F2-T8)

Three of them, and all three were found by running the mutation
checks rather than by reading the code.

**The default followed the environment.** The first version of that
test asserted the loaded `config.cookieSecure` against the current
`config.env`. The suite runs in development, where the correct value
*is* `false` — so a default of `false` for every environment passed.
The production deployment that gets a plain-HTTP cookie was exactly
the case the test did not cover.

The resolver now takes the environment as a parameter, and the test
asserts the production default directly: a production environment
with no `TRUSTCAL_COOKIE_SECURE` must resolve to `true`.

**The guard was never called by the server.** Every test called
`assertProductionConfig` directly, so removing the call from
`server/index.ts` left all of them passing — while the server itself
started happily in production with no secret. The acceptance
criterion is about the *server*, not about the guard function.

The tests now run the compiled server as a child process and assert
that it exits without naming the variable in the output. With the
call removed, the server started and reached the database, and the
test failed.

**The log level was documented but did nothing.** `LOG_LEVEL` was
added to satisfy the documentation criterion, but the logger still
ignored any level — the mutation that made `enabled()` return `true`
for every level left the suite fully green. A documented setting that
does nothing is a trap for the operator who sets it.

The logger now honours the level, and three tests assert that the
levels below the configured one are not written.

This is the seventh, eighth and ninth time the mutation check has
caught a test that passed against the defect it claimed to cover.

### Verified source facts (F2-T7)

Read from the source before changing it; these are what shaped the
implementation.

- `server/routes/resources.ts` — the upload handler stored
  `file.mimetype`, which is the content type the **client** put in the
  multipart part's headers. It is a claim by the party the server is
  defending against, and it decided what the file was stored and served
  as. `req.file.originalname` was likewise trusted as the extension.
- `client/src/components/upload/UploadModal.tsx` — the client already
  restricted its file picker to `.pdf`, `.txt`, `.md`, `.docx` and
  `image/*`. That is a **client-side** restriction, which is a
  convenience, not a control: the request body is the client's to
  choose, and the server must judge the bytes it receives.
- `client/src/lib/api.ts` — `uploadFile` puts the `File` into a
  `FormData` and lets the browser set the part's content type. Nothing
  in the client asserts the type, so nothing in the client can be
  relied on to.
- `server/resources/repository.ts` — `createResource` accepts
  `mime_type` and a JSONB `metadata`, and the INSERT parameter order is
  `user_id, name, type, subject, source_url, file_path, mime_type,
  size, status, metadata, guideline_region`. The route-level tests read
  `params[6]` (the type) and `params[2]` (the kind) to assert on the
  values that actually reached the database.
- `server/resources/repository.ts` — `processResource` branches on the
  stored `type`: `pdf`/`textbook` go through `extractPdfText`,
  `notes`/`text` are read with `readFileSync`, `image` goes through the
  vision model. The sniffed kind is one of those kinds, so the pipeline
  understands everything the sniffer accepts.
- `multer` writes the upload to disk **before** the route handler runs
  (the `diskStorage` destination callback). A refused upload is
  therefore a file on disk that no row points at; it must be removed
  explicitly or a caller can fill the disk with files the server has
  already rejected.
- `server/app.ts` — `securityHeaders()` is mounted before the routers,
  and helmet's `noSniff: true` already sets `X-Content-Type-Options:
  nosniff` on **every** response. The file route sets the header itself
  as well, so the protection does not depend on the global middleware
  still being mounted. The test that asserts this mounts the resources
  router on a bare Express app, without helmet, so only the route can
  satisfy it.
- `server/routes/resources.ts` — the file route previously derived its
  content type from `guessMime(abs)`, the **extension on disk**, and
  served it with no `nosniff` and no `Content-Disposition`. The route
  now serves the **stored** type, with `nosniff` and
  `Content-Disposition: attachment`.

### Test seams (F2-T7)

- **The bare router.** The `/:id/file` tests that isolate the route's
  own headers mount `server/routes/resources.ts` on a plain Express
  app, with the caller injected and no global header middleware. The
  rest of the file tests use the full application.
- **The storage root.** The served-file tests write a real file into
  `config.storage.root/uploads` and store a path relative to the
  storage root, exactly as the upload route does. The route resolves
  the path itself, so the test exercises the real resolution.
- The harness's SQL stub answers the one ownership-scoped lookup the
  file route issues (`FROM resources WHERE id = $1 AND user_id = $2`),
  so the shipped ownership predicate still runs.

### A test that could not detect its defect (F2-T7)

Two of them, and the second was found only because the mutation check
was run at all.

**The `nosniff` assertion.** The first version asserted that the
served file carried `X-Content-Type-Options: nosniff`. With the
header removed from the route the test still passed — 18 of 18, all
green — because helmet's global middleware sets the same header on
every response. The assertion was measuring the *effective* header,
which no route-level change can affect, so it could never detect a
route-level defect.

The test now mounts the resources router on a bare Express app, with
no helmet in front of it, so the only thing that can satisfy the
assertion is the route itself. With that change the mutation is
detected.

**The disk-cleanup assertion.** There was no assertion that a refused
upload is removed from disk. With the removal deleted the suite still
passed — 23 of 23 — because the refusal is already covered by the
status-code and empty-INSERT assertions, and nothing looked at the
filesystem. A refused upload left on disk is a file no row points at
and nothing reclaims it, so a caller could fill the disk with rejected
uploads.

The test now snapshots `uploads/` before the refused upload and
compares it afterwards, and the deleted-removal mutation is detected.

This is the fifth and sixth time the mutation check has caught a test
that passed against the defect it claimed to cover.

### Verified source facts (F2-T6)

Read from the source before changing it; these are what shaped the
implementation.

- `server/resources/ingest.ts` — `ingestUrl` used a bare `fetch` with
  the **default redirect following** and read the whole body with
  `await res.text()`. A permitted first hop could therefore redirect
  into the private network without ever being checked, and one large
  response occupied the process.
- `server/routes/resources.ts` — `POST /api/resources/url` validated the
  protocol only (`http:`/`https:`), created the resource row, and then
  fetched asynchronously. A refused URL would have left a row behind.
- The check is now made **before** `createResource`, so a refused URL
  writes nothing and fetches nothing.
- The guard works on the **resolved address**, not on the hostname. The
  host is resolved, **every** returned address is checked (a host with
  one public and one private address is refused, because the resolver
  may pick either), and the connection is then **pinned** to an address
  that was checked.
- **The pinning is real, not a claim.** `requestPinned` opens the
  socket with a `lookup` override that returns the checked address
  directly, so the resolver is never consulted a second time. The
  `Host` header and the TLS `servername` still carry the original
  hostname, so the certificate is validated against the name the user
  asked for and virtual hosting still works. The previous draft of this
  module used the global `fetch`, which re-resolves the name and
  therefore left a window between the check and the connection.
- Node's `lookup` override is called with `options.all = true` and
  expects an **array** of `{address, family}`; the single-address form
  is also accepted. Both are answered.
- Redirects are followed manually, one hop at a time, with each hop
  checked the same way. `maxRedirects` defaults to 5.
- The body is read from the stream in chunks and the read stops as soon
  as the cap is passed — the rest of the response is abandoned, never
  held in memory. `maxBytes` defaults to 10 MiB.
- `readCapped` was rewritten from the WHATWG `Response` form to the
  Node stream form, because the pinned request uses `node:http` and
  `node:https` rather than the global `fetch`.

### Test seams (F2-T6)

Two seams are stubbed by the test suite, and **neither can make a
refused address acceptable**:

- **The resolver** — `dns.promises.lookup` is replaced so a name can
  be given a chosen address without touching the network. The guard's
  decision about that address is unchanged.
- **The address connector** — `setAddressConnector` remaps the socket
  destination so a public address can reach a local server. A public
  address that is genuinely reachable cannot be arranged portably, and
  the suite must not depend on the network. The refusal happens
  *before* the address reaches this seam, so a refused address never
  arrives here at all. In production the connector is the identity.

The harness's query stub is now turned into a **guard** on close rather
than being handed back, so a background task that outlives the response
fails loudly instead of reaching the real pool.

### A test that could not detect its defect (F2-T6)

The body-cap test originally asserted only that *an* error came back
and that it was a `BodyTooLargeError`. With the cap raised a hundred
thousand times the test still passed: the server writes 64 KiB every
5 ms, so the guard read **419 MB** before it complained, and the error
was still a `BodyTooLargeError`. The test took 32 seconds instead of
milliseconds, and nothing noticed.

The test now asserts on the **bytes the server wrote** and on the
**elapsed time** — the guard must abandon the body promptly, not read
419 MB and then refuse. With that change the raised-cap mutation is
detected.

This is the fourth time the mutation check has caught a test that
passed against the defect it claimed to cover.

#### The production call site was never tested (F2-T6)

The body-cap test above calls `fetchPublic` **directly**, and it spells
the limits out at the call site:

```ts
fetchPublic(publicUrl('public.example', server.port, '/big'), {
  maxRedirects: 5,
  maxBytes: 4096,
  timeoutMs: 5000,
});
```

The production call site is `ingestUrl` in `server/resources/ingest.ts`:

```ts
const res = await fetchPublic(url);
```

No limits are passed, so it takes the **defaults** — `maxBytes` is
10 MB, `maxRedirects` is 5, `timeoutMs` is 15 000. Nothing tested
that path. Every test that reached `fetchPublic` passed its own
limits and so never reached the defaults at all.

The consequence is a gap that only the mutation check can see. Raising
the *default* body cap from 10 MB to 1 GB changes nothing that any
existing test observes — and it is exactly the change that would let a
hostile page fill the process's memory, because the default is the one
the route actually uses. A mutation harness that ran only the SSRF
file reported the raised-cap mutation as **NOT DETECTED**, and the
reason was not a weak assertion but an untested call site.

`tests/security.urlIngest.test.ts` closes it. It calls `ingestUrl`
itself — the same function the route calls — and asserts that a body
above the default cap is refused and is not buffered whole first, that
a private or link-local address yields no ingestion at all, and that an
ordinary page still ingests with its title and text intact.

The harness now runs **both** files, because they cover different call
sites and a mutation can be detected by either:

- `security.ssrf.test.ts` exercises the guard's own rules — the
  address classification, the redirect handling, the connection
  pinning — with explicit limits.
- `security.urlIngest.test.ts` exercises the **production call site**
  and therefore the **defaults**.

This is the fifth time the mutation check has caught a test that
passed against the defect it claimed to cover. The pattern is the
same each time: the test was not wrong, it was pointed at the wrong
seam. The seam that matters is the one the application calls.

### Verified source facts (F2-T5)

- The guard is mounted once in `server/app.ts`, in front of every
  router, after the session middleware and the rate limiters.
- It applies to `POST`, `PUT`, `PATCH` and `DELETE` only. The
  notification stream is a `GET`, so the event-source connection is
  unaffected — this is why the check reads the `Origin` and `Referer`
  headers rather than requiring a token header, which the event-source
  API cannot carry.
- A request with an `Origin` passes when the origin is on the allowlist
  **or** when its host matches the `Host` header the request was
  addressed to. The host is compared, not the full origin: a proxy
  terminates TLS and forwards plain HTTP, so the scheme on the wire is
  not necessarily the one the browser used.
- With no `Origin` header, the `Referer` is consulted the same way.
- With neither header, the request is refused in production and
  permitted in development. A browser always sends at least one of the
  two on a state-changing request, so in production that branch means
  the request did not come from a browser — a script calling the API
  directly is a legitimate client, which is why development permits it.
- The tests assert on the **queries that reached the database**, not
  only on the status code: a refused request must not have written
  anything. The harness gained a `baseUrl` property so a test can send
  a genuinely same-origin `Origin`/`Referer` — the ephemeral port is
  part of the host the server sees.
- The sign-in and sign-up routes are covered by the same check because
  the guard is mounted in front of the router, not inside the handler.
  A refused sign-in sets no `Set-Cookie` header.

### Verified source facts (F2-T4)

Read from the client source; these are what shaped the policy.

- `client/index.html` — the font stylesheet comes from
  `https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans…&family=Fraunces…`,
  with a `preconnect` to `fonts.googleapis.com` and `fonts.gstatic.com`.
  So `style-src` needs the stylesheet host and `font-src` needs the file
  host.
- `client/src/components/viewer/YouTubeEmbed.tsx` — the video frame is
  `https://www.youtube.com/embed/…`, so `frame-src` needs that host.
- The client uses **260** inline `style={{...}}` attributes and no
  `dangerouslySetInnerHTML` anywhere. So `style-src` must carry
  `'unsafe-inline'` and `script-src` need not — the policy keeps
  `script-src 'self'` with no `'unsafe-inline'` and no `'unsafe-eval'`.
- `client/src/lib/api.ts` — every URL is built from the relative base
  `/api`; `client/src/components/common/Bell.tsx` opens
  `new EventSource('/api/notifications/stream')`. Everything is
  same-origin, so `connect-src 'self'` covers both the fetch calls and
  the event stream.
- The framing refusal is expressed twice: `frame-ancestors 'none'` in
  the policy, and `X-Frame-Options: DENY` for browsers that ignore the
  policy.
- `config.allowedOrigins` reads `TRUSTCAL_ALLOWED_ORIGINS`, a
  comma-separated list. An origin is compared **exactly** — a prefix
  match would let `https://app.example.com.evil.test` pass a check
  meant for `https://app.example.com`.
- A request with no `Origin` header is approved without a cross-origin
  grant. There is no origin to grant to; the request itself still
  succeeds (a same-origin request and a script both arrive without one).
- The `cors` package omits the grant headers when the origin callback
  answers `false`, so the browser refuses the response while the
  request still reaches the server.

### Verified source facts (F2-T3)

- `server/config.ts` — `bodyLimitMb` reads `REQUEST_BODY_LIMIT_MB` and
  defaults to 2, clamped to a floor of 1 MiB.
- `server/app.ts` — the cap is applied to **both** `express.json` and
  `express.urlencoded`. The upload path is multipart and is governed by
  multer's own `fileSize` limit (`config.storage.maxUploadMb`, 50 MB),
  so the JSON cap does not reach it.
- The body parser raises `entity.too.large`; without a branch for it the
  error falls through to the 500 handler and tells the caller the server
  broke. `server/app.ts` maps it to a 413 and `entity.parse.failed` to
  a 400.
- The harness in `tests/helpers/httpHarness.ts` now sends a **string**
  body verbatim and respects an explicit `Content-Type`. It previously
  JSON-encoded every body and forced `application/json`, which made it
  impossible to exercise the multipart or urlencoded paths at all.

### A flaky test found and fixed (F2-T3)

`tests/authCookie.test.ts` — "verifySession: tampered signature returns
null" flipped the **last** character of the base64url signature. A
32-byte SHA-256 digest encodes into 43 base64url characters, and the
final character carries only two significant bits; the other four are
padding the decoder discards. Flipping between two characters whose
padding bits differ therefore decodes to the *same* bytes, the
signature still verifies, and the test fails — roughly one run in
five, depending on the random signature.

The test now flips a character in the middle of the signature, and a
new test walks *every* position with several replacements, skipping
only the ones that decode to identical bytes. The suite ran five times
without a failure afterwards.

### Verified source facts (F2-T2)

- `server/middleware/rateLimit.ts` — the four tiers and their shipped
  allowances: `auth` 10/minute, `generation` 60/minute, `ingestion`
  30/minute, `general` 600/minute. Each reads
  `RATE_LIMIT_<TIER>_LIMIT` and `RATE_LIMIT_<TIER>_WINDOW_MS`.
- The tier limiters are mounted in `server/app.ts` **before every
  router**. Express runs middleware in registration order, so a limiter
  mounted after a router would never see the request that router handled.
- The tier mounts use `exactPaths(...)`, not `app.use('/api/chat', ...)`.
  A prefix mount matches every path *starting with* `/api/chat`, which
  includes `/api/chats` — a different router with a different cost.
- The key is `u:<user id>` when the caller is resolved and `a:<address>`
  otherwise. The two namespaces are prefixed so a user id can never
  collide with an address.
- `app.set('trust proxy', 1)` is set in `server/app.ts`. Without it
  `req.ip` is the proxy's address for every caller behind it, so the
  address-keyed fallback would put them all in one bucket.
- `express-rate-limit@7.5.1` sets the `Retry-After` header itself
  **before** calling the `handler` option (`setRetryAfterHeader` runs at
  `node_modules/express-rate-limit/dist/index.cjs:804`). The handler
  therefore only reads the header back to put the delay in the JSON
  body; it does not compute it.
- The health probe is skipped by every limiter, so an orchestrator
  polling it can never exhaust an allowance.
- Counters live in process memory and the limiter cache is keyed by
  tier name plus allowance values, so a test that changes the allowance
  gets a fresh limiter rather than the previous one's counters.

### Verified source facts (F2-T1)

Read from the source while implementing; re-check them before relying on them.

- `server/auth/password.ts` — the stored format is
  `scrypt$N=32768,r=8,p=1$<32 hex chars>`, and the **whole prefixed string**
  is the salt bytes handed to scrypt (not the hex tail). The cost
  parameters are N=32768, r=8, p=1, `KEY_LEN`=64, `SALT_LEN`=16,
  `SCRYPT_MAXMEM`=64 MiB.
- The salt bytes being the whole prefixed string is what makes the async
  rewrite backward-compatible: the synchronous implementation fed the same
  bytes, so a hash written before the change still verifies. The
  cross-implementation tests in `tests/auth.passwordAsync.test.ts` pin this
  in both directions.
- `server/users/repository.ts:159` — `createUserWithPassword` now awaits
  `hashPassword`; it was already `async`.
- `server/users/repository.ts:223` — `verifyPasswordForUser` now awaits
  `verifyPassword`; it was already `async`.
- `server/routes/auth.ts:109` — the login route awaits `verifyPasswordForUser`,
  so it needed no change; the route is the only caller.
- `tests/auth.signup.test.ts` — the local `createUser`/`login` mirrors were
  synchronous. They are now `async`, and their throw sites moved inside an
  `async` function so the validation errors become *rejections* — an
  `async` function turns a synchronous `throw` into a rejected promise,
  which is what `assert.rejects` needs. A helper that returns a promise but
  throws before returning does **not** satisfy `assert.rejects`.
- `tests/auth.password.test.ts` — the real-module cross-implementation
  checks now await `realVerify`/`realHash`; the local mirrors stay
  synchronous on purpose, since they reproduce the pre-change form.

### The event-loop test, and why the first version did not detect the defect

The first version of the loop tests scheduled a timer, awaited the
verification, and then asserted the timer had fired. That assertion is
true for **both** the synchronous and the asynchronous implementation: with
the synchronous form the timer is merely *queued* behind the blocking
derivation and fires as soon as it finishes, so by the time the test looked,
it had fired either way. The mutation check caught this — reverting to
`scryptSync` failed nothing.

The property that actually distinguishes the two is **ordering**: a timer
scheduled before the derivation must fire *while the derivation is still
running*. Measured on this machine, the asynchronous scrypt lets the timer
fire at ~2 ms while the promise settles at ~70 ms; the synchronous form
cannot let it fire until the ~70 ms of blocking work is done. The shipped
tests therefore compare `firedAt < settledAt`, and the mutation check now
fails 3 of 535.

---

## F3 — Reliability, Observability, Deployment

| Task | Status | Commit | Notes |
|---|---|---|---|
| F3-T1 — refuse to start without a reachable database | done | `ab857d0` | Startup gate + strict migrations |
| F3-T2 — bound every model call, report a timeout as a timeout | done | `fa00a78` | Deadline + typed AI errors + model cache |
| F3-T3 — shut down cleanly on a termination signal | done | `915e33d` | Graceful shutdown with a bounded drain |
| F3-T4 — keep internal detail out of the caller's response | done | `d6e0140` | Sanitized error reporting |
| F3-T5 — make the log machine-readable and configurable | done | `6cb6e1c` | Structured logger |
| F3-T6 — give every request a traceable identifier | done | `35b1d46` | Request identifier + access log |
| F3-T7 — separate the liveness and readiness probes | done | `6454a0a` | Liveness and readiness probes |
| F3-T8 — build the container image | done | `527a75f` | Multi-stage image + ignore file |
| F3-T9 — bring the stack up from one command | done | (this commit) | Compose stack: db + model + app |
| F3-T10 — back up and restore the database | done | (this commit) | JSON backup format + backup/restore commands |
| F3-T11 — stop the server's own bookkeeping from consuming its resources | done | (this commit) | Probe releases on every path; the identifier guard answers 401 |
| F3-T12 — resolve the proxy, the unmatched path, the unhandled rejection | done | (this commit) | Configurable proxy trust, a JSON not-found answer, an orderly drain on rejection |
| F3-T13 — apply each migration exactly once | done | (this commit) | Eight files' transaction control removed; a guard keeps it removed |

### F3-T1 — the server refuses to start without a reachable database

**The defect.** The server logged a warning and started anyway when its
database was unreachable. The process then answered requests it could not
serve: the load balancer sent it traffic, every request failed at
runtime, and the operator was reading request errors rather than the
start failure that caused them. The migration runner had the same shape —
it logged a warning and returned, so the manual command reported
"migrations complete" while having done nothing, which makes it useless
in an automated deployment sequence.

**The fix, in three pieces.**

1. `server/startup.ts` (new) holds `gateStartup(deps)`. The gate
   checks reachability **before** the migrations and **before** the
   server listens, and throws `DatabaseUnreachableError` — whose message
   names the database, because "the server did not start" without a
   cause sends an operator looking in the wrong place.
2. `scripts/migrate.ts` takes a `strict` option. Strict raises on an
   unreachable database; lenient logs and returns. The server's start
   path and the manual command are strict; the paths that only want to
   know whether there is anything to apply stay lenient.
3. `server/index.ts` calls `gateStartup` in place of the bare
   `runMigrations()`.

**Why the gate lives in its own module.** Importing `server/index.ts`
from a test would *run* the bootstrap — which calls `main()` and then
`process.exit(1)`, killing the test process. The gate is the thing that
is supposed to prevent exactly that, so it is exercised through its
injected dependencies instead.

#### Verified source facts

- `server/index.ts:4` imported `pingDatabase` but never called it; the
  import existed and the reachability check did not.
- `scripts/migrate.ts` (before this change) logged
  `database unreachable — skipping migrations` and returned, in both the
  server path and the manual command.
- `server/startup.ts` did not exist before this change.
- The manual command's success path printed `migrations complete` and
  exited 0 regardless of whether anything had been applied.

#### Test seams

- `gateStartup` takes `reachable`, `migrate`, and `describeDatabase` as
  injected functions, so the gate is exercised without a database.
- `runMigrations({ strict: true })` is exercised against the real pool
  with `DATABASE_URL` pointing at `127.0.0.1:1`, an address nothing
  listens on, so the strict branch is the one that runs.
- The server's own behaviour is exercised by spawning the compiled
  entry point (`dist/server/server/index.js`) as a child process and
  asserting on its exit status and output. The same applies to the
  manual command (`dist/server/scripts/migrate.js`).

#### Mutation checks

| Mutation | Detected by | Result |
|---|---|---|
| A — the gate never refuses (`if (false)` in `server/startup.ts`) | the two gate tests and both subprocess tests | 2 of 10 failed |
| B — strict mode does not raise (the strict branch removed from `scripts/migrate.ts`) | the strict-runner test, the lenient-runner test's counterpart, and the manual-command test | 3 of 10 failed |
| C — the bootstrap skips the gate (the `gateStartup({...})` call replaced by a bare `runMigrations()`) | both server subprocess tests | 2 of 10 failed |

The suite went from 684 to 694 tests.

#### A test that could not detect its defect

The three gate tests assert on the *injected* dependencies, so they
prove the gate's logic but not that the server calls it. Only the two
subprocess tests — which start the compiled entry point — can detect
the bootstrap skipping the gate, and mutation C confirms it: the gate
tests still passed, and the two subprocess tests failed. A test that
only exercised `gateStartup` directly would have reported the fix as
working while the server still started without a database.

### F3-T2 — every model call is bounded, and a timeout is a timeout

**The defect.** The model client had no deadline. `OLLAMA_TIMEOUT_MS`
was configured in `server/config.ts` and read by nothing, so a runtime
that accepted a request and never answered held the caller's request
open indefinitely — the page spun until the browser gave up, and the
failure arrived as an anonymous `AbortError` indistinguishable from a
connection refusal. The streaming path had the same gap and a worse
one: a runtime that sent headers and then stopped sending deltas was
not bounded at all, because there was no deadline anywhere.

**The fix, in three pieces.**

1. `server/ai/errors.ts` (new) holds `AiError` (with a `code` of
   `timeout`, `unreachable`, `http_error`, or `aborted`), the
   `AiTimeoutError` subclass, and `withDeadline(signal, ms)`.
2. `withDeadline` combines the caller's own cancellation with the
   deadline into one signal, and tracks which of the two fired — so
   the failure handler can tell a timeout from a disconnection.
3. `server/ai/ollama.ts` applies the deadline to `generate`,
   `generateStream`, `analyzeImage`, and `embedText`. The streaming
   deadline covers the *whole* stream, not just the initial fetch.

The embedding provider also caches its resolved model name. It
previously called `resolveModel()` once per chunk, so a 200-chunk
ingestion paid 200 upstream round trips before it embedded anything.

#### Verified source facts

- `server/config.ts:193` — `requestTimeoutMs: num('OLLAMA_TIMEOUT_MS', 60000)`.
  Before this change the only reference to that value anywhere in the
  repository was its own definition; `grep -rn "requestTimeoutMs"` over
  the TypeScript sources returned exactly one line.
- `server/ai/ollama.ts` before this change passed `opts.signal` —
  possibly `undefined` — straight to `fetch` on every call, so a call
  with no caller signal had no cancellation of any kind.
- `server/ai/ollama.ts` before this change threw a plain `Error` for
  every failure mode: a timeout, a refused connection, and a 500 from
  the runtime were indistinguishable.
- `server/ai/tts.ts` already had the shape this task needed — a typed
  error whose `code` distinguishes a timeout from an unreachable
  endpoint. The model client was the one that lacked it.

#### Test seams

- The provider takes its base URL and its timeout as constructor
  arguments, so a test can point it at a local server and give it a
  short deadline. `requestTimeoutMs` is exposed for the same reason —
  a test can assert the *configured* value without reaching into
  private state.
- The "stalled runtime" is a local HTTP server that accepts the
  request, drains the body, and never writes a response. It eventually
  destroys the socket after `RUNTIME_GIVE_UP_MS`, so a regression fails
  legibly rather than hanging the runner.
- `settleWithin(call, ceiling)` races the call against an independent
  timer and reports how it settled, so the test never depends on the
  implementation returning.

#### Mutation checks

| Mutation | Detected by | Result |
|---|---|---|
| A — `generate` passes `opts.signal` to `fetch` instead of the deadline's signal (the call becomes unbounded) | the two `generate` deadline tests | 2 of 16 failed |
| B — the timeout classification is removed (`if (false)` in `classifyFetchFailure`), so a timeout is reported as an unreachable runtime | every test that asserts a timeout | 5 of 16 failed |
| C — the model-resolution cache is not read (the write path still runs) | the cache test | 1 of 16 failed |
| D — the caller's cancellation is not propagated into the combined signal | the two cancellation tests | 2 of 16 failed |

The suite went from 694 to 710 tests.

#### A second mutation harness (F3-T2)

The four mutations above were run as ad-hoc commands, so the evidence
was not reproducible — it lived in a terminal scrollback rather than
in the repository. `scripts/f3t2-mutations-ollama.py` makes it
reproducible, and it breaks the timeout handling in six places rather
than four:

| Mutation | Result |
|---|---|
| A — the deadline never aborts the signal | 2 of 16 failed |
| B — the deadline's timer never fires | 2 of 16 failed |
| C — the caller's cancellation is ignored | 3 of 16 failed |
| D — the provider ignores the configured timeout | 1 of 16 failed |
| E — the streaming call is not bounded | 1 of 16 failed |
| F — the embedding call is not bounded | 1 of 16 failed |

Two things about the harness are worth recording, because both were
learned the hard way.

**A mutation that does not compile proves nothing.** The first version
of mutation B replaced the timer with a version that dropped the
`controller.abort()` call, leaving `timedOut` set but the signal
never aborted. That does not compile — `controller` became unused —
so the harness classified it INVALID rather than counting it as a
pass. The mutation was rewritten to keep the reference and drop only
the abort, so it compiles and the suite fails for the right reason.

**The restore must survive a kill.** The harness restores each file
after every mutation, inside a `finally`. That covers a normal exit
and an exception, but it does not cover a `SIGKILL` from a runner's
timeout or a `Ctrl-C` that takes the process group with it — in that
case the tree is left holding a mutated file, and the *next* run
mutates already-mutated source. This happened for real during
development: `server/resources/urlSafety.ts` was found holding
`if (total > maxBytes)` replaced by `if (false)`, with the body cap
disabled. So the harness now also writes the pristine source to a
file that outlives the process, and the next run restores from it
before doing anything else.

#### A test that could not detect its defect

The first version of the stalled-call tests simply awaited the call.
Under mutation A — the deadline removed — the call never settled, so
the assertion never ran and the test runner waited on an open socket
until its own five-minute limit. The test did eventually fail, but
five minutes later, and the process had to be killed rather than
finishing on its own. The tests now race the call against an
independent ceiling and the stalled runtime releases the socket after
four seconds, so a regression surfaces in seconds with a legible
message: the call was abandoned after 4000 ms, not 250 ms.

### F3-T3 — the process stops when it is asked

**The defect.** The server had no signal handling at all. `SIGTERM` —
the signal every orchestrator sends before it stops a container — killed
the process outright: the notification subscribers' responses were left
hanging, an in-flight completion kept running against a model runtime
that was about to be shut down, and the database pool was never
released, so Postgres saw the connections die mid-query.

**The fix, in four pieces.**

1. `server/shutdown.ts` (new) holds `shutdown(signal, deps)` and
   `installSignalHandlers(deps)`. Every step of the drain is injected,
   so the sequence can be exercised without a database, a model
   runtime, or a real socket.
2. The drain's order is deliberate: the in-flight completions are
   aborted and the long-lived streams are ended **before** the
   listening socket is closed. Those completions and streams are
   exactly the requests that would hold the server open, so waiting
   for them before ending them would make the drain wait for what it
   is meant to end.
3. The whole sequence races against the grace period. When the bound
   passes, the process exits with a failure status regardless — a
   shutdown that can hang is not a shutdown.
4. `server/notifications/bus.ts` gained `shutdown()`, which ends every
   subscriber's response and tells the client the stream ended.

`server/routes/chat.ts` registers each completion with the
`inFlight` registry and removes it in a `finally`, so an abandoned
completion does not leak into the registry.

#### Verified source facts

- Before this change, `grep -rn "SIGTERM\|SIGINT" server/` returned
  nothing. There was no signal handling anywhere in the server.
- `server/notifications/bus.ts` before this change had no way to end a
  subscriber: the keep-alive `setInterval` was cleared only by the
  `close` event on the response.
- `server/routes/chat.ts` before this change created an
  `AbortController` per request and aborted it on `req.on('close')` —
  but nothing outside the route could reach it, so a shutdown could not
  abandon an in-flight completion.

#### Test seams

- `shutdown(signal, deps)` takes the server, the stream-ender, the
  abort, and the pool-release as injected functions, and the exit
  itself is injected — so the whole sequence runs inside the test
  process with no side effects.
- The "held connection" test uses a real `http.Server` that keeps a
  response open, which is the shape of the notification stream.
- The "bounded" test uses a stand-in server whose `close` never calls
  back, which is the shape of a drain that cannot finish.

#### Mutation checks

| Mutation | Detected by | Result |
|---|---|---|
| A — the drain does not release the pool | the sequence test | 1 of 11 failed |
| B — the drain does not abandon the in-flight completions | the sequence test and the in-flight test | 2 of 11 failed |
| C — the grace period never fires, so the drain is unbounded | the bounded-drain test | the drain hung and 8 of 11 failed |
| D — the notification bus's `shutdown()` does not end the subscriber | the bus test | the test hung — the subscriber's keep-alive interval kept the process alive |

The suite went from 710 to 721 tests.

#### A test that could not detect its defect

The bus test's stand-in for the Express response was a plain object
whose `on` returned itself. The bus registers a `close` listener on
the response, so with that stand-in the listener never fired — the
bus's keep-alive `setInterval` was never cleared, and the test
process stayed alive after the test finished. The suite appeared to
hang rather than fail.

The fix had two parts. The stand-in is now a real `EventEmitter`, so
the `close` event is delivered. And the bus itself was changed: the
subscriber now holds its own `cleanup`, and `shutdown()` calls it — so
the keep-alive interval is cleared on the way out even when the
response never emits `close`. A subscriber that is torn down by the
shutdown rather than by its own socket closing was leaking a timer
per subscriber, which is a defect in the shipped code and not only in
the test.

#### Three defects that survived the first pass

The account above describes the intent. Three defects were still present
in the shipped code, and each was found by reading the code rather than
by running the suite — because the suite passed while the defects were
there.

**1. The bus's `cleanup` was unreachable from `shutdown()`.** The
`Subscriber` interface declared a `cleanup` member, but `subscribe()`
never put one on the object it stored, and `shutdown()` deleted the
registry entries by hand instead of calling it. The keep-alive
`setInterval` was therefore never cleared on the shutdown path — the
exact leak the section above claims to have fixed. The interface
declared the member and the code never used it, which is why the
typecheck did not catch it either.

The fix: `subscribe()` builds the cleanup, stores it on the subscriber,
and `shutdown()` calls it. The cleanup is idempotent, because it can be
reached both ways — the socket closes *and* the shutdown runs.

This defect was found by a probe that read the runtime's own list of
active handles: after `subscribe()` and `shutdown()`, the process still
held a `Timeout`. The probe hung, which is the defect's own symptom.

**2. The grace period was a constant, not a configuration value.** The
drain's bound was `DEFAULT_GRACE_PERIOD_MS`, a constant in the module.
A deployment whose orchestrator kills the container after five seconds
could not shorten the drain to match, so the process was killed rather
than exiting on its own — the bound existed, but the operator could not
move it.

The fix: `SHUTDOWN_GRACE_PERIOD_MS` is read by the configuration, and
`clampShutdownGracePeriodMs` bounds it to at least 1 ms (a bound of
zero would exit before the drain could start) and at most five minutes
(a longer bound is the orchestrator's kill timer, not a grace period).

**3. The client was never told its completion had ended.** The drain
aborted the in-flight completion's `AbortController`, which stopped the
upstream model call — but the browser was still holding a response that
would receive no further event. The client's reader waited for a `done`
that never came, so the answer looked as though it were still being
written. AC-3.3 asks for exactly this ("the completion ends *and* the
client is told the stream ended"), and only the first half was
implemented.

The fix: the registry holds a notifier per completion, `abortAll()`
calls it, and the chat route's notifier writes an `error` event telling
the client the server is shutting down and the answer was not
completed. The abort alone is invisible to the browser; the message is
what the browser can act on.

#### A test that could not detect its defect

The first version of the "the drain uses the configured grace period"
test read the configured value and asserted the drain took about that
long. The configured value was the *default* — 10,000 ms — and the
constant was also 10,000 ms, so the assertion was satisfied by the
drain ignoring the configuration entirely.

The test now sets the configured value to a bound that differs from the
default (400 ms) and asserts both that the drain honoured it *and*
that it finished well inside the default. A drain that ignored the
configuration would take ten seconds and fail.

#### Mutation checks

| Mutation | Detected by | Result |
|---|---|---|
| E — `shutdown()` no longer calls the subscriber's `cleanup` | the keep-alive test | 1 of 17 failed, and the process hung — the leak's own symptom |
| F — the registry does not tell the client the stream ended | the notifier test | 1 of 17 failed |
| G — the drain ignores the configured grace period | the configured-bound test | 1 of 17 failed |

Mutation G was *not* detected by the first version of the test; it was
detected only after the test was corrected, as described above.

The suite went from 710 to 721 tests, and to 728 with the three fixes
above.

### F3-T4 — a fault does not describe itself to the caller

**The defect.** The global error handler answered a 500 with
`err.message`. That message is whatever the fault happened to say, and a
fault's message frequently carries the server's internals: a SQL
statement and its parameters, an absolute path on the host, an upstream
service's error body. The browser received all of it.

The same message was also written into the `error` column of the
`resources` table and streamed to the client as a chat failure event —
so the internals reached the browser twice and stayed in the database
afterwards.

**The fix, in four pieces.**

1. `server/utils/describeForCaller.ts` (new) holds the rule.
   `describeForCaller(err)` maps a deliberate client error — an
   `HttpError` the application raised on purpose — to its own status and
   its own message, and every other fault to a fixed generic message and
   a 500. `logFault(err, context)` writes the internal detail to the
   log, where it belongs.
2. `server/app.ts` now answers an unexpected fault with the generic
   message and logs the detail. The `HttpError` branch, the
   `entity.too.large` branch, and the `entity.parse.failed` branch are
   unchanged — a deliberate client error still explains itself.
3. `server/routes/chat.ts` writes the sanitized message into the
   streamed `error` event, and logs the detail.
4. `sanitizeMessage` strips the internals from the places where a
   generic replacement would be unhelpful — the streamed event and the
   persisted record — where the caller still needs to know *what* went
   wrong, just not *how the server broke*.

**Where the raw message was reaching the caller.** Five places, all now
sanitized:

- `server/app.ts` — the 500 response body.
- `server/routes/chat.ts` — both the streaming and the non-streaming
  chat route's `error` event.
- `server/routes/resources.ts` — the three ingestion failure paths
  (the image vision path, the URL ingestion path, the YouTube ingestion
  path).
- `server/resources/repository.ts` — the two `setResourceStatus(...
  'failed', msg)` calls in `processResource` and `processImageContent`.
  These are the writes to the `resources.error` column, which is read
  back to the caller.
- `server/practice/service.ts` — the `reason` on each rejected row of
  the exam-bank bulk ingest, which is returned to the caller in the
  result.

**The other leak paths were checked and are not leaks.** `server/routes/
user.ts` inspects `err.message` to recognise its own validation error
and rethrows everything else; `server/users/repository.ts` inspects it
to recognise a duplicate-email fault and rethrows everything else;
`server/routes/auth.ts` does the same for its validation faults;
`server/routes/audio.ts` answers a fixed `audio_unavailable` code and
never the raw message. In each case the raw message either stays
internal or is replaced by the application's own text before it can
reach the caller.

#### Verified source facts

- Before this change, `server/app.ts`'s error handler answered
  `res.status(500).json({ ok: false, error: err.message })` — the
  fault's own message, verbatim.
- Before this change, `server/routes/chat.ts` wrote
  `message: err instanceof Error ? err.message : String(err)` into the
  streamed `error` event.
- Before this change, `server/resources/repository.ts` called
  `setResourceStatus(resourceId, userId, 'failed', msg)` with the raw
  message, writing it into `resources.error`.
- `server/resources/repository.ts:194` before this change threw
  `File not found on disk: ${absPath}` — a genuine absolute-path leak
  in the shipped code, and the reason the persisted record needed
  sanitizing at all.
- `server/routes/resources.ts` at three sites wrote the raw message into
  the `resources.error` column via the same statement.

#### Test seams

- The HTTP harness (`tests/helpers/httpHarness.ts`) supplies the caller
  and answers the SQL from in-memory rows. A query rule may throw from
  its `rowsByUser` hook, so a fault can be manufactured *inside* the
  real repository function — the fault travels the real route and
  lands in the real error handler. Nothing about the fault is
  simulated beyond the fact that the database threw.
- The console is captured at the `console.error` boundary rather than at
  the logger, so the assertion is on what the process actually emitted.
- The persisted record is read out of the harness's own query log: the
  `error` parameter of the `failed` status update.

#### Mutation checks

| Mutation | Detected by | Result |
|---|---|---|
| A — the error handler answers with `err.message` | the response tests | 4 of 25 failed |
| B — the chat route writes the raw message into the stream | the streamed-failure test | 1 of 25 failed |
| C — the persisted record takes the raw message | the two ingestion-record tests | 2 of 25 failed |
| D — `sanitizeMessage` stops stripping the upstream error body | the ingestion-record test | 1 of 25 failed |
| E — `describeForCaller` treats a deliberate error as a server fault | the two unit tests | 2 of 25 failed |
| F — `app.ts`'s `HttpError` branch delegates to `describeForCaller` | *nothing* | 0 of 25 failed — the mutation is behaviourally equivalent, so nothing should fail |
| G — `app.ts`'s `HttpError` branch answers with the generic message | the two route-level client-error tests | 2 of 25 failed |

The suite went from 721 to 746 tests.

#### A test that could not detect its defect

Two, both found by the mutation checks.

**The recorded-reason test was vacuous.** The ingestion issues more than
one status update — `processing` first, `failed` last — and the test
took the *first* `UPDATE resources` match. That is the `processing`
update, whose error parameter is null. The assertion
`!reason.includes('upstream_exploded')` was therefore true of the empty
string, and would have been true of a reason that was never recorded at
all. The test now selects the update whose status parameter is
`failed`, and asserts separately that the reason is non-empty — so a
reason that is never recorded fails.

**The route-level client-error tests do not reach `describeForCaller`.**
`app.ts` handles `HttpError` in its own branch before the generic
handler runs, so the route-level AC-4.3 tests cannot detect a defect
in `describeForCaller`'s `HttpError` branch — mutation E confirms it:
removing that branch fails only the two unit tests, not the route-level
ones. This is not an uncovered property — the unit tests (16 and 17)
cover it — but the two levels protect two different pieces of code, and
mutation F makes the difference visible: rewriting `app.ts`'s branch to
delegate to `describeForCaller` changes nothing observable, which is
correct, because `describeForCaller` handles `HttpError` properly.

**A defect the tests found in the implementation, not the test.** The
first version of the `INTERNAL_PATTERNS` list had no rule for an
upstream service's JSON error body, so a message carrying
`{"error":"upstream_exploded"}` passed through untouched. The
ingestion-record test caught it. The list now removes any JSON object
embedded in a message — the whole object, because the set of field
names an upstream may use is not enumerable.

### F3-T5 — the log is machine readable

**The defect.** The logger wrote a human format:

```
[INFO] 2026-01-01T00:00:00.000Z server listening {"port":3000}
```

A log aggregator has to parse that: the level is wrapped in brackets
and a colour escape, the timestamp is glued to the message with a
space, and the fields are a JSON fragment whose boundary is guessed
from the last `}`. Every one of those is a guess, and a guess that
fails silently loses the field that mattered.

**The fix.** `server/logger.ts` now writes one JSON object per line:

```json
{"ts":"2026-01-01T00:00:00.000Z","level":"info","event":"server listening","port":3000}
```

A reader splits the stream on newlines and parses each line with
`JSON.parse`. The caller's fields sit at the **top level**, so a query
for `request_id` finds it without knowing where in the record it lives.

**The four decisions behind it.**

1. **The call sites did not change.** All 44 call sites across 17
   files already had the shape `log.info('event name', { fields })`,
   which is the shape the design asks for. Only the output format
   changed — a change that would otherwise have been 44 edits with no
   gain.
2. **The logger's own keys win.** A field named `level`, `event` or
   `ts` is dropped. A call site that passed `level` would otherwise
   make the record lie about itself — a query for the errors would miss
   the error lines.
3. **The level is read on every call.** The F2-T8 behaviour of reading
   `config.logLevel` per call is kept, so an operator can change the
   level without a restart. This is what the mutation checks
   confirmed.
4. **A field that cannot be serialized does not break the line.** The
   logger is called *from the error handler*, so a field that throws
   while being serialized would replace the fault with the fault's own
   failure. `safeValue` handles the circular structure, the `BigInt`,
   the `Error` and the `undefined` case, and the record falls back to
   `'[unserializable]'` rather than throwing.

`buildRecord` is exported so a test can assert on the *shape* of the
record rather than on the text that came out of the console — and one
test asserts that the builder and the writer agree, so the two cannot
drift apart.

#### Verified source facts

- Before this change, `server/logger.ts`'s `fmt` produced
  `${c}[${level.toUpperCase()}]${reset} ${ts} ${msg}${metaStr}` — a
  colour escape, a bracketed level, a space-separated timestamp, and
  the fields as a bare `JSON.stringify` fragment with no delimiter
  before it.
- The logger's call sites already had the `log.info(event, fields)`
  shape the design asks for. `grep -rn "log\.\(debug\|info\|warn\|error\)("
  server/` returned 44 occurrences across 17 files; none of them
  needed changing.
- The level filter was already present from F2-T8 (`server/config.ts`'s
  `logLevelFromEnv`, and `server/logger.ts`'s `threshold()` read on
  every call). F3-T5 kept that behaviour and made the *output*
  parseable.
- `tests/security.config.test.ts` already tested the level filter. It
  asserts on the *count* of the lines at each level, not on their
  format, so it survived the change unchanged.

#### Test seams

- The console is captured at the `console.error`/`info`/`warn`/`debug`
  boundary rather than at the logger, so the assertion is on what the
  process actually emitted.
- `withLogLevel` sets `config.logLevel` for the duration of a test and
  restores it afterwards, so the level tests do not depend on the
  environment the suite happens to run in.
- `buildRecord` is exported and takes the time as an argument, so the
  record's shape can be asserted exactly rather than approximately.

#### Mutation checks

| Mutation | Detected by | Result |
|---|---|---|
| A — the logger writes the old human format | the format tests | 10 of 16 failed |
| B — the level filter is removed, so everything is written | the three level tests | 3 of 16 failed |
| C — the threshold is captured once at import instead of read per call | the three level tests | 3 of 16 failed |
| D — a caller's field can shadow the logger's own keys | the shadowing test | 1 of 16 failed |
| E — `safeValue` throws on a circular structure | the unserializable-field test | 1 of 16 failed |

The suite went from 746 to 762 tests.

#### A test that could not detect its defect

None found for this task. Every one of the five mutations was caught,
and the two tests that could have been vacuous were checked directly:

- The "the fields sit at the top level" test asserts the *absence* of
  a `fields` key as well as the presence of `request_id` at the top
  level — a mutation that nested the fields would fail both halves.
- The "an event below the configured level is not written" test
  asserts the count is *zero* for the suppressed levels and *one* for
  the written ones, so neither a filter that wrote everything nor one
  that wrote nothing passes.

Mutation E is worth singling out: with the `try`/`catch` removed from
`safeValue`, the circular field made the logger throw. The test
**failed** rather than hanging or taking the runner down, because the
logger's `write` has its own `try`/`catch` around the serialization.
The two layers of protection are independent, and the mutation
exercised the outer one.

---

### F3-T6 — a request can be traced

**The defect.** The server wrote no access log at all. When a user
reported that something had failed, there was nothing to match the
report against: the only record was the error the browser happened to
display, which carried no timestamp, no address, and no way to find the
request in the server's own output.

**The fix.** Two new pieces:

- `server/middleware/requestContext.ts` gives every request an
  identifier and writes one access-log line for it.
- The identifier travels back to the caller in the `x-request-id`
  response header, so a user can quote it in a report and an operator
  can find the request by it.

The access line carries the identifier, the method, the path, the
status, the duration, the resolved caller, and the address:

```json
{"ts":"2026-01-01T00:00:00.000Z","level":"info","event":"request",
 "request_id":"a1b2c3d4","method":"GET","path":"/api/chats",
 "status":200,"duration_ms":12.34,"user_id":"user-42","ip":"127.0.0.1",
 "completed":true}
```

**The six decisions behind it.**

1. **The identifier is read from the request when the client supplies
   one, and generated when it does not.** A client that reports a
   failure with its own identifier can be matched to the server's
   record; a client that supplies none still gets one, so no request is
   untraceable.
2. **The middleware is mounted first, before every router and before
   the rate limiters.** The refusals — a refused request, a
   rate-limited request, a cross-site request — are exactly the
   requests an operator most wants to find, and a middleware mounted
   after a router never sees that router's requests. The identifier is
   therefore on every response, including the ones no router reached.
3. **The line is written when the response finishes, not when the
   request arrives.** The status and the duration are only known then,
   and the caller is resolved by the middleware that runs after this
   one.
4. **Exactly one line per request.** `finish` fires when the response
   completes; `close` fires when the connection goes away. A request
   answered normally fires `finish` and then `close`, so a `written`
   guard is what keeps one request from producing two lines.
   `close` without `finish` is a request that was *abandoned* — the
   client disconnected, or the process is shutting the connection
   down. Those are exactly the requests an operator cannot see
   otherwise, because the response never completed and so the request
   never appeared anywhere else either.
5. **The query string is not logged.** The path is logged without it.
   The query string can carry a search term, a filter, or a token; the
   access log does not need it, and it is not the place to put
   user-supplied content.
6. **A supplied identifier is replaced, not repaired.** The accepted
   shape is a bounded length and a conservative character set. An
   identifier that does not fit is *replaced* rather than truncated,
   because a repaired identifier is one the client will not recognise —
   a caller quoting a truncated identifier would find nothing.

#### Verified source facts

- Before this change there was no access log. `server/app.ts` mounted
  `securityHeaders()`, then the body parsers, then the session
  resolution, then the rate limiters, then the routers — and nothing
  that wrote a line per request.
- The middleware is mounted at `server/app.ts:112`, immediately after
  `app.use(securityHeaders())` at `:106` and before
  `app.use(express.json(...))` at `:121`. The order matters: the body
  parser can refuse a request with a 413, and the rate limiters can
  refuse with a 429, and both refusals must carry an identifier.
- `server/notifications/bus.ts` holds the SSE notification stream open
  indefinitely. It is therefore a request that never fires `finish`,
  and it is written by the `close` branch — the abandoned-request
  branch — which is why that branch exists at all.
- **Node's HTTP parser rejects a request whose header value contains a
  carriage return or a line feed, with a 400, before any application
  code runs.** This was verified by writing raw requests to a Node
  `http.Server`: `a\rb` and `a\r\n b` both answered `400 Bad Request`
  and the application saw nothing, while `a\tb`, `a b`, `a:b`, `a"b`,
  `a\b` and `a{b}c` were all delivered intact. So the newline in the
  character set is defence in depth against a future transport, and the
  *reachable* threat is JSON punctuation — a brace, a quote or a
  backslash in the identifier — which is what the character set
  actually excludes.
- `MAX_REQUEST_ID_LENGTH` is 128. A W3C `traceparent` is 55 characters
  and a UUID is 36, so the bound does not reject any identifier the
  common tracing tools produce.

#### Test seams

- The harness (`tests/helpers/httpHarness.ts`) assembles the *real*
  Express application on an ephemeral port, so the access line is
  written by the shipped middleware in the shipped order. The
  assertions are on what the process actually emitted — the console is
  captured at the `console.info` boundary, not at the logger.
- `harness.rawRequest` writes the request bytes onto a raw socket, so
  a header value that the ordinary HTTP client refuses to *send* can
  still reach the server. Without it, a test of the hostile-identifier
  rule would prove nothing: the client would have refused the request
  before it left the process.
- `QueryAnswer.rowsByUser` may return a promise, so a rule can stand
  in for a slow database. The duration test delays the answer by 60 ms
  and asserts the recorded duration is at least 50 ms — a duration that
  is always zero is the shape a *missing* measurement takes, and a
  constant-zero implementation passes a `>= 0` assertion.
- The log is captured per test and the harness is closed in a
  `finally`, so a failing assertion cannot leave a console patched.

#### Mutation checks

Run by `scripts/f3t6-mutations.sh`, which reverts one behaviour at a
time, runs the suite, and restores the file.

| Mutation | Detected by | Result |
|---|---|---|
| A — a supplied identifier is ignored | the supplied-identifier tests | 3 of 39 failed |
| B — the character set admits JSON punctuation | the hostile-identifier test | 1 of 39 failed |
| C — the length bound is removed | the too-long and exactly-at-the-limit tests | 2 of 39 failed |
| D — the identifier is not returned in the response header | every identifier test | 9 of 39 failed |
| E — the access log carries a different identifier | the join test | 4 of 39 failed |
| F — the access log records the query string | the query-string test | 1 of 39 failed |
| G — the access log does not record the caller | the caller tests | 1 of 39 failed |
| H — the access log does not record the status | the status test | 1 of 39 failed |
| I — the one-line guard is removed | the one-line test | 11 of 39 failed |
| J — the access log does not record the duration | the duration test | 1 of 39 failed |
| K — the identifier is not attached to the request | the attach test | 1 of 39 failed |
| L — the length bound is off by one | the exactly-at-the-limit test | 2 of 39 failed |
| M — every request carries the same identifier | the distinctness test | 1 of 39 failed |

The suite went from 762 to 785 tests.

#### A test that could not detect its defect

Three of the first ten mutations were **not** detected on the first
run, and each was a real gap rather than a badly written test:

- **C — the length bound is removed.** The bound was enforced *twice*:
  once by `value.length <= MAX_REQUEST_ID_LENGTH` and again by the
  `{1,128}` quantifier inside `SAFE_REQUEST_ID`. Removing the explicit
  check changed nothing, because the pattern still rejected the value.
  The two bounds were redundant, and a test cannot distinguish a rule
  enforced twice from a rule enforced once. The fix was in the
  *implementation*: the pattern's quantifier became `+`, so
  `MAX_REQUEST_ID_LENGTH` is the one place the length is decided. There
  is now a single rule to read and a single rule to test.
- **H — the access log does not record the status.** The mutation wrote
  `status: 200` unconditionally, and the existing test asserted
  `status === 200` — on a request that *answered* 200. The assertion
  and the mutation agreed. The new test uses a request that answers
  **401** and asserts the log says 401, so a hardcoded 200 fails.
- **J — the access log does not record the duration.** The mutation
  wrote `duration_ms: 0`, and the existing test asserted
  `duration_ms >= 0` — which zero satisfies. A `>= 0` assertion on a
  duration cannot detect a duration that was never measured. The new
  test delays the database answer and asserts the recorded duration
  reflects the delay.

The general lesson, recorded here because it will recur: **an
assertion that happens to agree with the mutation is not an
assertion.** Each of the three was a test that stated a property and
checked it against a value the mutation also produced.

One further test was rewritten rather than added. The original
"an identifier that would forge a log line is replaced" test sent a
header value containing a newline through the ordinary HTTP client.
The client *refused to send it* — `Headers.append` raised
`TypeError: Headers.append: ... is an invalid header value` — so the
test failed for a reason that had nothing to do with the server. When
the request was rewritten to go out over a raw socket, Node's HTTP
parser answered **400** and the application still never saw the header.
The test was asserting a property of the transport, not of the code.
It was replaced with one that sends the values Node *does* deliver —
JSON punctuation — which is the threat that is actually reachable.

#### A defect found after F3-T6 was committed

F3-T7's probes exposed a defect in the access log that F3-T6's own
tests could not see: **the logged path was relative to the mounted
router, not the full path.** A request to `/api/health/live` was
logged as `/live` — a path the operator cannot act on, because no such
route exists.

The cause was the *timing* of the path read. Express rewrites
`req.url` as it dispatches into a mounted router, and the rewrite is
still in place when the `finish` event fires. This was verified
directly, by writing a request to a mounted router and reading the
request at both moments:

```
AT MIDDLEWARE  url= "/api/health/live" baseUrl= ""           path= "/api/health/live"
AT FINISH      url= "/live"             baseUrl= "/api/health" path= "/live"
```

The path is now captured when the middleware runs, while the request
is still the one the client sent. `req.originalUrl` would have been
correct at both moments, but capturing eagerly is what the code
already did for the other fields, and it keeps the reading in one
place.

The F3-T6 mutation script gained a mutation for it (N), and the
logging suite gained a test that requests a route mounted under a
prefix and asserts the *full* path is recorded.

---

### F3-T7 — the probes tell the truth

**The defect.** There was one health endpoint, and it answered the
wrong question. It reported the database, the model runtime, and a
handful of configuration values in a single response whose `ok` field
followed the database alone. An orchestrator reading it had two
problems:

1. **It could not tell "alive" from "ready".** There was no way to ask
   "can this process serve traffic *now*?" without inferring it from a
   response that also carried a database answer, a model answer, and a
   configuration dump.
2. **It leaked the host's directory layout.** The response carried
   `storage`, an absolute path on the host. A health endpoint is
   unauthenticated and widely polled, so it is exactly the wrong place
   to publish the deployment's filesystem.

**The fix.** `server/routes/health.ts`, mounted at `/api/health`:

| Endpoint | Answers | Consults | Status |
|---|---|---|---|
| `GET /api/health/live` | is the process running? | nothing | always 200 |
| `GET /api/health/ready` | can it serve traffic now? | the database | 200 or 503 |
| `GET /api/health` | what is the state of everything? | the database, the model | 200 or 503 |

**The four decisions behind it.**

1. **The liveness probe consults no dependency.** A liveness probe that
   consulted one would restart a process that was working perfectly
   well, because a dependency was down. It answers `alive: true` and
   nothing else can make it fail.
2. **The readiness probe consults the database alone.** A model runtime
   that is down degrades the generation feature; it does not stop the
   application serving profiles, conversations, practice, reports, or
   the uploaded resources. Taking the process out of rotation for it
   would turn a partial outage into a total one. The model runtime's
   state is still *reported* — in the readiness body — so an operator
   can see it without the orchestrator acting on it.
3. **The verdict is in the status code.** An orchestrator's probe
   reads the status code; it does not parse JSON and read a field. The
   body carries the verdict too, for a human.
4. **The public response keeps its field names.** `db`, `ollama`,
   `ollama_model`, `ollama_embed_model` are unchanged — the project's
   own `/dev-up` tooling reads `db: true` and `ollama: true`. A field
   renamed for tidiness is a field a script silently stops finding.
   The one thing removed is the storage path; the one thing added is
   `storage_configured`, which says a storage root is set without
   naming it.

The probes are mounted **before the rate limiters**, and the limiters'
skip list covers all three paths — an orchestrator polls these, and a
probe must never be the thing that exhausts an allowance.

#### Verified source facts

- The health route was `server/app.ts:142` before this change, inline
  in `createApp`. It called `pingDatabase()` and `ai.ping()` and
  returned `storage: config.storage.root` — an absolute path, because
  `server/config.ts:196` resolves it with `path.resolve`.
- `server/middleware/rateLimit.ts:169` skipped exactly one path:
  `req.path === '/api/health'`. The two new probe paths were added to
  that list.
- The public response's field names are read by the project's own
  tooling: `.puku/skills/dev-up/SKILL.md` and
  `.puku-cli/skills/dev-up/SKILL.md` both say "`db: true` and
  `ollama: true` mean the stack is healthy", and
  `.puku-cli/skills/qa-rerun/SKILL.md` curls the endpoint.
- `pingDatabase` (`server/db/pool.ts:24`) answers `false` rather than
  throwing when the database is unreachable, and `ai.ping`
  (`server/ai/ollama.ts:84`) answers `false` rather than throwing when
  the model runtime is unreachable. **Neither of those is proof that a
  probe did not consult it** — a probe that consulted the model runtime
  and got `false` would still answer 200. See "A test that could not
  detect its defect".

#### Test seams

- The harness gained two options — `databaseReachable` and
  `modelReachable` — which drive `pingDatabase` and `ai.ping`. The
  model runtime is stubbed on the *instance* (`aiModule.ai.ping`),
  because the compiled route reads `ollama_1.ai.ping()` at call time.
- The probe paths are driven over real HTTP through the assembled
  application, so the mount order — before the limiters — is what is
  under test, not a description of it.

#### Mutation checks

Run by `scripts/f3t7-mutations.sh`.

| Mutation | Detected by | Result |
|---|---|---|
| A — the liveness probe consults the database | the throwing-check test | 1 of 13 failed |
| B — the liveness probe consults the model runtime | the throwing-check test | 1 of 13 failed |
| C — the readiness probe lets the model runtime decide the verdict | the model-down test | 1 of 13 failed |
| D — the readiness probe does not report the verdict in the status code | the 503 test | 1 of 13 failed |
| E — the readiness probe always answers ready | the database-down test | 1 of 13 failed |
| F — the public health response publishes the storage path | the two path tests | 2 of 13 failed |
| G — the public health response renames its fields | the field-name test | 2 of 13 failed |
| H — the public verdict follows the model runtime | the verdict test | 1 of 13 failed |

The suite went from 785 to 805 tests.

#### A test that could not detect its defect

Mutation B — the liveness probe consulting the model runtime — was
**not detected** on the first run, and the reason is worth recording
because it will recur.

The suite had a test named "the liveness probe answers the same while
the model runtime is unreachable". It set the model runtime to
unreachable and asserted the probe still answered 200. But
`ai.ping()` answers `false` when the runtime is unreachable — it does
not throw — so a liveness probe that *did* consult it would also have
answered 200. The test asserted a property of the runtime's behaviour,
not of the probe's.

The fix is the same one the database test already used: **make the
check itself throw.** A probe that does not consult it cannot be
affected by a check that fails loudly; a probe that does consult it
answers a server error. Both the database check and the model check
are now made to throw in their own tests.

The general lesson: **"the dependency is down" and "the check failed
loudly" are different states, and only the second one distinguishes
"consulted" from "not consulted".** A dependency that is down answers
`false`; a probe that consults a `false` and a probe that never asked
look the same from the outside.

---

### F3-T8 — the container image

**The defect.** The project had no image definition. A deployment was
a checkout on a host with Node installed — which is not a deployment,
it is a machine that happens to be running the code. The version of
the code, the version of Node, the version of every dependency, and
every environment variable were properties of that machine.

**The fix.** `Dockerfile` — two stages — and `.dockerignore`.

| Stage | Carries | Does |
|---|---|---|
| `builder` | the development dependencies | compiles the server (`npm run build`) and builds the client (`npm run build:client`), then installs the production-only tree |
| `runtime` | the production dependencies, the compiled server, the built client, `package.json`, an empty `data/` | runs the application as the unprivileged `node` user |

**The five decisions behind it.**

1. **The environment file is excluded twice over.** `.dockerignore`
   keeps `.env` out of the build context, and no `COPY` in the
   Dockerfile names it. A file in a build *layer* is a file in the
   image, and deleting it later does not remove it — the layer still
   holds it. The image reads its configuration from the environment
   the container is given.
2. **`package.json` is copied into the runtime stage.** The
   configuration module walks up from its own directory looking for
   `package.json` to find the project root (`server/config.ts:9`). It
   is not optional: without it, the storage root and the upload
   directory resolve against the wrong place.
3. **The final stage installs the production dependencies only.** The
   builder produces them with `npm ci --omit=dev`, so the compiler, the
   bundler, and the test tooling never reach the runtime.
4. **The process is not root.** The `node` user ships with the base
   image. The application writes only to the storage directory, which
   is a named volume in the compose stack (F3-T9).
5. **The health check uses the liveness probe.** It consults no
   dependency, so it stays green while the database is down — which is
   the point of separating it from the readiness probe (F3-T7).

#### Verified source facts

- `package.json`'s `start` script is `node dist/server/server/index.js`.
  The compiled output lands there because `tsconfig.server.json` sets
  `outDir: "dist/server"` and `rootDir: "."`, while the source lives
  under `server/` — so the emitted tree is `dist/server/server/…`.
- `server/config.ts:9`'s `findProjectRoot` walks up looking for
  `package.json`, which is why the manifest must be in the image.
- `server/config.ts:196` resolves the storage root with
  `path.resolve(projectRoot, str('STORAGE_PATH', './data'))`, so the
  image sets `STORAGE_PATH=/app/data` explicitly rather than relying
  on the default resolving inside the project root.
- `vite.config.ts:9` sets `outDir` to `client/dist`, which is where the
  client build lands and where `server/app.ts:227` looks for it.
- `tsconfig.server.json` includes `tests`, but `tsc` tolerates an
  `include` directory that does not exist — verified directly — so the
  image omits the tests without needing a second tsconfig.
- `client/index.html` is the client's entry point; there is no
  `index.html` at the project root, so the Dockerfile copies
  `client/` and not a root HTML file.

#### Test seams

- The image definition is asserted **by reading it**, not by building
  it. A build needs a Docker daemon, which the test suite cannot
  assume exists; a test that requires one fails on a developer's
  machine for a reason that has nothing to do with the code. The
  properties that matter are pinned as statements about the
  definition, and the CI job then builds it.
- The definition is split into stages, so a `COPY` in the builder says
  nothing about what the runtime stage carries — the final stage is
  examined on its own.

#### Mutation checks

Run by `scripts/f3t8-mutations.sh`.

| Mutation | Detected by | Result |
|---|---|---|
| A — the client is never built | the build test | 1 of 13 failed |
| B — the server is started from the wrong path | the start-command test | 1 of 13 failed |
| C — the final stage installs the development dependencies | the runtime-dependency test | 1 of 13 failed |
| D — the environment file is copied into the image | the no-secret test | 1 of 13 failed |
| E — the process runs as root | the non-root test | 1 of 13 failed |
| F — the final stage does not carry the built client | the client-copy test | 1 of 13 failed |
| G — the ignore file stops excluding the environment file | the ignore test | 1 of 13 failed |
| H — the ignore file stops excluding the local data directory | the ignore test | 1 of 13 failed |
| I — the ignore file stops excluding the version-control directory | the ignore test | 1 of 13 failed |
| J — the image has only one stage | the stage test | 2 of 13 failed |

The suite went from 805 to 818 tests.

#### A test that could not detect its defect

Mutation D — the environment file copied into the image — was **not
detected** on the first run. The check looked for `.env` where a
*whole path token* was `.env`:

```ts
!/(^|\s)\.env(\s|$|\*)/i.test(line)
```

The mutation's instruction was
`COPY --from=builder /app/.env ./.env`, where `.env` is preceded by
`/app/` rather than by whitespace. The pattern required whitespace
before the name, so it did not match, and the test passed.

The check now examines **every path-shaped token** in a copy
instruction and takes its last segment, so `.env` is found wherever it
appears in a path. The general lesson: **a secret check that matches a
whole token is not a secret check** — a path can carry the secret
anywhere in it.

#### A note on what this task does *not* prove

The tests assert the definition, not the built image. The image has
not been built in this environment — there is no Docker daemon here.
The definition is therefore *reviewed* rather than *executed*, and the
CI job (F2-T11) is where the build itself is exercised. This is
recorded here so the gap is not mistaken for a guarantee.

---

### F3-T9 — the whole stack comes up from one command

**The defect.** The compose file held one service: the database. The
application ran on the host, against a host-installed Node, with the
model runtime running on the host too. "Deployment" was three
instructions in a README that a person had to follow in the right order
on a machine that happened to have the right software — and nothing
about the arrangement was checked, so a port that did not match, a
database that started after the application, or a storage directory
that lived in the checkout all looked the same as a working setup.

**The fix.** The compose file now carries all three services.

| Service | What it is | Host address |
|---|---|---|
| `postgres` | The database, with a health check | `localhost:5433` |
| `ollama` | The model runtime, with a health check | `http://localhost:11434` |
| `app` | The application, built from `Dockerfile` | `http://localhost:3060` |

**The ordering is the point, and it is asymmetric.**

```yaml
depends_on:
  postgres:
    condition: service_healthy
  ollama:
    condition: service_started
```

The application waits for the database's *health*, not merely its
start. A container that has started is not a container that is ready:
Postgres initialises its data directory on first run, and the
application's bootstrap opens the database immediately. The health check
is `pg_isready -U postgres -d trustcal`, which answers the question that
matters — *can I take a query?*

The application does **not** wait for the model runtime's health. A
degraded model runtime is a degraded application, not a stopped one:
the application starts, serves everything that does not need a model,
and reports the model runtime as unavailable through `GET /api/health`.
Waiting for the model runtime would mean a model that is down takes the
whole application out of rotation — which is the opposite of what a
degraded dependency should do.

**The storage is on a named volume.** `trustcal_data` is mounted at
`/app/data`, which is where `STORAGE_PATH` points. A file that lives in
the image layer is a file that is lost the next time the image is
rebuilt, and the uploaded files, the extracted text, the generated
exports, and the logs all live there.

**The project's guidance was corrected.** `PUKU.md` said
`docker compose up -d` brought up Postgres. That command now brings up
the whole stack, so the note would have misled a reader into a
development setup that started the application as well — and the
command for the database alone is now `docker compose up -d postgres`.
A new section names the host address of each service, so the ports a
person needs are in one place.

**The port is 3060.** That is the port the README publishes
(`http://localhost:3060`), the port `.env.example` sets
(`SERVER_PORT=3060`, `CLIENT_PORT=3060`), and the port the project's own
QA harness assumes (`the server is already running on :3060`).

> A discrepancy was found and *not* changed: `server/config.ts:215`
> falls back to `SERVER_PORT=4000` when the variable is unset, while
> `.env.example` sets `3060` and the whole project documents `3060`.
> The fallback only applies when the variable is absent, which is not
> the deployment path (the compose file sets it explicitly, and
> `.env.example` sets it), so the compose stack and the documentation
> agree. The fallback itself is a separate question — a project that
> documents one port and falls back to another is a trap — and it is
> recorded here rather than silently fixed, because changing the
> fallback's value is a behavioural change to every host that runs the
> server without a `.env`, and that is F3-T11's business to settle.

#### Verified source facts

- `docker-compose.yml` — the file before this task held only the
  `postgres` service and the `trustcal_pg_data` volume.
- `server/config.ts:214-235` — `SERVER_HOST` defaults to `127.0.0.1`
  and `SERVER_PORT` to `4000`; `STORAGE_PATH` defaults to `./data` and
  is resolved against the project root (`server/config.ts:254-256`).
- `server/config.ts:248` — `OLLAMA_BASE_URL` defaults to
  `http://localhost:11434`.
- `server/db/pool.ts:6-15` — the pool is configured with **both** a
  `connectionString` and the discrete host, port, user, password, and
  database. `pg` prefers `connectionString` when it is present, so
  `DATABASE_URL` must be correct *inside the container*; the compose
  file sets it to `postgres:5432`, the container's address, not the
  published `5433`.
- `server/storage.ts:9-16` — the storage root holds `uploads`,
  `processed`, `exports`, and `logs`; the application creates them at
  start.
- `server/routes/health.ts` — the readiness probe consults the
  database alone (F3-T7), so a database-only ordering rule is
  consistent with the probe's own definition of ready.
- `Dockerfile:102-103` — the image's own health check probes
  `/api/health/live`.
- `README.md:109`, `README.md:115-118`, `.env.example` (`SERVER_PORT=3060`,
  `CLIENT_PORT=3060`), and `README.md:303` (`the server is already
  running on :3060`) — all name **3060**.

#### Test seams

`tests/reliability.compose.test.ts` — 12 tests over the parsed compose
file.

The project has no YAML parser, and adding one for a single file is a
dependency the project would carry forever. The test therefore carries
a **narrow reader** for the subset of YAML the compose file uses:
nested mappings, sequences of scalars, sequences of mappings, and
inline flow sequences. It is honestly narrow rather than pretending to
be general — a hand-rolled parser that claims to be general is worse
than one that admits its limits.

Two details in the reader are worth naming, because both would have
produced silently wrong parses:

- **A colon in a value is not a key separator.** `http://ollama:11434`
  contains two colons, and splitting at the first one would make the
  model runtime's address a mapping with the key `http`. The reader
  only treats a colon as a separator when it is followed by a space or
  ends the line.
- **The parser returns the consumed line index with the value.** The
  first version returned only the value, and the caller re-scanned the
  lines to find where to resume — which is how the parser ended up
  recursing without end. The value and the resume point are returned
  together because the two are not separable.

**The parser was verified against the source, not against itself.** A
parser that misreads the file and an assertion that checks the
parser's own output is a vacuous test. The parsed structure was
dumped and compared against the source YAML by eye: every key, every
nested mapping, every sequence, the flow sequence, and the comment
handling all matched.

#### Mutation checks

`scripts/f3t9-mutations.sh` — 12 mutations, all detected.

| # | Mutation | Detected by |
|---|---|---|
| A | The application waits for the model runtime's health | the model-runtime condition test |
| B | The application does not wait for the database's health | the database condition test |
| C | The database has no health check | the health-check test |
| D | The storage is on a bind mount, not a named volume | the named-volume test |
| E | The named volume is not declared | the named-volume test |
| F | The application is not built from the image definition | the build test |
| G | The guidance names a port the compose file does not publish | the guidance test |
| H | The application listens on a port it does not publish | the port test |
| I | The application binds only the loopback interface | the bind-address test |
| J | The model runtime is addressed by an unresolvable name | the model-runtime address test |
| K | The configured storage root is not the mounted one | the storage-root test |
| L | One of the three services is missing | the services test |

The script restores both files after every mutation and verifies at the
end, with `cmp -s`, that they are exactly as they were found.

#### A defect in the mutation scripts, found and fixed across all four

The first version of this script passed its anchors to Python through
the environment and decoded them with `unicode_escape`:

```python
frm = os.environ['FROM'].encode().decode('unicode_escape')
```

`unicode_escape` interprets the bytes as Latin-1 escape sequences, so a
multi-byte UTF-8 character is decoded as two separate characters. An
anchor containing an em dash — this script's anchors do, because they
quote the compose file's comments — became mojibake and no longer
matched the file it was taken from. The script reported the mutation as
"NOT DETECTED" when in fact the mutation had never been applied.

The generalisation: **a mutation script that cannot apply its mutation
reports a false result.** The failure is silent and it points the wrong
way — at the test suite rather than at the script.

The fix writes the anchors to temporary files and reads them back as
bytes, decoding them as UTF-8. The same latent fault was present in
`f3t6-mutations.sh`, `f3t7-mutations.sh`, and `f3t8-mutations.sh`; their
anchors happen to be pure ASCII, so the fault never fired, but it was
one em dash away from firing. All four scripts now use the file-based
form, and all four were re-run: 14 + 8 + 10 + 12 mutations, all
detected.

#### A note on what this task does *not* prove

As with F3-T8, the stack was not brought up here — there is no
container runtime in this environment. The compose file is *reviewed*
rather than *executed*. What the tests establish is that the file
states the three services, the ordering, the persistence, and the
addresses that the documentation claims; they do not establish that the
container runtime agrees. The CI job (F2-T11) is where the stack is
actually brought up.

---

### F3-T10 — the data can be backed up and restored

**The defect.** The project had no backup and no restore. A deployment
that lost its volume lost everything — the users, the chats, the
uploaded resources, the practice attempts — with no project-owned way
back. The only recovery path was for an operator to know `pg_dump`,
know the right flags, know the schema, and hope the version matched.

**The fix.** Two commands, `npm run db:backup` and
`npm run db:restore -- <path>`, and a backup format the project owns.

**The design says "reuses the container runtime's dump and restore
tooling". This task does not, and the reason matters.**

`pg_dump` and `pg_restore` are client binaries that must match the
server's major version, and they have to be *installed*. A host that
runs the application from the container image — which is the deployment
this project now has — does not have them. A backup command that only
works where `pg_dump` happens to be installed is a backup command that
fails exactly when it is needed most: on a host that is not the
development machine.

So the backup is implemented in SQL through the `pg` driver the
application already depends on. The format is JSON: readable,
diffable, and restorable without external tooling. It is a little
larger and a little slower than `pg_dump`'s, and it works everywhere
the application works.

**Three pieces.**

1. `server/backup/format.ts` — the document format. A format marker
   and a version, so a restore refuses a file it does not understand
   rather than reading it optimistically.
2. `server/backup/backup.ts` — the backup. Reads every table, writes
   the rows to a file, and reports where it went.
3. `server/backup/restore.ts` — the restore. Empties each table and
   refills it, in one transaction, naming its target first.

**The restore names its target before it writes to it** (AC-7.3). The
database's name and the file's path are printed, along with a
statement that the database's contents will be *replaced*, before the
first statement runs. The two things an operator can get wrong — the
file and the database — are both named while they can still stop it.

**The restore runs in one transaction.** Either every table ends up
holding the backup's rows or none of them do. A restore that fails
halfway leaves a database the operator cannot reason about.

**The backup skips `schema_migrations`.** That table records which
migrations have been applied, which belongs to the *schema*, not to
the data. Carrying it into a restore would make the runner believe
the migrations were applied when they were not.

**The write is atomic.** The file is written to a temporary name and
renamed, so an interrupted backup leaves a complete file or no file —
never a half-written one that looks like a backup and fails to
restore.

#### Verified source facts

- `db/migrations/*.sql` — 16 migration files creating 23 tables. The
  backup's table list is those tables in the migrations' creation
  order, which is the dependency order.
- `server/db/pool.ts:39-52` — the project's `query` wrapper returns
  the rows rather than the driver's result envelope, so it is the
  right function to hand the backup.
- `server/db/pool.ts:54-69` — `withTransaction` begins, commits, and
  rolls back around a callback; the restore runs inside it.
- `server/storage.ts:9-16` — the storage root holds `uploads`,
  `processed`, `exports`, and `logs`; the default backup location is
  `data/backups/`, under the storage root, which the `.dockerignore`
  already excludes from the build context.
- `scripts/reset.ts:25-38` — the existing command convention: a
  `require.main === module` entry point, a `log.error` on failure, and
  `process.exit(1)`.
- The environment has **no `pg_dump`, no `pg_restore`, and no
  container runtime**, and no Postgres is reachable. The commands are
  therefore built and tested without any of them.

#### Test seams

`tests/reliability.backup.test.ts` — 34 tests, none of which needs a
database.

**The query runner is a parameter, not an import.** Both operations
take the function that runs their queries as an argument. That is what
makes them testable without a live database, and it is also what keeps
them from depending on the order in which the pool's exports happen to
have been stubbed.

The test drives the shipped code with an in-memory fake that answers
`SELECT * FROM "t"`, `TRUNCATE TABLE "t"`, and `INSERT INTO "t"`,
and records every statement — so the assertions are about the SQL the
shipped code produced, not about a re-implementation of it.

#### Mutation checks

`scripts/f3t10-mutations.sh` — 15 mutations, all detected.

| # | Mutation | Detected by |
|---|---|---|
| A | The backup does not report its path | the path test |
| B | The backup writes no file | the file test |
| C | The backup is not written atomically | the atomicity tests |
| D | The restore does not empty the table first | the order test |
| E | The restore writes the rows before emptying the table | the order test |
| F | The restore names no target | the target test |
| G | The restore writes before it describes | the order test |
| H | A file with the wrong format marker is accepted | the format tests |
| I | A file with an unknown version is accepted | the version test |
| J | A document that is not JSON is accepted | the JSON test |
| K | The identifier is not quoted | the identifier test |
| L | A missing table fails the whole backup | the missing-table test |
| M | The backup reads the migration tracking table | the skip test |
| N | The truncate does not cascade | the cascade test |
| O | The insert names no columns | the insert test |

#### A test that could not detect its defect

Two of them, and both are worth naming.

**The "leaves no partial file behind" test was vacuous.** It asserted
that no `.partial` file remained — but the `.partial` file only exists
if the code creates it, so the assertion could never fail. A mutation
that made the write non-atomic passed straight through it.

The replacement asserts the property that actually matters and that
*can* fail: the write goes to a temporary name and is renamed, and an
interrupted write leaves no file under the backup's own name.

**The "not valid JSON" test was passing for the wrong reason.** It
asserted `err.reason` matched `/not valid JSON/`. The reason was
`the text is not valid JSON (Unexpected token 'h', "this is not json"
is not valid JSON)` — and when the project's own wording was mutated
away, the *driver's* message still contained the phrase. The
assertion was satisfied by the detail rather than by the reason.

The fix is structural: `BackupFormatError` now carries the **reason**
(the project's own wording) and the **detail** (whatever the
underlying library said) as separate fields, and the tests assert the
reason *exactly*. There is now no way for the detail to satisfy a
reason assertion.

#### A defect in the mutation script, found and fixed

The script's backup keyed its copies by **basename**. The two files
`server/backup/restore.ts` and `scripts/restore.ts` share a basename,
so the second was stored over the first — and the restore step copied
one file over both, leaving the tree with the wrong content in two
places.

**The key is now the path with the separators replaced.** The lesson
generalises: a script that checks whether it left the tree intact must
not itself be able to corrupt the tree, and a backup keyed by a name
that is not unique is a backup that loses a file.

The script also now distinguishes **"the mutation does not compile"**
from **"the tests failed"**. A mutation that breaks the build says
nothing about the test suite — the tests never ran — and counting it
as detected would let a broken mutation masquerade as a passing
check. Such a mutation is reported as invalid, and the run fails.

#### A note on what this task does *not* prove

The tests exercise the backup and restore against an in-memory fake.
No real PostgreSQL was involved: there is none reachable in this
environment. The SQL the commands produce is therefore reviewed rather
than executed against a real server — in particular, `TRUNCATE ...
CASCADE` and the identity-sequence behaviour are asserted at the level
of the statement text, not observed in a live database. The CI job
(F2-T11) is where a real database is exercised.

---

### F3-T11 — the server's own bookkeeping must not consume its resources

**The defect.** Three faults, sharing a theme: the server either spent
a resource it did not have, or reported a fault it did not have.

**One — the dependency probe leaked a pool connection per failed
probe.** `pingDatabase` released its client *inside* the `try`, after
the query (`server/db/pool.ts`). A query that threw skipped the
release, and the client stayed checked out of the pool forever.

The database being down is exactly when the probe is polled most — by
the readiness check, by the orchestrator, by the health check. So a
database that stays down for a few hundred probes exhausts the pool's
ten connections, and the pool can no longer serve anything else. **The
diagnostic path consumed the resource it was diagnosing.**

The fix moves the release into a `finally`, which is what a `finally`
is for: it runs on the path that throws as well as on the path that
does not. The client is held in a variable that starts `null`, because
a client that was never acquired must not be "released" — `release` on
a null client would throw and hide the original fault. The release
itself is wrapped, because a release that fails must not replace the
answer the caller is waiting for: the connection is broken either way,
and the pool discards it.

**Two — the identifier form of the session guard raised a server
fault.** `requireUser` threw a typed 401. `requireUserId` threw a bare
`Error('No current user')`, which the error handler maps to a **500**
(`server/middleware/currentUser.ts:61`).

Fifty-two call sites across eight route files answered *server fault* to
a caller who simply had not signed in — `server/routes/analytics.ts`
(4), `audio.ts` (3), `chat.ts` (2), `chats.ts` (10), `practice.ts` (11),
`resources.ts` (10), `user.ts` (5), and the re-export at
`server/middleware/auth.ts:184`.

That is not merely untidy. A 500 on a request that carries no session
is a signal that something is broken with the server, and it is what a
monitoring system's error budget is measured against. The two forms of
the guard have to refuse the same way. The fix is one line: throw
`HttpError.unauthorized('authentication required')`.

**Three — the readiness probe's verdict had to be in the status code.**
Already shipped in F3-T7 (`server/routes/health.ts:103`); pinned again
here so all three properties of this task are covered by one suite.

#### Verified source facts

Each was read from the source, not inferred.

| Fact | Where |
|---|---|
| The release sat inside the `try`, after the query | `server/db/pool.ts` (pre-fix) |
| The pool's `max` is 10 | `server/db/pool.ts:12` |
| `pg-pool` throws on a double release, so the release must happen once | `node_modules/pg-pool/index.js:374` |
| `requireUserId` threw a bare `Error`, which maps to a 500 | `server/middleware/currentUser.ts` (pre-fix) |
| `HttpError.unauthorized` produces status 401 | `server/utils/httpError.ts:31` |
| The error handler maps a non-`HttpError` to a 500 | `server/app.ts:236` |
| `requireUserId` has 52 call sites in 8 route files | `grep -rn requireUserId server/` |
| The readiness probe reports 503 while the database is unreachable | `server/routes/health.ts:103` |

#### Test seams

- **The pool's `connect` is replaced, not the pool's internals.**
  `pingDatabase` calls `pool.connect()`, so replacing `connect` is
  enough to make every probe fail on its query *while leaving the
  release path under test*. The test then asks the **real** pool for a
  connection afterwards — if the failed probes had exhausted it, the
  ask would time out rather than resolve. That is the property the
  task's gate asks for: "a hundred failing health probes leave the
  pool intact".
- **The guard is exercised directly as well as through HTTP.** The
  property under test for the guard is *the error it raises* — a
  property of the error that an HTTP response flattens to a status
  code and a message is invisible. So the guard is called directly and
  the raised error's `status` is asserted; and the same guard is then
  observed end-to-end through the HTTP harness.
- **The route chosen for the end-to-end check is `/api/analytics/usage`.**
  Its guard is `requireUserId` and it runs no query before the guard,
  so the observed status code is the guard's and nothing else.
  (`/api/user/preferences` was the first choice and answers **404**:
  the user router is mounted at `/api`, so its `/preferences` route is
  `/api/preferences`, not `/api/user/preferences`. A test written
  against the wrong path would have asserted a 404 and passed for the
  wrong reason.)

#### Mutation checks

`scripts/f3t11-mutations.sh` — 8 mutations, all detected.

| # | Mutation | Detected by |
|---|---|---|
| A | The failed probe releases its connection inside the `try` (the pre-fix shape) | the hundred-probe test |
| B | The probe releases nothing | the release-count tests |
| C | The identifier guard raises a bare `Error` (a 500) | the guard tests (3) |
| D | The identifier guard raises a 403 | the guard tests (2) |
| E | The identifier guard raises a 404 | the guard tests (2) |
| F | The identifier guard raises nothing and returns an empty id | the guard tests (3) |
| G | The readiness probe reports ready in its body | the readiness test |
| H | The readiness probe reports ready in its status code | the readiness test |

#### A test that could not detect its defect

**Mutation A was written twice, and the first version was not the
defect.** The first attempt replaced the nested `try/catch` around
`c.release()` with a bare `c.release()` — which still releases, and
still releases in the `finally`. It therefore did not leak, and the
suite correctly refused to fail. The mutation has to *move* the
release out of the `finally` and back inside the `try`, where it was
before the fix; that is the version that is in the script now.

The general lesson: a mutation must reproduce the *defect*, not merely
touch the code near it. A mutation that changes a line the defect does
not depend on proves nothing, and — worse — can look like a hole in
the suite when the suite is right.

#### A defect in the mutation script, found and fixed

The script passed its anchors as **shell arguments**. That cannot carry
a backtick safely: the anchor for mutation A contains
`` `release` `` in a comment, and bash command-substituted it — the
script reported `release: command not found`, the anchor never
matched, and the mutation was silently *not applied*. The script
reported "NOT DETECTED" and pointed at the test suite, which was
innocent.

**The anchors are now files**, written by quoted heredocs, and the
mutation reads them back as bytes. The shell expands nothing, the bytes
are exactly what was written, and a non-ASCII character in an anchor
survives. The script also now treats a failed *application* of the
mutation as **invalid** rather than as "not detected" — the same
distinction F3-T10 established between "the mutation does not compile"
and "the tests failed".

#### A note on what this task does *not* prove

The pool-level test stubs `pool.connect`, so it proves that the
*release path* runs on the failure path and that the pool is not left
exhausted. It does not prove that a real PostgreSQL connection is
returned to a real pool — that is a property of `pg-pool`, and the
live-database exercise belongs to the CI job (F2-T11).

---

### F3-T12 — the proxy, the unmatched path, and the unhandled rejection

**The defect.** Three more bookkeeping faults, in the same family as
F3-T11: the server recorded the wrong thing, answered in the wrong
shape, or ended in the wrong order.

**One — the proxy trust was a constant.** `app.set('trust proxy', 1)`
was hardcoded (`server/app.ts:80`, post-fix).

That is the right answer for the deployment this project has — one
reverse proxy terminating TLS — but it was a *constant*, and `req.ip`
is what the rate limiter's address-keyed fallback counts against
(`server/middleware/rateLimit.ts:116`). Both directions are a security
problem:

- A deployment that terminates TLS at **two** hops records the
  intermediate proxy's address, so every caller shares one bucket and
  one client's burst refuses everyone.
- A deployment that is **reached directly** trusts a header any client
  can send, so a client can choose the address the server records —
  and choose a different one on each request, walking straight past
  the limiter.

The setting is now `TRUST_PROXY`, read through `parseTrustProxy`
(`server/config.ts`). The rules:

| Value | Meaning |
|---|---|
| absent / empty | one hop (the default) |
| `false`, `off`, `no`, `0` | trust nothing |
| a non-negative integer | trust that many hops |
| `loopback`, a subnet, a list | passed through to Express |
| `true`, `on`, `yes` | **refused** — falls back to one hop |

"Trust everything" is refused rather than accepted because it is only
safe when the server cannot be reached directly, and the server cannot
know that.

**Two — an unmatched application path answered with HTML.** There was
no not-found handler at all, so an unmatched `/api/…` path fell
through to Express's built-in one, which answers
`<!DOCTYPE html>… Cannot GET /api/nope`.

The API's responses are all `{ ok, … }` JSON, so a client calling a
path the server does not have got something that fails to parse as
JSON rather than a 404 it can act on: the fetch wrapper's
`response.json()` throws a `SyntaxError` instead of reading the
status. The handler is now mounted after every router and after the
client document (`server/app.ts:258-264`), and answers
`{ ok: false, error: "not found: <path>" }` with a 404.

**Three — an unhandled rejection killed the process where it stood.**
There was no handler for the event at all (a search of `server/` and
`scripts/` found none).

Node's default behaviour for a rejected promise that nothing handles
is to terminate the process — abruptly. The notification subscribers'
responses were left hanging, an in-flight completion kept running
against a model runtime that was about to be shut down, and the
database pool was never released, so Postgres saw the connections die
mid-query. That is exactly the damage `SIGTERM` used to do, and
F3-T3 already built the orderly answer.

`installRejectionHandler` (`server/shutdown.ts`) routes the rejection
into that same drain. The process still exits — it exits *in order* —
and it exits with a **failure** status, because a server that ended
because of an unhandled rejection did not end well.

#### Verified source facts

| Fact | Where |
|---|---|
| The proxy trust was the constant `1` | `server/app.ts` (pre-fix) |
| `req.ip` is what the rate limiter's fallback counts against | `server/middleware/rateLimit.ts:116` |
| Express believes the *rightmost* trusted entry of `X-Forwarded-For` | `express` `proxy-addr` semantics |
| There was no not-found handler | `server/app.ts` (pre-fix) |
| The API's own responses are `{ ok, … }` JSON | `server/utils/asyncHandler.ts:14` |
| There was no `unhandledRejection` handler | `grep -rn unhandledRejection server/ scripts/` → none |
| The drain already exists and is bounded | `server/shutdown.ts` (F3-T3) |
| The bootstrap installs the signal handlers | `server/index.ts` (pre-fix) |

#### Test seams

- **The access log is captured at the console**, not at the logger, so
  the assertion is on what the process actually emitted — the line an
  operator would read — rather than on what the middleware was asked
  to compute.
- **The forwarded-header test uses *two* hops, not one.** A single
  forwarded entry is believed under both the one-hop and the
  trust-everything configurations, so a one-hop test cannot tell them
  apart. With two entries, the one-hop configuration believes the
  rightmost (the address the trusted proxy saw) and the
  trust-everything configuration believes the leftmost (the one the
  client chose). The first version of this test used one entry and
  the trust-everything mutation passed straight through it.
- **The rejection is raised by calling the handler, not by an
  actual unhandled promise.** The `node:test` runner installs its own
  `unhandledRejection` listener and fails the *test* the moment the
  event fires — before the drain can be observed. A test that raises
  a real unhandled promise measures the test runner's reaction, not
  the server's. So the reason-handling is split out as
  `handleUnhandledRejection` and called directly; the wiring (that
  the bootstrap installs the handler) is asserted separately, by
  reading the compiled bootstrap.

#### Mutation checks

`scripts/f3t12-mutations.sh` — 12 mutations, all detected.

| # | Mutation | Detected by |
|---|---|---|
| A | The proxy trust is hardcoded to nothing | the forwarded-address tests |
| B | The proxy trust trusts every hop | the two-hop forwarded-address test |
| C | The proxy-trust rule accepts trust-everything | the rule tests |
| D | There is no not-found handler | the not-found tests (5) |
| E | The not-found answer carries a server-fault status | the status tests |
| F | The not-found answer reports success | the shape test |
| G | The not-found answer names no path | the naming test |
| H | The not-found handler shadows the routers | the existing-route test |
| I | The rejection handler does not drain | the drain tests (2) |
| J | The rejection exits with a success status | the status test |
| K | The rejection is not recorded | the recording test |
| L | The bootstrap does not install the rejection handler | the compiled-bootstrap test |

#### A test that could not detect its defect

**The forwarded-address test used one hop.** It asserted that the
recorded address was the one in a single-entry `X-Forwarded-For`,
which is true under *both* the one-hop and the trust-everything
configurations — so the mutation that trusts every hop passed
straight through it.

The fixed test sends **two** entries and asserts the recorded address
is the rightmost one. That is the property that distinguishes the two
configurations, and it is the property that matters: the leftmost
entry is the one a client writes, and believing it is what lets a
client choose its own rate-limit bucket.

#### A defect in the mutation script, found and fixed

Mutation C — the proxy-trust rule accepting trust-everything — did not
compile, because `TrustProxySetting` did not include `true`. The
script correctly reported it as **invalid** rather than as detected,
which is the distinction F3-T10 established: a mutation that does not
compile says nothing about the test suite, because the tests never
ran.

The fix was to the *type*, not to the mutation. `TrustProxySetting`
now includes `true`, because the type describes what the setting can
hold while the rule describes what the server will accept — and
keeping `true` in the type means the refusal is a decision the rule
makes rather than a consequence of the type, and can be tested
directly.

#### A note on what this task does *not* prove

The proxy test drives the harness over in-process HTTP, so the
`X-Forwarded-For` header travels the way a real proxy's would. It does
not exercise a real reverse proxy; the hop semantics are Express's and
`proxy-addr`'s, not the project's.

---

### F3-T13 — a migration is applied exactly once, or not at all

**The defect.** The runner opens a transaction per file:

```
BEGIN
  <the file's statements>
  INSERT INTO schema_migrations …
COMMIT
```

Eight of the migration files carried their **own** `COMMIT;` at the end.
In PostgreSQL a `BEGIN` inside an open transaction is a no-op *warning*,
but an inner `COMMIT` **actually commits**. So the file's own `COMMIT`
ended the runner's transaction early, and the tracking insert that
followed ran in a **separate** transaction. A failure in that window
left the schema changed and the migration unrecorded — and the next boot
applied the migration again, on top of a schema that already had it.

**A discrepancy with the audit, recorded rather than papered over.**
`.artifacts/research/production-readiness-audit.md:180` says "Ten
migration files carry their own transaction control" and names
`001`, `002`, `008`–`015`. **Two of those ten are wrong.** `001_init.sql`
and `002_clinical_regions.sql` contain only PL/pgSQL `BEGIN`/`END`
inside `DO $ … $` blocks — that is the block syntax, not a transaction,
and stripping it would break the files. The real count is **eight**:
`008`, `009`, `010`, `011`, `012`, `013`, `014`, `015`. The audit's
*mechanism* is right; its *count* is wrong by two.

**The fix is two-sided.**

1. The eight files no longer carry transaction control. The removal was
   done by a script that matched a statement standing alone on its own
   line, so the `BEGIN`/`END` inside a `DO $$ … $$` block was left
   alone — verified by reading all eight files back.

2. `findTransactionStatements` (`scripts/migrate.ts:122`) is the **guard**
   that keeps the removal durable. A contributor who adds a `COMMIT;` to
   a migration file gets a failing test rather than a silent corruption.
   The guard tracks dollar-quoted regions, so a PL/pgSQL block is
   recognised as a block and not reported.

**The runner was also hardened.** The failure path used to be:

```ts
} catch (e) {
  await client.query('ROLLBACK');
  throw e;
}
```

A `ROLLBACK` that throws — which is exactly what happens when the
transaction has already been ended — would **replace** the original
fault with the rollback's own fault, so the operator would be told about
the rollback instead of the thing that actually broke. The rollback is
now guarded, its own failure is logged, and the original fault is
re-thrown as a `MigrationFailedError` that names the file
(`scripts/migrate.ts:303`).

**The runner was also made testable.** `runMigrations` now takes its
connection, its reachability probe and its migration directory as
parameters (`MigrationDeps`), so the shipped transaction discipline can
be exercised without a live database. This is the same seam
`server/backup/backup.ts` already uses for its query runner, and it is
the reason the suite does not need Postgres.

#### Verified source facts

Each fact below was read from the source in this session, not carried
forward from the audit.

| Fact | Where |
|---|---|
| The runner opens a transaction per file and inserts the tracking row inside it | `scripts/migrate.ts:274-281` (post-fix) |
| The `ROLLBACK` is guarded and the original fault is preserved | `scripts/migrate.ts:293-303` (post-fix) |
| The transaction guard's pattern | `scripts/migrate.ts:98` |
| The guard function | `scripts/migrate.ts:122` |
| The failure error that names the file | `scripts/migrate.ts:178` |
| The runner's call site in the bootstrap | `server/index.ts:32` |
| The runner's other call site | `scripts/seed.ts:191` |
| The runner already owned the transaction before this task | `scripts/migrate.ts` (pre-fix: `BEGIN` → `query(sql)` → `INSERT` → `COMMIT`) |

**The files that were changed, and what was removed from each:**

| File | Removed |
|---|---|
| `db/migrations/008_roles_cohorts.sql` | `BEGIN;`, `COMMIT;` |
| `db/migrations/009_assignments_announcements.sql` | `BEGIN;`, `COMMIT;` |
| `db/migrations/010_teacher_notes_alerts.sql` | `BEGIN;`, `COMMIT;` |
| `db/migrations/011_assignment_progress.sql` | `BEGIN;`, `COMMIT;` |
| `db/migrations/012_at_risk_engine.sql` | `BEGIN;`, `COMMIT;` |
| `db/migrations/013_leaderboard_denorm.sql` | `BEGIN;`, `COMMIT;` |
| `db/migrations/014_password_auth.sql` | `BEGIN;`, `COMMIT;` |
| `db/migrations/015_sidebar_density.sql` | `BEGIN;`, `COMMIT;` |

`001_init.sql` and `002_clinical_regions.sql` were **not** touched: their
`BEGIN`/`END` are PL/pgSQL block syntax. `016_drop_sidebar_density.sql`
was not touched: it never carried transaction control.

A sweep for a standalone transaction statement across the whole
`db/migrations` directory now returns no matches.

#### Test seams

- `runMigrations(options, deps)` — `deps.connect`, `deps.ping`,
  `deps.migrationsDir` and `deps.describeDatabase` are all injectable.
  The shipped statements and the shipped order are what run against the
  fake.
- `findTransactionStatements(sql, file)` — exported, so the guard can be
  asserted directly rather than only through the directory scan.
- `MigrationFailedError` — carries `.filename` and `.cause`.

The fake database in `tests/reliability.migrations.test.ts` models the
two behaviours the tests depend on: **a `COMMIT` inside an open
transaction ends it**, and **an unparseable statement is a syntax
error**. The second one matters: without it, a fake that accepted every
statement would let the "a migration that fails part-way" test never
reach the runner's failure path — and the test would pass for the wrong
reason.

#### Mutation checks

`scripts/f3t13-mutations.sh` — 10 mutations, all detected.

| # | Mutation | Detected by |
|---|---|---|
| A | a migration file carries its own `COMMIT;` again | the directory scan |
| B | the guard stops reporting a `COMMIT` | the guard's own tests |
| C | the guard reports a PL/pgSQL `BEGIN` | the PL/pgSQL test |
| D | the tracking insert runs outside the transaction | the "inside the transaction" test |
| E | the migration is recorded before its statements run | the "fails part-way" and "not recorded" tests |
| F | a failing migration is not rolled back | the "fails part-way" and "not recorded" tests |
| G | a failing rollback replaces the original fault | the rollback test |
| H | an already-applied migration is applied again | the "applied once" test |
| I | the connection is not released | the release test |
| J | the failure does not name the file | the naming test |

The script distinguishes the four outcomes: the mutation could not be
applied (**SETUP FAILED**), the mutation does not compile
(**INVALID**), the tests failed (**detected**), and the tests passed
(**NOT DETECTED**). It verifies at the end that every source file is
byte-identical to its pre-run state.

#### A test that could not detect its defect

Three tests initially passed for the wrong reason. The fake database
accepted every statement, including `THIS IS NOT SQL`, so:

- "a migration that fails part-way leaves none of its changes behind"
  — the migration never failed, so nothing was rolled back, so there
  were no changes to leave behind. **Vacuous.**
- "a failing migration does not record itself as applied" — the
  migration succeeded, and was recorded. The assertion was the
  opposite of what it claimed to check.
- "a failing migration names the file that failed" — no failure
  occurred, so `assertStrict.rejects` failed loudly. This one caught
  itself; the other two would have shipped.

The fix was to make the fake raise on a statement whose leading word is
not a SQL keyword — modelling what a real database does with a syntax
error. The three tests then failed for the right reason, and mutation
F confirms the rollback path is genuinely exercised.

#### A note on what this task does *not* prove

The suite does not run against a real PostgreSQL. The fake models the
transaction semantics the defect depended on — a `COMMIT` inside an open
transaction ends it — but it is a model, not the database. The
`DO $$ … $$` blocks and the `IF NOT EXISTS` guards are not executed at
all; only the transaction *discipline* around them is.

The end-to-end claim — "the migrations run twice with no change and no
re-application" — is therefore verified structurally (the runner skips a
file that is recorded, and the recording happens inside the transaction
that applies it) rather than against a live schema. Running the gate
against a real Postgres remains an open item for the deployment phase.

---

## F4 — Frontend Correctness, Accessibility, Performance

Spec: `f4-frontend-correctness-a11y-performance/spec.md` · Design: `f4-frontend-correctness-a11y-performance/design.md` · Tasks: `f4-frontend-correctness-a11y-performance/tasks.md`

| Task | Status | Commit | Notes |
|---|---|---|---|
| T-1 Mount the cohort context | done | `5c5cc71` | `<CohortProvider>` was written and never mounted. |
| T-2 Enter the application after signing in | done | `f366b3e` | `refresh()` after login/sign-up; role gate now sees the new role. |
| T-3 Carry the status on the raised failure | done | `5c5cc71` | `ApiError.status`, `NetworkError`, `NO_RESPONSE_MESSAGE`. |
| T-4 Store and return the source attribution's kind | done | *(this commit)* | The chip could say "Paraphrase" but nothing ever set the kind. |
| T-5 Remove the dead code and the unreachable branch | done | *(this commit)* | Dead composer, alias, forbidden branch, empty dir, two unused deps, two undefined tokens. |
| T-6 Correct the failing text tokens' contrast | done | *(this commit)* | Four chips and the low-emphasis token, in both themes; measured against the composited background. |
| T-7 Make the upload control reachable from the keyboard | done | *(this commit)* | The drop zone is a button; the settings page's unusable password and two-factor rows are gone. |
| T-8 Make the tab set operable from the keyboard | done | *(this commit)* | Arrow-key navigation on the tab set; the modal now uses the shared focus-trap hook. |
| T-9 Move the document viewer behind a lazy boundary | done | *(this commit)* | The PDF engine is out of the initial chunk: 817.88 kB → 449.52 kB. |
| T-10 Keep one announcement-count source | done | *(this commit)* | A context owns the count, the stream and the connection state; the timer runs only while the stream is down. |
| T-11 Bound the session lookup's queries | done | `fff4483` | One query for the cohorts and their roles; the count no longer grows with the number of cohorts. |
| T-12 Distinguish a failed session lookup from a signed-out one | done | `f366b3e` | `sessionError`; a failed lookup no longer clears the user. |
| T-13 Add the client test suite | done | `f366b3e` | Vitest + jsdom + Testing Library; `tsconfig.client-tests.json`. |
| T-14 Hold the YouTube video id to a shape | done | `9910c17` | The id is constrained to YouTube's own eleven characters, in the shared rule both sides use. |
| T-15 Bring the rows written before the change into line | done | `31cf2c6` | `db/migrations/018_youtube_source_url.sql` — the recoverable rows are canonicalised, the rest have their link cleared. Verified against a real PostgreSQL. |

### F4-T5 — the dead code and the unreachable branch

**The defect.** Six dead paths, none of which broke anything at
runtime — which is exactly why they survived.

1. **`client/src/components/chat/Composer.tsx`** — the superseded
   composer. `ChatComposer.tsx`'s own doc comment reads *"Phase E.1 —
   chat composer. Replaces Composer.tsx's bespoke markup with the
   tokenized ui-btn variants"*, and only `ChatComposer` was ever
   imported (`client/src/pages/ChatPage.tsx:8`). The old file was a
   second, never-mounted copy of the same idea.

2. **`export { ChatComposer as Composer }`** — the alias that
   re-exported the surviving composer under the dead file's historical
   name. Nothing imported it.

3. **The `forbidden` state in `client/src/App.tsx`** — initialised to
   `null` and only ever `setForbidden(null)`, so the branch that
   rendered `<h2>Forbidden</h2>` was unreachable. A branch that cannot
   run is a branch nobody tests, and it advertises a capability the app
   does not have.

4. **`server/rag/`** — an empty directory. `PUKU.md:85` described it as
   *"the retrieval-augmented generation pipeline (embeddings, cosine,
   context assembly)"*, but the pipeline is in
   `server/chat/repository.ts` and `server/utils/embeddingFallback.ts`.
   The guidance sent the next reader to a directory with nothing in it.

5. **`agent-browser` and `uuid`** — runtime dependencies nothing
   imports. `agent-browser` had no mention anywhere in the source;
   `uuid` appears only inside SQL cast strings (`$2::uuid[]`) and test
   fixture strings — the server uses `node:crypto`'s `randomUUID`.

6. **Two colour tokens that no stylesheet defines.**
   `client/src/pages/practice/GeneralTab.tsx:488` read
   `var(--text-subtle)`, and `client/src/styles/global.css:5173` read
   `var(--text-subtle, var(--text-secondary))`. Neither `--text-subtle`
   was ever declared, so the first resolved to nothing and the second
   silently used its fallback.

**A seventh defect the task did not name, found by the test.**
Writing the test for property 6 ("the client names only colour tokens
that exist") turned up a token that was undefined in **twenty-three**
places: `var(--text)`. The client defines `--text-primary`,
`--text-secondary`, `--text-tertiary` and `--text-inverse` — but not
`--text`. Every one of those twenty-three declarations resolved to
nothing, so the property fell back to its inherited value. The
audit did not record this; the test found it. All twenty-three sites
now read `var(--text-primary)`, which is the token the intent calls
for (`.icon-btn:hover`, `.mcq-option`, `.audiobook-bar`, the sign-in
panels — all body text).

**The token rule the test enforces, stated precisely.** A token read
as `var(--x)` **must** be defined: with no value the declaration is
invalid at computed-value time and the property silently inherits. A
token read as `var(--x, fallback)` is a different statement — *"use
`--x` if it exists, otherwise `fallback`"* — and is optional **by
design**. `var(--font-mono, ui-monospace, …)` and
`var(--border-color, #eee)` are deliberate, and the test does not
demand they be declared. The rule is narrow on purpose: a test that
demanded every optional token be declared would be wrong, and would
push the next contributor to add dead declarations.

**A token counts as defined when it is assigned** — in a CSS rule
(`--x: value`) or in an inline style object (`'--x': value`,
`"${'--x' as string}": value`). The inline case matters: `Grid.tsx`
sets `--grid-cols-sm`/`md`/`lg` and `ProfilePage.tsx` sets `--p`/`--c`
at runtime, and the stylesheet reads all five with no fallback.

#### Verified source facts

Each fact below was read from the source in this session, not carried
forward from the audit.

- `client/src/pages/ChatPage.tsx:8` imports `ChatComposer`; no file
  imports the `Composer` name.
- `client/src/components/chat/ChatComposer.tsx:14` — *"Replaces
  Composer.tsx's bespoke markup"*.
- `client/src/App.tsx` — the `forbidden` state is gone; the file has
  no occurrence of the word.
- `server/rag/` does not exist; `server/chat/repository.ts` and
  `server/utils/embeddingFallback.ts` do.
- `grep -rn "agent-browser"` across every `.ts`/`.tsx`/`.js` outside
  `node_modules` returns nothing but `package.json` and the plan.
- `grep -rn "uuid"` across `server/`, `shared/`, `scripts/`,
  `tests/`, `client/src/` finds **no** `import`/`require` of the `uuid`
  module — only `$n::uuid[]` casts and fixture strings.
- `import 'dotenv/config'` at `server/config.ts:1` — a **subpath**
  import. A test that matched only the bare specifier `dotenv` would
  have reported a dependency the source plainly uses as unused.
- `--text-subtle` is declared nowhere in `client/src`.
- `--text` is declared nowhere in `client/src`; it is read at 23
  sites across `client/src/styles/global.css` (20),
  `client/src/components/practice/PracticeAnswerCard.tsx` (2),
  `client/src/pages/practice/GeneralTab.tsx` (2) and
  `client/src/pages/teacher/AssignmentsPage.tsx` (1).

#### Test seams

- `tests/client/deadCode.test.ts` — 18 tests.
- The seams are **source-shape**, not runtime. A dead file renders
  nothing and throws nothing, so no runtime assertion can see it; the
  test reads the tree. The same is true of an undefined CSS token and
  of an unimported dependency.
- The dependency check reads the **manifest** and the **source**, and
  matches a module specifier in five forms: `from 'dep'`,
  `import 'dep'`, `require('dep')`, `import('dep')`, and the subpath
  `'dep/sub'`.

#### A test that could not detect its defect

The first draft of the dependency test matched only the bare
specifier, and reported `dotenv` as unimported. `dotenv` **is**
imported — as `dotenv/config`. The test was wrong and the code was
right.

The same draft reported `--grid-cols-sm` as undefined, because the
token is assigned through a computed key (`['--grid-cols-sm' as
string]: sm`) that the first regex did not match.

Both were **false positives** — the instrument, not the subject. The
fix was to widen the instrument, not to weaken the assertion. The
final rule (a token read without a fallback must be defined; a token
read with a fallback is optional) is narrower than the first draft
and still catches every real defect.

#### Mutation checks

`bash scripts/f4t5-mutations.sh` — 9 mutations, **all detected on the
first run**:

| # | Mutation | Result |
|---|---|---|
| A | the superseded composer file comes back | detected |
| B | the composer alias comes back | detected |
| C | the forbidden state comes back | detected (2 tests) |
| D | the practice page reads the undefined token | detected (3 tests) |
| E | the stylesheet reads the undefined token | detected (1 test) |
| F | a required colour token is undefined | detected (1 test) |
| G | the unused runtime dependency comes back | detected (1 test) |
| H | the guidance names a directory that does not exist | detected (2 tests) |
| I | the empty server directory comes back | detected |

Two lessons from the script's own failures, recorded because they
recur:

- **An anchor that ends the file cannot match when the file's last
  line carries no trailing newline.** `ChatComposer.tsx` ends `);\n}`
  with no final `\n`; the heredoc anchor ended `);\n}\n`. `grep -F`
  found the anchor as a *prefix* match, but the Python replacement
  asserted on the full byte string and refused. The script reported
  "SETUP FAILED", which is the correct outcome — but only because
  the script distinguishes a mutation that could not be applied from
  a mutation the suite missed. The fix was a `check_append` helper
  that appends rather than splices.
- **A mutation that does not compile is INVALID, not detected.** The
  compiler failing means the tests never ran, so counting it as a
  detection would let a broken mutation masquerade as a passing
  check. The script runs `npx tsc --noEmit` before the suite and
  reports a compile failure as invalid.

---

### F4-T4 — the source attribution's kind

**The defect.** The evidence chip has always been able to say "Direct
quote", "Paraphrase", "Synthesis" or "Secondary"
(`client/src/components/chat/sourceKind.ts`), but there was nothing
behind it. The server stored the excerpt and nothing else;
`sources_used` had no `source_kind` column; the client's read fell
through to its default; and **every attribution in the application
read as a direct quote**.

A paraphrase labelled as a quote is a misattribution the reader has
no way to detect. The chip is the only thing that says which it is,
and it was always wrong in the same direction.

**The classification is made from the answer text, not from a model.**
Asking the model "did you quote or paraphrase?" produces a second,
less reliable answer to a question the answer text already answers.

- The source's own words appear in the answer → `direct`.
- The source is cited but its words do not appear → `paraphrase`.
- The source is surfaced without being cited → `secondary`.

"The source's own words appear" is decided on a **significant run** of
the source's excerpt, not on the whole excerpt: a source may be
quoted in part, and a one-word coincidence is not a quotation. The
run must be at least 24 non-whitespace characters. The comparison
ignores case and collapses whitespace, because a quotation that
spans a line break or changes case is still a quotation. The
comparison is a longest-common-substring, computed in O(n·m) time
and O(m) space; the excerpt is bounded at 1000 characters and the
call is made once per cited source.

**The four boundaries that meet at the kind.** The migration's CHECK
constraint, the shared union, the client's chip map, and the server's
classifier all name the same four values. A kind added to one and not
the others is a value that can be written and not rendered, or
rendered and never produced — so a test asserts that all three name
the same set.

**The migration.** `db/migrations/017_source_kind.sql` adds the
column with `ADD COLUMN IF NOT EXISTS`, defaults it to `'direct'`
(so existing rows keep their current appearance and the records
they were remain correct), and adds the CHECK constraint inside a
`DO` block that only fires when the constraint is absent. It carries
no transaction control — the `BEGIN`/`END` inside the `DO $$ … $$`
block is the PL/pgSQL block syntax, and F3-T13's guard correctly does
not report it.

**A defect the task did not name, found by the work.** The source
construction in `server/chat/service.ts` recovered a retrieval
chunk's citation number with a second `findIndex` over the same
array, inside a `filter` that had already mapped over it. The
position was available; it was recomputed. The index is now carried
through the map, which is also what makes the classification possible
— the citation number is what says whether a source was cited at all.

#### Verified source facts

- `client/src/components/chat/sourceKind.ts` — the chip map and the
  cast through an unknown property, both read in this session.
- `server/chat/repository.ts:363` `recordSourcesUsed` and `:391`
  `listSourcesForMessage` — the write and read paths.
- `server/chat/service.ts:129` — the source construction.
- `server/chat/confidence.ts:95` `extractSupportedClaims` — the
  citation numbers are **1-based positions in `retrieval`**.
- `db/migrations/001_init.sql:123` — `sources_used` had no
  `source_kind` column.
- `server/backup/backup.ts:92` — the backup uses `SELECT *`, so the
  new column is covered without a change.

#### Test seams

- `tests/sourceKind.test.ts` — 19 tests (server suite).
- `tests/client/sourceKind.test.tsx` — 8 tests (client suite).
- The classifier is a pure function, so it is exercised directly with
  no database.

#### A test that could not detect its defect

The first assertion on the write path matched
`source_kind\s*\?\?\s*'direct'` — which the **read** path also
matches, because both bind a kind with the same fallback. The
mutation "the write path stops recording the kind" therefore passed
the suite. The assertion now names the receiver (`s.source_kind` on
the write path, `r.source_kind` on the read path), so each path's
binding is checked against its own.

The shared type's union was likewise asserted only as "a `SourceKind`
union exists". A mutation that widened the union past the chip's four
kinds compiled cleanly and was not detected. The assertion now
compares the union, the migration's CHECK constraint and the chip
map's keys as three sets.

#### Mutation checks

`bash scripts/f4t4-mutations.sh` — 12 mutations, **all detected**:

| # | Mutation | Result |
|---|---|---|
| A | every source is a direct quote | detected |
| B | an uncited source is not marked secondary | detected |
| C | a short coincidence counts as a quotation | detected |
| D | the comparison is case- and whitespace-sensitive | detected |
| E | the write path stops recording the kind | detected |
| F | the read path stops returning the kind | detected |
| G | the answer path stops classifying | detected |
| H | the shared type's union widens past the chip's kinds | detected |
| I | the client reads the kind through a cast again | detected |
| J | the migration stops defaulting the column | detected |
| K | the migration stops constraining the values | detected |
| L | the migration carries transaction control | detected |

Two mutations were **invalid** on the first run — removing the
shared type's field outright, and changing the union's values. Both
break the compile, which means the tests never ran; counting them as
detected would let a broken mutation masquerade as a passing check.
The mutations were rewritten to compile: the field's removal became
a widening of the union, which compiles and is a real defect.

### F4-T6 — the failing text tokens' contrast

**The defect.** Five text tokens failed the 4.5:1 threshold for body
text against the surfaces they sit on. Measured against the *composited*
background — the chip's own 10%-alpha tint over the page — the four
evidence chips and the low-emphasis text token all fell below it in
the light theme, and the low-emphasis token fell below it in the dark
theme too.

The chip is the only thing that says whether attributed material was
quoted or paraphrased. A chip whose label a reader with low vision
cannot read is an attribution the reader cannot check.

**The measurement is the load-bearing part.** The chips' backgrounds
are translucent — a 10%-alpha tint of the chip's own colour over the
page — so the effective background is the tint composited over
`--bg`. Measuring against the tint's *nominal* colour would overstate
the contrast, because a 10%-alpha tint is very close to the page
behind it. `tests/client/contrast.test.ts` composites before it
measures.

**Two tokens, two directions.** The light theme's failures are fixed by
darkening. The dark theme's `--text-tertiary` failure is fixed by
**lightening**: in a dark theme the muted token has to move *away*
from the background, and the task's word "darken" does not apply
there. A naive "darken until passing" search returns no solution for
the dark theme at all.

#### Verified source facts (F4-T6)

- `client/src/styles/global.css:22` — `--text-tertiary: #6A6C80` (was `#6B7280`).
  `--text-3` at `:80` is an alias of it.
- `client/src/styles/global.css:25` — `--success: #1F754D` (was `#1F7A4D`).
- `client/src/styles/global.css:26` — `--warning: #9D541B` (was `#A8651B`).
- `client/src/styles/global.css:130` — `--accent-ai: #9A5538` (was `#B8863B`);
  `--accent-ai-hover` `:80442D`; `--accent-ai-soft` / `--accent-ai-subtle`
  re-based on `rgba(154, 85, 56, …)`.
- `client/src/styles/global.css:145-151` — the four chip tints, each re-based
  on the corrected colour.
- `client/src/styles/global.css:191` — `--text-tertiary: #7D8F92` (was `#7A8190`).
- `client/src/styles/global.css:2178` — `.status-pill.processing` and
  `:3599` `.pool-badge--exam` carried hardcoded `rgba(184, 134, 59, …)` literals
  of the old amber paired with `var(--warning)` text; both re-based on
  `rgba(157, 84, 27, …)`.
- `client/src/styles/global.css:13` — `--accent: #3D4E6B` is a **different
  token** from `--accent-ai`. The task named "the amber accent" among the
  tokens to correct and "the accent token" among the ones to leave alone;
  those are the amber AI axis and the indigo-slate brand primary
  respectively. `--accent` was left untouched.
- The dark theme's `--bg` is `#0E1014` and its `--surface` is `#181B21`
  (`client/src/styles/global.css:173,174`) — different surfaces from the
  light theme's, which matters when solving for a passing value.

#### The measured before and after

| Pair | Theme | Before | After |
|---|---|---|---|
| `--evidence-paraphrase` on its own tint | light | 2.74:1 | **4.60:1** |
| `--evidence-secondary` on its own tint | light | 3.82:1 | **4.61:1** |
| `--evidence-synthesis` on its own tint | light | 4.16:1 | **4.60:1** |
| `--evidence-direct` on its own tint | light | 4.35:1 | **4.62:1** |
| `--text-tertiary` on `--surface-secondary` | light | 4.32:1 | **4.61:1** |
| `--text-tertiary` on `--surface-secondary` | dark | 3.98:1 | **4.60:1** |

The four chips in the dark theme already passed and were left alone.

#### The correction is a coupled system

The corrected values were not chosen one at a time. Changing a chip's
text colour **without** changing its tint changes the ratio, because
the tint is derived from the same colour: a darker text on the old
amber tint measures 4.78:1 (passes), while the darker text on the
*tint re-based on the new colour* measures 4.24:1 (fails). The values
and their tints were solved together, against the tint each colour
actually produces.

The correction was then checked against **every** surface each token
is used on, not only the pairing that was optimised for. The four
chips, `--accent-ai`, `--warning`, `--success`, `--text-tertiary`,
`--text-secondary`, `--text-primary`, `--accent` and `--danger` now
measure at least 4.5:1 on every surface in both themes — 50 pairings,
all passing. `scripts/contrast-report.js` reports the full matrix and
exits non-zero if any pairing fails.

#### Test seams (F4-T6)

- `tests/client/contrast.test.ts` — 13 tests. The colour maths
  (`parseColor`, `luminance`, `contrastRatio`, `composite`), the two
  theme readers, and the assertions on every pair.
- `scripts/contrast-report.js` — the reporting tool. The assertions
  live in the test; the script computes the same ratios and prints
  them.

#### A test that could not detect its defect (F4-T6)

Two of the twelve mutations were **NOT DETECTED** on the first run,
and both were holes in the test rather than in the correction:

1. **The accent's value was not pinned.** The test asserted that
   `--accent` *passes*, which it does — but on a light surface,
   **darkening** a colour *raises* its contrast. A second "fix" that
   made `--accent` darker would pass every ratio check while changing
   a brand colour nobody asked to change. "Left alone" has to mean
   left alone, not merely "still passing". The test now pins
   `--accent`'s exact value in both themes.

2. **The mutation was wrong, not the test.** The first attempt at
   mutation B replaced the paraphrase chip's background with the
   *green* tint. That raised the ratio (4.59:1) and so passed — a
   mutation that passes proves nothing about the defect. The mutation
   now uses a neutral tint, which is what a chip would have if its
   tint were not derived from its own colour, and which drops the
   ratio to 4.20:1.

A third mutation was wrong in the opposite direction: mutation H
darkened the **dark** theme's muted token, which is the right
*direction* of change only in the light theme. That one was kept, and
it is now a test of the rule that the dark theme's fix is to lighten.

#### Mutation checks (F4-T6)

`bash scripts/f4t6-mutations.sh` — twelve mutations, **all detected**:

| # | Mutation | Outcome |
|---|---|---|
| A | the amber accent reverted | DETECTED |
| B | the paraphrase chip's background replaced with a neutral tint | DETECTED |
| C | the warning token reverted | DETECTED |
| D | the synthesis colour reverted | DETECTED |
| E | the success token reverted | DETECTED |
| F | the light low-emphasis token reverted | DETECTED |
| G | the dark low-emphasis token reverted | DETECTED |
| H | the dark low-emphasis token darkened instead of lightened | DETECTED |
| I | the accent token darkened (it was to be left alone) | DETECTED |
| I2 | the accent token lightened below the threshold | DETECTED |
| J | the dark theme's secondary surface replaced | DETECTED |
| K | the light low-emphasis token removed | DETECTED |

**Every change is a custom property value or a `rgba()` literal
inside a background.** No selector, no media query and no `@media`
block was touched, so the mobile-hide lock documented in `PUKU.md`
cannot have regressed. `git diff client/src/styles/global.css` was
read line by line to confirm this.

#### A note on the stylesheet's own comments

The correction is recorded in the stylesheet beside each token, with
the measured before and after. The stylesheet is the only place a
reader will look when they wonder why the amber is brown, and a
comment that names the measurement is worth more than one that says
"improved contrast".

---

### F4-T7 — the upload control is reachable, and the settings page offers what it can complete

**The defect.** Two controls in the interface that a keyboard user
could not use, and two settings rows that asked for something the
application could not do.

1. **The upload drop zone** (`client/src/components/upload/UploadModal.tsx`)
   was a `<div>` carrying an `onClick`. A `div` is not focusable, does
   not appear in the tab order, and does not respond to Enter or Space.
   The file input it triggered was `display: none`, which removes an
   element from the accessibility tree and the tab order entirely. So
   there was **no route** to the file picker for a keyboard user — not
   a bad one, none.

2. **The settings page's "Change password (local)" row**
   (`client/src/pages/SettingsPage.tsx`) collected a current password
   and a new password and had **no way to submit them**: no button, no
   form, and no `api` method for it. The values were written into local
   state (`setP`) and read back only by the two inputs' `value`
   attributes. A user who typed a password there had every reason to
   believe it had been changed.

3. **The "Two-factor authentication" row** read *"Disabled (local-first
   single user)"*. It described an action the application does not
   perform and offered nothing to do.

#### Verified source facts (F4-T7)

- `client/src/components/upload/UploadModal.tsx` — the drop zone is now
  a `<button type="button">`; the file input is a **sibling**, not a
  child.
- `client/src/pages/SettingsPage.tsx` — the password row and the
  two-factor row are gone, along with the `p`/`setP` state that only
  they read.

**The picker must not be nested inside the button.** A `<button>`'s
content model forbids interactive descendants, and a nested file input
re-triggers the button's own click handler — opening the picker twice.
The picker is therefore a sibling of the button, and the button's
`onClick` reaches it by id.

**The picker is visually hidden, not `display: none`.** `display: none`
removes the element from the accessibility tree; the visually-hidden
technique — clipped to a single pixel — keeps it reachable by the
keyboard and by assistive technology while the drop zone remains the
visible affordance.

**The button carries the UA reset.** A `<button>` inherits the user
agent's button styling; the drop zone resets `background`, `color` and
`font` so it looks like the card it replaced.

#### Test seams (F4-T7)

- `tests/client/upload.test.tsx` — 9 tests: the drop zone is a
  `<button>`, it receives keyboard focus, Enter opens the picker,
  Space opens the picker, a pointer click still opens it, the picker
  stays in the accessibility tree, the picker is not nested inside the
  button, and a dropped file still uploads.
- `tests/client/settings.test.tsx` — 6 tests: no password input, no
  two-factor row, no mention of either, the name field still has a
  Save button that calls the API, the other sections are still there,
  and the dead state is gone from the source.

#### A test artifact that looked like a defect (F4-T7)

The first run of the upload test failed to see Enter activate the
button. The cause was **not** the product: the `<Modal>` primitive
moves focus to its first focusable element on mount, in a
`setTimeout(…, 0)`. The test focused the drop zone before that timeout
fired, and the timeout then stole the focus — so the keystroke went to
the modal's close button.

This was diagnosed by bisection: a plain button activated on Enter; a
button in a portal activated; a button under a `stopPropagation`
backdrop activated; a button inside the `<Modal>` did **not**. The
difference was the mount effect.

In a browser the timeout fires long before the user can tab, so this
is a test artifact. The test now waits for the modal to settle before
touching it.

#### Mutation checks (F4-T7)

`bash scripts/f4t7-mutations.sh` — nine mutations, **all detected**:

| # | Mutation | Outcome |
|---|---|---|
| A | the drop zone reverted to a `div` | DETECTED |
| B | the drop zone is a `div` with `role="button"` and `tabIndex` | DETECTED |
| C | the drop zone no longer opens the picker | DETECTED |
| D | the picker hidden with `display: none` | DETECTED |
| E | the picker nested inside the button | DETECTED |
| F | the password row restored | DETECTED |
| G | the two-factor row restored | DETECTED |
| H | a password input restored under a different label | DETECTED |
| I | the dead password state restored | DETECTED |

Mutation B is the important one. A `div` with `role="button"` and
`tabIndex={0}` is focusable and announced as a button, but it does
**not** activate on Enter or Space, because that behaviour belongs to
the element and not the role. A test that only checked the tag name
would have passed it.

**A lesson about the mutation script.** The first run of mutations A
and B reported "NOT DETECTED" when the truth was "SETUP FAILED": the
closing-tag replacement's anchor did not match, and the helper
restored the tree — after which `check` ran against the *unmutated*
file and correctly reported that the suite passed. A mutation script
that restores the tree on a failed anchor and then reports the result
can record a false pass.

Two things changed. The helper now reports SETUP FAILED and the caller
does not run the check; and `check` now classifies a **transform
failure** as INVALID rather than DETECTED, because a mutation that
does not compile means the tests never ran. Both were silent sources
of a false verdict.

---

### F4-T8 — the tab set is operable from the keyboard, and the focus trap is one copy

**The defect.** Two problems, one visible and one structural.

1. **The tab set could not be moved along.** `client/src/components/ui/Tabs.tsx`
   rendered a row of `<button role="tab" aria-selected>` with a click
   handler and nothing else. A keyboard user could reach the tab set
   and could select a tab with Enter or Space, but every tab was its
   own **Tab stop** — a set of eight tabs was eight stops before the
   panel — and there was no way to move *along* the set with the arrow
   keys. The WAI-ARIA tabs pattern asks for exactly that: the arrow
   keys move between tabs, and the focused tab becomes the selected
   one.

   Seven pages use this primitive (`SettingsPage`, `SignInPage`,
   `PracticePage`, `AdminPage`, `StudentDetailPage`, `SortBar`,
   `PoolSelector`), so the defect was in every tab set in the
   application.

2. **The focus trap was implemented twice.** `client/src/components/ui/Modal.tsx`
   carried a complete second copy of `useFocusTrap` — the hook that
   already ships beside it and that `BellDropdown` uses. Two copies of
   a focus trap is two copies of the behaviour, and they had already
   drifted: the copy in the modal excluded `[tabindex]` elements from
   the *initial* focus target while including them in the *Tab
   cycling*, and the hook used one list for both.

#### Verified source facts (F4-T8)

- `client/src/components/ui/Tabs.tsx` — the tablist carries
  `onKeyDown`; each button carries `data-value` so the handler can
  find it without a ref per button (the tab values need not be valid
  CSS identifiers).
- `client/src/components/ui/Modal.tsx` — `useFocusTrap(dialogRef, open,
  { onEscape: onClose, lockScroll: true })`. The local `useEffect`,
  the `previouslyFocusedRef`, and the local `querySelectorAll` are
  gone.
- `client/src/components/ui/useFocusTrap.ts` — the hook now has **two**
  effects: an *activation* effect (capture the return-focus target,
  move focus inside, lock the scroll, restore on close) whose
  dependencies are the activation, and a *key-handler* effect (Tab
  cycling, Escape) that reads the handler through a ref.

**The keys.** Right/Down → the next tab; Left/Up → the previous one;
Home → the first; End → the last. Disabled tabs are skipped, so the
offset is measured in *enabled* tabs. The movement wraps, so the set is
a cycle rather than a dead end at either end. The arrow keys call
`preventDefault()`, so they do not also scroll the page.

**The walk starts from the focused tab, not from the selection.** The
two are usually the same — the pattern asks for the focused tab to
become the selected one — but they are not the same when the tab set
is reached by Tab and the user then acts on a different tab. Moving
from where the user is looking is what the pattern specifies; moving
from the selection would make the keys act on a tab the user is not
on.

**One focusable list.** The trap's Tab cycling and its initial focus
now use the same selector, so a dialog whose first control carries a
`tabindex` receives focus when it opens rather than being cycled
through but skipped.

#### The re-run hazard the consolidation exposed (F4-T8)

The modal's old copy depended on `[open, onClose]`, and the hook
depended on `[active, onEscape, …]`. Both tore the trap down and
restarted it whenever the caller's `onClose` changed identity — which
is what an inline arrow function produces on **every** render.

A restart is not harmless. The cleanup restores focus to whatever was
focused at that moment, and the restart moves focus to the first
focusable. So a parent that re-rendered while a dialog was open threw
the user's focus back to the top of the dialog, mid-interaction.

The hook now reads the escape handler through a ref, so a new identity
does not tear the effect down, and the activation lifecycle is split
from the key-handler lifecycle.

#### Test seams (F4-T8)

`tests/client/tabs.test.tsx` — 15 tests:

| Test | What it pins |
|---|---|
| the right arrow moves to the next tab, and selects it | the move and the selection |
| focuses the tab it moves to | the move and the focus |
| moves to the previous tab with the left arrow | the backwards move |
| moves with the down and up arrows too | the vertical arrows |
| moves to the first tab with Home and the last with End | the edges |
| skips a disabled tab | a disabled tab is not a stop and not a selection |
| wraps around at the ends | the set is a cycle |
| does not move the page when an arrow key is pressed | the key is consumed |
| leaves other keys alone | no stray selection |
| still selects a tab on a click | the pointer path is untouched |
| shows a visible focus indicator on a keyboard-focused tab | the `:focus-visible` rule exists and the tab carries `focus-ring` |
| the modal focus trap is the shared hook, not a second copy | the source has no second copy |
| traps Tab inside the dialog and restores focus on close | the trap's behaviour survives the consolidation |
| does not yank the focus back when the parent re-renders | the re-run hazard |
| closes on Escape | Escape still closes |

#### Mutation checks (F4-T8)

`bash scripts/f4t8-mutations.sh` — twelve mutations, **all detected**:

| # | Mutation | Outcome |
|---|---|---|
| A | the tab set has no key handler | DETECTED |
| B | the key handler does nothing | DETECTED |
| C | the move selects without focusing | DETECTED |
| D | the move focuses without selecting | DETECTED |
| E | the disabled tabs are not skipped | DETECTED |
| F | the movement does not wrap around | DETECTED |
| G | Home and End do nothing | DETECTED |
| H | the arrow keys are not consumed | DETECTED |
| I | the modal carries its own focus trap again | DETECTED |
| J | the trap's activation effect depends on the escape handler's identity | DETECTED |
| K | the Tab cycle does not wrap | DETECTED |
| L | Escape no longer closes the dialog | DETECTED |

**A test that could not detect its defect.** Mutation J was **NOT
DETECTED** on its first run. The mutation made the hook's *key-handler*
effect depend on `onEscape` — but that effect only reads the handler
and installs a listener; it does not move focus. The hazard lives in
the *activation* effect, which does. So the mutation did not reproduce
the defect, and a test that passed against it was telling the truth.

The fix was twofold. The mutation was corrected to add `onEscape` to
the activation effect's dependencies — the shape the hazard actually
had. And the test was corrected to exercise the hazard: it re-renders
the tree **while the dialog stays open**, and asserts the focus is
still on the control the user put it on. The earlier version of the
test closed the dialog as part of the re-render, so it could not tell
the two behaviours apart.

**A lesson about the mutation scripts (second).** A mutation must
reproduce the *defect*, not merely touch the code near it. The first
version of mutation J touched the effect that happened to mention
`onEscape`, which was not the effect whose behaviour was wrong. The
script said "NOT DETECTED" and was right to: the test was not wrong,
the mutation was.

---

### F4-T9 — the PDF engine is behind a lazy boundary

**The defect.** `pdfjs-dist` is the largest dependency in the client,
and it was reached through a static import chain —
`ChatPage`/`ResourcesPage` → `ResourceViewer` → `PDFViewer` →
`pdfjs-dist`. Every page load downloaded and parsed the whole PDF
engine, whether or not the user ever opened a document.

#### The measurement (F4-T9)

| | Before | After |
|---|---|---|
| initial chunk | 817.88 kB (238.10 kB gzip) | **449.52 kB (128.44 kB gzip)** |
| PDF engine | inlined in the initial chunk | its own 367.48 kB chunk |

A 368 kB reduction — 110 kB of it gzipped — on the first page load.

#### Verified source facts (F4-T9)

- `client/src/components/viewer/ResourceViewer.tsx` — `PDFViewer` is
  reached through `lazy(() => import('./PDFViewer'))` and rendered
  inside a `<Suspense>` whose fallback is the route's own
  `<Skeleton>`.
- The three other viewers — video, YouTube, text — are unchanged and
  still imported statically.

**The boundary is inside the viewer, not at the page.** Both pages
render `<ResourceViewer>` unconditionally, with `open={!!resource}`.
A lazy boundary at the page would therefore still fetch the engine on
every page load, because the component is always mounted. The
library has to be behind the boundary *inside* the viewer for it to
be fetched only when a document is actually opened.

**The boundary is on the PDF viewer, not on the whole viewer.** The
other three viewers are light, and they are what a user most often
opens. Making them lazy too would add a spinner to the common case
to save bytes in the rare one.

#### Test seams (F4-T9)

`tests/client/bundle.test.tsx` — 7 tests. The first five **build the
client** (`npm run build:client`) and inspect the real output; the
last two mount the viewer and check the behaviour.

| Test | What it pins |
|---|---|
| builds | the build produced output |
| does not put the PDF engine in the initial chunk | the primary assertion |
| puts the PDF engine in a chunk of its own | the engine is somewhere |
| does not statically reference the PDF chunk from the initial chunk | the reference is a dynamic import, and the chunk is reachable |
| is materially smaller than the pre-fix initial chunk | the size guard |
| loads the viewer and displays the document | the feature still works |
| does not request the PDF engine for a resource that is not a document | the boundary is narrow |

#### The build mode matters (F4-T9)

The test builds the client itself, so it cannot pass against a stale
`dist/`. The build must be a **production** build, and the test sets
`NODE_ENV=production` explicitly, because Vite honours an inherited
`NODE_ENV` and the test runner sets it to `test` — which bundles
React's *development* build. That initial chunk is **903.88 kB**
against the production build's **449.52 kB**.

The marker assertions are the same either way; only the size one is
build-mode-dependent. A size assertion made against a
`NODE_ENV=test` build is measuring a different artifact.

#### jsdom does not implement the blob URL API (F4-T9)

`URL.createObjectURL` and `URL.revokeObjectURL` are not in jsdom. The
video viewer calls both, so the second behavioural test failed with
`TypeError: URL.revokeObjectURL is not a function` — a jsdom gap,
not a defect. Both are now stubbed in `tests/client/setup.ts`, next
to the existing `matchMedia` and `scrollIntoView` stubs.

#### Mutation checks (F4-T9)

`bash scripts/f4t9-mutations.sh` — seven mutations, **all detected**:

| # | Mutation | Outcome |
|---|---|---|
| A | the PDF viewer is imported statically again | DETECTED |
| B | the lazy boundary has no loading state | DETECTED |
| C | the PDF viewer dropped from the build | DETECTED |
| D | the size guard alone, with the marker test removed | DETECTED |
| E | the initial chunk allowed to contain the engine | DETECTED |
| F | the engine is nowhere, and nothing else notices | DETECTED |
| G | the build runs without `NODE_ENV=production` | DETECTED |

**Two mutations that could not detect their defect.** The first
version of mutation D raised the size threshold and changed no
artifact — with the build unchanged, nothing can fail. The first
version of mutation F weakened an assertion and changed no artifact —
the same problem. A mutation that only touches a *test* tests the
test, not the fix.

Both were rewritten to change the **artifact** as well: D reverts the
lazy import (so the chunk really does regress) *and* removes the
marker test, leaving the size guard as the only thing that can catch
it; F removes the PDF viewer from the build *and* removes the marker
and behavioural tests, leaving "the engine is in a chunk of its own"
as the only thing that can catch it.

**A lesson about the mutation scripts (third).** The first run of the
F4-T9 script **left the tree mutated**: three of the mutations edited
`tests/client/bundle.test.tsx`, and the script's `restore` only
covered the source file. The next run then started from a mutated
tree and its results were meaningless.

The script now backs up and restores the test file as well, and it
**proves** it restored the tree — a `cmp` check runs before the
backups are removed, and the script exits non-zero if it failed. The
same guard exists in the F3 scripts. The rule generalises: **a
mutation script must leave the tree exactly as it found it, and must
prove that it did.**

---

### F4-T10 — one mechanism owns the unread announcement count

**The defect.** Two components each owned a copy of the count and each
polled for it:

| Component | What it did |
|---|---|
| `client/src/components/sidebar/Sidebar.tsx` | fetched `api.announcements.unreadCount()` on a 30-second timer |
| `client/src/components/common/Bell.tsx` | fetched the **same** endpoint on the **same** 30-second timer, **and** opened its own SSE stream to `/api/notifications/stream` |

So the count was requested twice per interval, and the SSE stream was a
second, independent path to the same number. Two copies of one number
are two things that can disagree: the bell and the sidebar's Inbox row
could show different counts, and each request was a separate query the
server had to answer.

#### Verified source facts (F4-T10)

- `client/src/context/NotificationContext.tsx` — **new**. It owns the
  count, the event stream, and the stream's connection state.
- `client/src/components/common/Bell.tsx` — reads the count from the
  context. Its own `EventSource`, its own timer and its own fetch are
  gone.
- `client/src/components/sidebar/Sidebar.tsx` — reads the count from
  the context. Its polling effect and its `unreadCount` state are
  gone.
- `client/src/App.tsx` — `<NotificationProvider>` wraps `AppInner`, so
  it is above both readers (the sidebar in the shell, the bell in the
  mobile top bar).

**The timer runs only while the stream is down.** The stream is the
fast path: the server pushes an `announcement` event the moment one is
posted, and the count is refreshed when it arrives. Polling while the
stream is connected is a second mechanism doing the same job — the
thing this task exists to remove. When the stream drops, the timer
takes over so the badge goes stale gracefully rather than freezing.

**The connection state is tracked from two events.** The browser fires
`open` for the HTTP response; the server sends a `ready` event
(`server/routes/notifications.ts:33`). Either one establishes that the
stream is up, so both are handled — and `error` clears the state, which
starts the timer.

**One request at a time.** The refresh refuses to start while another
is in flight: two overlapping requests could resolve out of order and
leave the badge showing the older number.

#### Test seams (F4-T10)

`tests/client/announcements.test.tsx` — 10 tests. A `FakeEventSource`
stands in for the browser's, so the test decides when the connection
opens, when it fails, and when the server pushes an event.

| Test | What it pins |
|---|---|
| is read once, not once per reader | one request, two readers |
| gives both readers the same number | the two copies cannot disagree |
| is not requested on a timer while the stream is connected | the timer is off while the stream is up |
| is requested on a timer while the stream is disconnected | the timer takes over |
| stops the timer when the stream comes back | no leftover timer |
| is refreshed when the server pushes an announcement | the fast path |
| is refreshed when the Inbox page asks for it | the `trustcal:refresh-unread` event |
| opens exactly one stream | one stream, not two |
| carry no timer of their own | the readers own no mechanism |
| both read the count from the context | the readers read, they do not fetch |

#### Mutation checks (F4-T10)

`bash scripts/f4t10-mutations.sh` — ten mutations, **all detected**:

| # | Mutation | Outcome |
|---|---|---|
| A | the timer runs while the stream is connected | DETECTED |
| B | the timer never runs | DETECTED |
| C | the stream's connection state is not tracked | DETECTED |
| D | the bell polls for the count again | DETECTED |
| E | the sidebar polls for the count again | DETECTED |
| F | the readers get different numbers | DETECTED |
| G | the count is fetched twice per refresh | DETECTED |
| H | the stream pushes no refresh | DETECTED |
| I | the Inbox page's refresh event is ignored | DETECTED |
| J | the context opens two streams | DETECTED |

**A mutation that could not detect its defect.** Mutation C first
removed only the `open` listener. It was **NOT DETECTED** — because
the context also handles the server's `ready` event, and that listener
alone was enough to establish the connection state. The mutation
therefore did not reproduce the defect; the implementation was
redundant, not wrong.

The mutation was corrected to remove **both** listeners, which is the
shape the defect actually has: a context that opens a stream and does
not listen to it does not know whether the stream is up.

**A shell quoting trap.** The corrected anchor contains backticks (the
comment above the `ready` listener quotes the event names). In a
double-quoted bash string those are command substitutions — the script
printed `ready: command not found` and the anchor did not match. The
backticks are escaped.

---

### F4-T11 — the session lookup issues a fixed number of queries

**The defect.** The three session routes built the cohort list the same
way:

```ts
const cohorts = await listCohortsForUser(user.id);
const cohortRoles = await Promise.all(
  cohorts.map(async (c) => {
    const m = await getMember(c.id, user.id);   // one query per cohort
    return { ...c, member_role: m?.role ?? 'student' };
  })
);
```

`listCohortsForUser` **already joined** `cohort_members` — the
membership row is what the join is *on* — but it selected only the
cohort columns, so the role had to be fetched again, once per cohort.

| User | Queries the session lookup issued |
|---|---|
| in one cohort | 2 |
| in three cohorts | 4 |

`GET /api/auth/whoami` is the route the client calls on every page
load, so this count ran constantly, for every signed-in user, forever.

#### Verified source facts (F4-T11)

- `server/cohorts/repository.ts:28` — `listCohortsForUser` joins
  `cohort_members m ON m.cohort_id = c.id` and selects the cohort
  columns only.
- `server/cohorts/repository.ts:50` — `getMember(cohortId, userId)` is
  a separate statement: `SELECT cohort_id, user_id, role, joined_at FROM
  cohort_members WHERE cohort_id = $1 AND user_id = $2`.
- `server/routes/auth.ts` — four call sites, all the same shape:
  - `:77` (dev `POST /sign-in`) — fetched the cohorts, then **forced**
    every role to `'student'`.
  - `:116` (`POST /login`), `:160` (`POST /sign-up`), `:214`
    (`GET /whoami`) — fetched the cohorts, then looked each membership
    up.
- `shared/types.ts:775` — the wire contract is
  `cohorts: Array<Cohort & { member_role: CohortMemberRole }>`.
- `server/middleware/auth.ts:51` and `:75` also call `getMember`, but
  one cohort at a time for one cohort — not an N+1. They are unchanged.

**The fix reads the role from the join it already makes.**
`listCohortsWithRolesForUser` selects `m.role` alongside the cohort
columns. The join was there; the projection was the only thing missing.

**The shape is unchanged.** The same cohort columns, in the same order
(`ORDER BY c.name ASC`), with the role attached as `member_role`. A
membership row always exists for a joined cohort, so the role is never
absent; `'student'` remains the fallback for a row that somehow carries
no role.

**The dev `sign-in` route no longer forces the role.** It used to
hard-code `member_role: 'student'` for every cohort regardless of the
membership. It now reports the membership's role, like the other three.

#### Test seams (F4-T11)

`tests/reliability.sessionLookup.test.ts` — 12 tests, driving the real
application over HTTP with the SQL answered from in-memory rows.

| Test | What it pins |
|---|---|
| a user in three cohorts costs the same as a user in one | the count does not grow with the membership graph |
| the session lookup issues exactly one query | the count is a small constant, not merely "smaller" |
| the per-cohort membership lookup is not issued at all | the lookup is not merely moved |
| the statement reads the role from the join it already makes | the role comes from the join, not from elsewhere |
| the response carries each cohort and its membership role | the shape, including the per-cohort role |
| the cohorts stay ordered by name | the ordering is unchanged |
| a user in one cohort gets that cohort with its role | the single-cohort case |
| the role is not a constant | a "fix" that hard-codes `'student'` is caught |
| the login route issues one cohort query | the same count on `POST /login` |
| the login route returns the same shape as the session route | the same shape on `POST /login` |
| the sign-up route issues one cohort query | the same count on `POST /sign-up` |
| the dev sign-in route issues one cohort query | the same count on `POST /sign-in` |

**The password is not stubbed out.** The login test computes a real
hash with the shipped `hashPassword` and feeds it to the harness, so the
verification that runs is the real scrypt comparison.

#### A pre-existing hole the task exposed (F4-T11)

Four test files answered the session route's cohort lookup with a rule
matching `/FROM cohort_members/i`:

```
tests/security.origin.test.ts:63
tests/security.ssrf.test.ts:601
tests/security.rateLimit.test.ts:76
tests/security.uploads.test.ts:291
```

That rule **never matched**. The statement says `JOIN cohort_members m
ON …`, not `FROM cohort_members`. So the lookup matched no rule, the
harness threw, and the route answered **500** — in every test that
called `whoami`.

Nothing failed, because the only assertion was:

```ts
assertStrict.notEqual(res.status, 403);
```

"Not refused" is not "succeeded". A 500 satisfies it. The route had
been broken in the test harness the whole time and no assertion looked
at it.

Confirmed against the pre-change tree: `git stash` + the origin test
reproduces the same `No query rule matched` error. This was **not**
introduced by F4-T11.

Both halves are fixed: the four stubs now answer the **joined**
statement, and the origin test asserts `status === 200` rather than
merely `not 403`.

#### Mutation checks (F4-T11)

`bash scripts/f4t11-mutations.sh` — eight mutations, **all detected**:

| # | Mutation | Outcome |
|---|---|---|
| A | the route looks each membership up on its own | DETECTED |
| B | the repository looks each membership up on its own | DETECTED |
| C | the joined statement stops selecting the role | DETECTED |
| D | the role is a constant | DETECTED |
| E | the login route looks each membership up on its own | DETECTED |
| F | the joined statement loses the membership join | DETECTED |
| G | the sign-up route looks each membership up on its own | DETECTED |
| H | the dev sign-in route looks each membership up on its own | DETECTED |

#### Three defects in the mutation script, found and fixed

**1. The mutations did not compile.** E, G and H reintroduced
`listCohortsForUser` and `getMember` at their call sites, but the
import line had already been narrowed to
`import { listCohortsWithRolesForUser } from '../cohorts/repository';`.
TypeScript rejected the mutation, the tests never ran, and the script
correctly reported **INVALID** — but an INVALID mutation proves
nothing. Each of them now installs the import it needs through a
shared `add_legacy_import` helper.

**2. Mutation F hit the wrong copy of the statement.** The anchor was

```
FROM cohorts c
JOIN cohort_members m ON m.cohort_id = c.id
WHERE m.user_id = $1
ORDER BY c.name ASC
```

which appears **twice** — in `listCohortsForUser` and in
`listCohortsWithRolesForUser`. The replacement is byte-exact and
replaces the **first** occurrence, so mutation F modified
`listCohortsForUser`, which the session route does not call. The
mutation changed nothing the test could see, and reported **NOT
DETECTED** — a false report about a mutation that never touched the
defect.

The anchor now includes the `m.role` projection, which only
`listCohortsWithRolesForUser` has. Mutation F is now DETECTED.

**3. The sign-up test could not see the defect.** The sign-up route
creates a brand-new user, and the fixture's new user was in **no
cohort**. A per-cohort lookup over an empty list issues **zero** extra
queries, so the count could not grow and the test passed against the
defective route. The new user is now invited to two cohorts, and the
test asserts both the cohort count and the query count.

#### A test that could not detect its defect (F4-T11)

The first version of the suite exercised `GET /api/auth/whoami` only.
Mutations E, G and H — the per-cohort lookup restored on the login,
sign-up and dev sign-in routes — were **NOT DETECTED**. The defect was
in all three session routes, and a count test that exercised only one
of them let the other two keep the N+1.

The suite now drives all four routes. The login test computes a real
scrypt hash with the shipped `hashPassword`, so the verification that
runs is the real one.

#### A note on what this task does *not* prove

It does not prove the query is fast in production. The harness answers
from memory; a real `EXPLAIN` against real data is a different check,
and the statement's cost depends on the indexes on `cohort_members`. It
proves the count is bounded and the shape is unchanged — not that the
database is quick.

---

### F4-T14 — the YouTube video id is held to a shape

**The defect.** `POST /api/resources/youtube` stored whatever URL it was
given:

```ts
// server/routes/resources.ts — before
const r = await createResource({
  userId,
  name: 'YouTube resource',
  type: 'youtube',
  subject,
  source_url: url,          // whatever was submitted
  status: 'processing',
  guideline_region: regionParsed.region,
});
```

The stored value was later read back and the video id pulled out of it —
twice, on two sides:

```ts
// server/resources/ingest.ts — before
const u = new URL(videoUrl);
if (u.hostname.includes('youtube.com')) {
  id = u.searchParams.get('v');        // no constraint on the id
} else if (u.hostname === 'youtu.be') {
  id = u.pathname.slice(1).split('/')[0];
}
if (!id) return null;
// ...
await fetch(`https://www.youtube.com/watch?v=${id}`, { ... });
```

```ts
// client/src/components/viewer/YouTubeEmbed.tsx — before
const src = `https://www.youtube.com/embed/${videoId}?start=${start}&autoplay=1&rel=0`;
```

The id was **never constrained**, so `v=../../evil` put an
attacker-chosen path segment into the iframe's `src` and into the URL
the server opened. React escapes attribute values, so this was **not**
an attribute-breakout XSS — but the application was still building a
frame it had been told was a YouTube video, at a path the stored value
chose.

**There was no SSRF here, and the fix is not about SSRF.** The server
only ever fetched `www.youtube.com`, never the submitted host, so the
submitted URL could not redirect the fetch anywhere. F2-T6's
`fetchPublic` guard is on the *URL* ingestion path (`POST
/api/resources/url`), not this one. The gap is the **shape of the id**,
in the two places it is used.

The host check was also wrong in its own way: `hostname.includes(
'youtube.com')` is satisfied by `evil-youtube.com` and by
`youtube.com.evil.example`.

#### Verified source facts (F4-T14)

- `server/routes/resources.ts:297` — the route stored the submitted URL
  with no validation of the host or the id.
- `server/resources/ingest.ts:36` — `ingestYouTube` extracted only the
  video id and fetched from the hard-coded
  `https://www.youtube.com/watch?v=${id}`. The submitted host was never
  fetched, so there was no SSRF.
- `server/resources/ingest.ts:107` — the id was also interpolated into
  the timedtext URL: `…&v=${videoId}&fmt=json3`.
- `client/src/components/viewer/YouTubeEmbed.tsx:31` — the client calls
  `parseYouTubeId(r.source_url)`, so the **stored** value does reach the
  embed path. The audit's open question — *"Whether
  `client/src/components/viewer/YouTubeEmbed.tsx` interpolates
  `source_url` into an iframe `src` without host validation"* — is now
  answered: it did, and it does not any more.
- `client/src/components/viewer/YouTubeEmbed.tsx:81` — the old host
  check was `hostname.includes('youtube.com')`.

#### The fix (F4-T14)

One rule, in one place, used by both sides:

```ts
// shared/types.ts
export const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function isYouTubeVideoId(value: unknown): value is string {
  return typeof value === 'string' && YOUTUBE_ID_PATTERN.test(value);
}
```

YouTube's ids are exactly eleven characters from `[A-Za-z0-9_-]`, so the
rule accepts every real video and nothing else. The rule lives in
`shared/types.ts` because both sides already import runtime values from
there (`GUIDELINE_REGIONS`, `isGuidelineRegion`), and because the two
must not be able to disagree about what counts as an id.

Three places enforce it:

1. **`server/resources/ingest.ts`** — a new exported
   `parseYouTubeVideoId(url)` returns the id only when the host is
   genuinely YouTube *and* the id is well-formed. `ingestYouTube` uses
   it, so an id that is not well-formed never reaches a fetch URL.
2. **`server/routes/resources.ts`** — the route parses the id **before**
   `createResource`, so a submission that is not a YouTube video never
   becomes a stored row. The row stores the **canonical** watch URL
   (`https://www.youtube.com/watch?v=<id>`), not the submitted string, so
   the extra query parameters and the fragment do not ride along into
   the value the client later parses.
3. **`client/src/components/viewer/YouTubeEmbed.tsx`** —
   `parseYouTubeId` uses the same shared rule and an exact host match.
   A malformed id produces the existing *"This resource is not a
   YouTube video."* message and **no iframe at all**.

#### Test seams (F4-T14)

`tests/security.youtubeId.test.ts` — 23 tests.
`tests/client/youtubeId.test.tsx` — 13 tests.

| Test | What it pins |
|---|---|
| a URL with a malformed video id is refused (400) | the route's boundary |
| a refused URL creates no resource row | the row is not created and then rejected |
| a refused URL says why | the caller learns the submission was wrong |
| a URL that is not YouTube at all is refused | the host is checked |
| a host that merely contains youtube.com is refused | `evil-youtube.com` |
| a well-formed URL is accepted | the fix does not break real videos |
| the stored URL is the canonical watch URL | only the id is kept |
| a youtu.be URL is stored canonically too | the other URL shape |
| a short id is refused | the length is enforced |
| an id carrying a quote is refused | the character set is enforced |
| an id carrying a slash is refused | the character set is enforced |
| the parser accepts each real URL shape | watch, youtu.be, mobile |
| the parser refuses a malformed id | `../../evil`, a quote, a short id, an over-long id |
| the parser refuses a value that is not a URL | `new URL` throwing |
| the shared rule accepts the characters YouTube uses | `_` and `-` are legal |
| the shared rule refuses everything else | length, characters, non-strings |
| the client builds the embed URL from a well-formed id | the fix does not break real videos |
| the client renders no iframe for a malformed id | the client boundary, asserted on the **absence** of the iframe |
| the client refuses a host that contains youtube.com | `evil-youtube.com`, `youtube.com.evil.example` |

**The client's assertion is on the absence of the iframe**, not on the
presence of the message. A component that showed the message *and* the
iframe would pass a message-only assertion; asserting that no
`data-testid="youtube-embed"` element exists does not.

#### Two seams that had to be built (F4-T14)

**1. The background ingestion outlives the test.** The route creates the
row and *then* ingests, in the background. The harness's `restore()`
makes a late query throw loudly — which is right, because a query
reaching the real pool would fail for a reason unrelated to the test.
The suite therefore waits for the background chain to finish before the
harness closes, using the "no transcript" write as the sentinel. This
is the same pattern `tests/security.ssrf.test.ts` uses for the URL
route's background fetch.

**2. `globalThis.fetch` is the harness's own client.** The background
ingestion fetches the YouTube watch page and the timedtext endpoint.
A blanket stub of `globalThis.fetch` **also** intercepted the harness's
requests to the application under test, and every route test answered
`404 "not found"` — the stub, not the route. The first run of the suite
recorded ten failures that all said `404 !== 400`.

The stub now intercepts **only** the YouTube URLs and passes everything
else through to the real `fetch`. This is the general lesson: a global
seam is global, and a test that stubs one must know every other user
of it.

#### Mutation checks (F4-T14)

`bash scripts/f4t14-mutations.sh` — eight mutations, **all detected**:

| # | Mutation | Outcome |
|---|---|---|
| A | the shared rule accepts any string | DETECTED |
| B | the server's parser accepts any id | DETECTED |
| C | the client's parser accepts any id | DETECTED |
| D | the route stops checking the id | DETECTED |
| E | the route stores the submitted URL rather than the canonical one | DETECTED |
| F | the client's host check accepts any `youtube.com` host | DETECTED |
| G | the server's host check accepts any `youtube.com` host | DETECTED |
| H | the shared rule accepts an over-long id | DETECTED |

The script checks the tree with `cmp -s` after the last mutation and
reports `TREE CLEAN` for each of the four files it touches, so the run
proves it left the tree as it found it.

#### A note on what this task does *not* prove (F4-T14)

It does not prove that a YouTube video's **transcript** is safe. The
timedtext endpoint's response is parsed and stored as chunk text, and
that text is rendered as resource content — a different path, with its
own escaping rules, and out of scope here.

It also does not retroactively clean the database. Rows written before
this change may carry a malformed `source_url`. The **client** now
refuses to build an embed path from one, so those rows render as "not
a YouTube video" rather than as a frame at an attacker-chosen path —
but the stored value is still there. A migration that rewrites or
clears malformed `source_url` values would be the complete fix, and is
not part of this task.

---

### F4-T15 — the rows written before the change are brought into line

**Commit:** `31cf2c6`

#### Verified source facts (F4-T15)

Read from the source, not assumed:

- `db/migrations/001_init.sql:83` — the real table's default is
  `status TEXT NOT NULL DEFAULT 'uploading'`, and the allowed values are
  `('uploading','processing','ready','failed')`. The migration never
  promotes a row to `ready`; it only ever sets `failed`. A test that
  asserted `status === 'ready'` after the migration was asserting
  something the migration does not do.
- `scripts/migrate.ts:253-257` — the runner reads `db/migrations` with
  `readdirSync` and `.sort()`, and tracks what it has applied in
  `schema_migrations`. A new file in that directory is picked up with no
  change to the runner. `018_youtube_source_url.sql` sorts after
  `017_*` and before any `019_*`.
- `db/migrations/018_youtube_source_url.sql:98` — the clearing
  statement's guard is
  `source_url !~ '^https://www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}$'`,
  which is the *canonical* form. A row the migration has already
  canonicalised therefore does not match it and is left alone. That is
  what makes the migration idempotent.

#### The fix (F4-T15)

`db/migrations/018_youtube_source_url.sql` — three statements, in order.

1. **Canonicalise the `youtube.com` watch form.** The id is recovered
   with `regexp_match` and the URL is rewritten to
   `https://www.youtube.com/watch?v=<id>`. The pattern is anchored on
   both sides — `([A-Za-z0-9_-]{11})(?:[&#]|$)` — so a longer value
   cannot match a prefix of itself: the character after the id must be a
   query separator, a fragment, or the end of the string.
2. **Canonicalise the `youtu.be` form**, the same way.
3. **Clear the rows whose id is not well-formed.** The URL is set to
   `NULL`, the status to `failed`, and `error` to a reason that says
   what happened — but only if `error` is not already set
   (`COALESCE`), so an existing error is never overwritten.

The two shapes are handled differently on purpose. A row whose id is
recoverable keeps working: the resource is still playable, and the
extra material stops riding along into the value the client parses. A
row whose id is not recoverable cannot be turned into a working embed
without inventing a video, so only the *link* is dropped — the row
keeps its name, its extracted text and its transcript.

#### The test (`tests/reliability.youtubeMigration.test.ts`)

Nineteen tests, run against a **real PostgreSQL 18.4** — the binary
`@embedded-postgres/linux-x64` ships. The suite boots a cluster on port
55432, creates a fresh schema per test, and asserts on what the
database then holds.

**Two lessons are baked into the suite, both learned the hard way.**

*First: the emulator is not the database.* The first version of this
suite used `pg-mem`, an in-memory Postgres emulator, and it **passed
sixteen tests against a migration that had done nothing**. `pg-mem`
implements neither the `~` operator nor `regexp_match`, so the
migration's statements failed; the helper that ran them was `async` and
never awaited, so the throw became an unhandled rejection rather than a
test failure; and the assertions held against an untouched table. An
emulator that cannot run the statement cannot verify the statement.
`pg-mem` has been removed from the manifest.

*Second: the rows must exist before the migration runs.* The second
version applied the migration and then inserted the rows, so the
migration never saw them. The assertions still passed, because a row
that was never touched happens to look the same as a row that was
correctly left alone. The suite now seeds first and applies second,
and `withMigratedDb` enforces that order.

The suite **skips** when the Postgres binary is not available — on a
platform the package does not ship for, or when the binary cannot be
started. A skip is honest; a false pass is not.

#### Mutation checks (F4-T15)

`python3 scripts/f4t15-mutations.py` — ten mutations, **all detected**:

| # | Mutation | Outcome |
|---|---|---|
| A | the watch-form canonicalisation is removed | DETECTED |
| B | the `youtu.be` canonicalisation is removed | DETECTED |
| C | the id length constraint is loosened | DETECTED |
| D | the id character class allows a path separator | DETECTED |
| E | the clearing statement is disabled | DETECTED |
| F | the migration is not restricted to youtube resources | DETECTED |
| G | the canonicalisation writes a non-canonical URL | DETECTED |
| H | the clearing statement records no reason | DETECTED |
| I | the migration no longer applies | DETECTED |
| J | the `youtu.be` pattern accepts any host | DETECTED |

The mutations are written in Python rather than as `sed` scripts,
because the migration's statements contain `|`, `&` and `?` — every one
of which is special to a `sed` script — and because a shell-quoted
Python string adds a second layer of escaping on top of that. An
earlier attempt at this script did exactly that and reported four
mutations as `SETUP FAILED` for reasons that had nothing to do with the
migration.

The restore is **per mutation**, not per run, so a mutation that leaves
the file broken cannot poison the next one and a crash cannot leave a
corrupted migration in the tree. The script ends by requiring that the
file is byte-identical to its original and that it matches the index.

One mutation was **not** detected on the first run and was replaced:
dropping the `<>` guard that skips an already-canonical row. It leaves
the data identical — the row is rewritten to the value it already has —
so it is an *equivalent mutant* rather than a suite gap. It was
replaced with two mutations that do change behaviour: one that writes a
non-canonical URL, and one that makes the migration a syntax error.

#### A note on what this task does *not* prove (F4-T15)

The migration is verified against a Postgres that is not the deployed
one — it is PostgreSQL 18.4, and the project's production image is
Postgres 16. The statements used here (`regexp_match`, the `~`
operator, `UPDATE ... FROM`) are long-standing and behave the same in
both, but the suite is not proof of that.

It also does not prove that a YouTube video's **transcript** is safe.
The timedtext endpoint's response is parsed and stored as chunk text,
and that text is rendered as resource content — a different path, with
its own escaping rules, and out of scope here.

---

---

## Handoff notes

### Conventions established

- Server code uses semicolons and 2-space indent (CommonJS, `tsconfig.server.json`).
- Client code has no semicolons (`client/src`, Prettier defaults).
- Path aliases `@/*`, `@shared/*`, `@server/*`, `@db/*` — no cross-folder relative imports.
- `HttpError` carries `.status`; the error handler in `server/index.ts` maps it to the
  response code. Any other error becomes a 500.

### Commands

```bash
npm run typecheck                 # client + server + client tests
npm test                          # builds server, runs node --test on compiled output
npm run test:client               # the vitest client suite
npm run test:all                  # both suites
npx tsc --noEmit -p tsconfig.server.json
bash scripts/f3t6-mutations.sh    # reverts each F3-T6 behaviour and requires the suite to fail
bash scripts/f3t7-mutations.sh    # reverts each F3-T7 behaviour and requires the suite to fail
bash scripts/f3t13-mutations.sh   # reverts each F3-T13 behaviour and requires the suite to fail
bash scripts/f4t5-mutations.sh    # reverts each F4-T5 dead path and requires the suite to fail
bash scripts/f4t6-mutations.sh    # reverts each F4-T6 contrast fix and requires the suite to fail
bash scripts/f4t7-mutations.sh    # reverts each F4-T7 a11y fix and requires the suite to fail
bash scripts/f4t8-mutations.sh    # reverts each F4-T8 keyboard fix and requires the suite to fail
bash scripts/f4t9-mutations.sh    # reverts each F4-T9 lazy-boundary fix and requires the suite to fail
bash scripts/f4t10-mutations.sh   # reverts each F4-T10 count-source fix and requires the suite to fail
```

### A lesson about the mutation scripts

The F3-T3 mutation script **left a mutation applied** in the working
tree: `server/notifications/bus.ts` had `sub.cleanup()` replaced by a
`// MUTATION A` comment, and the file was committed in that state by
the next commit. The script's restore step had not run — most likely
because the session ended mid-run.

Two things changed so it cannot recur:

- Both scripts now **verify** that the target file is byte-identical to
  its pre-run state (`cmp -s`) and fail loudly if it is not.
- The scripts' temporary files moved from `/tmp` to `mktemp`, which
  respects `$TMPDIR`.

The broader rule for this project: **a mutation script must leave the
tree exactly as it found it, and must prove that it did.** A script that
mutates files in place without a verified restore is a script that
will eventually ship a defect.

### A lesson about staging

The F3-T3 commit staged only the files it had edited at the time, and
four files of its own work — the configuration, the shutdown module,
the chat route, and the shutdown tests — were left unstaged in the
tree. They were then carried, unstaged, through two further commits,
and one of them (`server/config.ts`) was the reason `npm run typecheck`
failed with an unrelated-looking error long after the task was closed.

**Before closing a task, `git status` must show no unstaged changes
from that task's work.** A commit is not the deliverable; a commit
that carries the whole task is.

### A lesson about the mutation scripts, second

F3-T9 found a defect in the mutation scripts themselves, and the
lesson is worth more than the fix.

The scripts passed their anchors to Python through the environment and
decoded them with `unicode_escape`. That decoding interprets bytes as
Latin-1 escape sequences, so a multi-byte UTF-8 character is decoded
as two separate characters. An anchor containing an em dash — which
F3-T9's anchors do, because they quote the compose file's comments —
became mojibake, matched nothing, and the script reported the mutation
as "NOT DETECTED" when the mutation had never been applied.

**A mutation script that cannot apply its mutation reports a false
result, and the false result points at the test suite rather than at
the script.** The suite was correct; the instrument was broken. That
is the worst direction for an instrument to fail in, because the
natural response is to weaken the assertions.

The fix writes the anchors to files and reads them back as bytes. The
same latent fault was in all four scripts — `f3t6`, `f3t7`, `f3t8`, and
`f3t9` — and only F3-T9's non-ASCII anchors ever triggered it. All
four now use the file-based form, and all four were re-run.

The general rule: **the instrument that verifies the tests needs its
own verification.** The mutation scripts are the project's most
valuable test asset precisely because they are automated, and an
automated check that fails silently is worth less than a manual one
that a person watches.

### A lesson about the mutation scripts, third

F4-T7 found a second defect in the mutation scripts themselves, of a
different kind.

The F4-T7 script's `replace_in` helper restored the tree when its
anchor did not match, and reported SETUP FAILED — but the *caller*
ignored that status and went on to run the check. The check then ran
against the **unmutated** file, the suite passed, and the script
recorded "NOT DETECTED".

The verdict was wrong in the direction that matters most: it pointed
at the test suite, which was correct, rather than at the script, which
was broken.

The fix has two parts. The helper now returns a status the caller
checks, and a failed anchor stops the mutation rather than continuing
to the check. And `check` now classifies a **transform failure** —
a JSX or TypeScript error — as INVALID rather than DETECTED, because a
mutation that does not compile means the tests never ran and the run
proves nothing.

The general rule extends the one above: **every path through a
mutation script must end in a verdict that is about the mutation.**
A path that ends in "the suite passed" without a mutation having been
applied is a false pass, and it is indistinguishable from a real one
in the output.
