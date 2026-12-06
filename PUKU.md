# PUKU.md

This file provides guidance to puku-cli when working with code in this repository.

## Stack

- TypeScript 5.7, Express 4, React 19, Vite 6
- Postgres 16 with pgvector (via `pgvector/pgvector` Docker image)
- A model runtime, chosen with `AI_BACKEND`: Ollama (the default, `qwen3:8b` chat, `moondream:latest` vision), LM Studio (OpenAI-compatible `/v1`), or the hosted Puku AI API (Anthropic-compatible `/v1/messages`, `x-api-key` auth, model `puku-ai-2.8`). Embeddings are **always local** — `EMBED_BACKEND` chooses `ollama` or `lmstudio` — because a vector is only comparable with vectors from the same model and no Puku embeddings endpoint is confirmed.
- `pdf-parse` for resource ingestion, `multer` for uploads, `pg` for DB, `uuid` for ids
- Hash-based client routing (hash routes like `/#/settings`, `/#/profile`)

## Two tsconfigs — match the file you're editing

| File | tsconfig.json | tsconfig.server.json |
|---|---|---|
| Client (`client/src/**`) | yes (noEmit, ESNext/Bundler) | — |
| Server (`server/**`) | — | yes (CommonJS, emits to `dist/server/`) |
| Shared (`shared/**`) | yes | yes |
| Scripts (`scripts/**`) | — | yes |
| Tests (`tests/**`) | — | yes |

When you run `tsc` directly, pick the right config — most package scripts already do.

- Client typecheck: `npx tsc --noEmit`
- Server typecheck: `npx tsc --noEmit -p tsconfig.server.json`
- Both: `npm run typecheck` (chains the two)

The server emits to `dist/server/` (note: server source is `server/`, but `scripts/` and `tests/` sit at repo root, so the compiled output lands at `dist/server/server/index.js`, `dist/server/scripts/migrate.js`, etc.). The `start` script is `node dist/server/server/index.js`.

## Path aliases — use them, don't bypass

Both tsconfigs and `vite.config.ts` define:

- `@/*` → `client/src/*`
- `@shared/*` → `shared/*`
- `@server/*` → `server/*`
- `@db/*` → `server/db/*`

Don't introduce cross-folder relative imports like `../../server/db/pool`. Vite resolves `@server/*` only via the two configs in `tsconfig.json` (Vite aliases in `vite.config.ts` only map `@` and `@shared`).

## Prereqs for `npm run dev`

1. **Postgres** — `docker compose up -d postgres` (image `pgvector/pgvector:pg16`, host port `5433` → container port `5432`, user/pass `postgres`/`postgres`, db `trustcal`).
2. **A model runtime** — Ollama (the default) on `localhost:11434` with `qwen3:8b` and `moondream:latest` pulled, **or** LM Studio with its local server started (Developer tab → **Start server**, or `lms server start`), **or** the hosted Puku AI API with `PUKU_AI_API_KEY` set. `AI_BACKEND` picks between them; the default embed model is blank → the server falls back to using the chat model's embeddings.
3. **Env** — copy `.env.example` to `.env` if missing. The example DB URL, `server/config.ts`, and `docker-compose.yml` all agree on host port **5433** — no change needed. The `DATABASE_URL` env var wins.

## Running the whole stack in containers

`docker compose up -d` brings up all three services — the database, the model runtime, and the application — from one command:

| Service | Host address | What it is |
|---|---|---|
| `app` | http://localhost:3060 | The application (server + built client) |
| `postgres` | `localhost:5433` | Postgres 16 with pgvector |
| `ollama` | http://localhost:11434 | The local model runtime |

The application waits for the database's health but **not** for the model runtime's: a degraded model runtime is a degraded application, not a stopped one. The uploaded files live on the named volume `trustcal_data`, so they survive an image rebuild.

Inside the container the services address each other by service name (`postgres:5432`, `ollama:11434`) — the ports in the table above are the *host* ports. `TRUSTCAL_COOKIE_SECRET` is read from the host's environment; without it the compose file supplies a development fallback, and a real deployment must set it.

## Command reference

| Goal | Command |
|---|---|
| Full dev (server + client) | `npm run dev` (then `npm run dev:client` in another shell, or rely on the static dist) |
| Server only (watch) | `npm run dev:server` |
| Client only | `npm run dev:client` (Vite at port 5173 by default; proxies `/api` to server) |
| Build server | `npm run build` (→ `dist/server/`) |
| Build client | `npm run build:client` (→ `client/dist/`) |
| Run migrations | `npm run db:migrate` |
| Seed | `npm run db:seed` |
| Reset DB | `npm run db:reset` |
| Back up the database | `npm run db:backup -- [path]` (no path → `data/backups/`; prints where it went) |
| Restore from a backup | `npm run db:restore -- <path>` (names the target before it writes) |
| Typecheck (both) | `npm run typecheck` |
| Tests | `npm run test` (builds server, runs `node --test dist/server/tests/*.test.js`) |
| Live tests (real API, real DB) | `npm run test:live` — **spends real quota**, see "The live test suite" below |

## The live test suite

`npm test` is hermetic: it stubs the SQL and the model runtime, so it
never spends a request against a real account's quota and never needs a
network. But a hermetic suite cannot tell you that the **deployment**
is correctly configured — only that the **client** is. A fake Puku
server that answers `200` to everything passes the hermetic suite
while the real deployment answers `401` to every chat request.

So there is a second suite that talks to the real thing.

```
npm run test:live
```

That is the only entry point. It builds the server, sets the gate, and
runs the live files. It is the only way to run them.

### The gate

The live files are **opt-in**, through `TRUSTCAL_LIVE_AI=1`:

- **Gate off** (the default, and what `npm test` does): the live files
  are **skipped**, not failed, and no network call is made. A
  developer without a key, a network or a quota must still be able to
  run `npm test` and have it pass.
- **Gate on, environment ready**: the live files run.
- **Gate on, environment NOT ready**: the live files **fail loudly**.
  A skip in that state would hide the exact misconfiguration the suite
  exists to catch — a deployment with no key, or one whose
  `AI_BACKEND` is not `puku`, would report "all green" while every real
  chat request failed with a `401`. So the gate is a *precondition*,
  not an assertion.

`scripts/test-live.js` is the runner. It sets `process.env` in Node and
spawns the child, rather than using `TRUSTCAL_LIVE_AI=1 cmd` — the
bash form does not work in PowerShell or `cmd.exe`, and this repository
is developed on Windows.

### What it asserts

Two layers, in two files:

| File | Layer | What it proves |
|---|---|---|
| `tests/live.puku.test.ts` | L1 — the provider, against the real endpoint | `ping()` is `true` (a **real one-token completion** — the `/models` endpoint does *not* validate the key, so only a completion proves the key works); `listModels()` is non-empty and names the configured model; `generate()` returns text; `generateStream()` yields deltas **and** ends on `message_stop`; a `format: 'json'` call returns **parseable** JSON (fence-stripping works against the real model) |
| `tests/live.chatPath.test.ts` | L2 — the assembled Express app, over in-process HTTP, against the real DB and the real model | `POST /api/chats` returns a chat id; `POST /api/chat/stream` answers NDJSON in the order `plan` → `retrieval` → `answer_start` → `answer_delta` → `sources` → `confidence` → `done`; the answer text is non-empty; **no `error` event** appears; the assistant message is **persisted** (`GET /api/chats/:id/messages` contains the answer) |

L2 uses its own harness rather than `tests/helpers/httpHarness.ts`,
because that harness **stubs the SQL** and **stubs `ai.ping`** — the
two things L2 must not do. The hermetic harness is left untouched.

L2 does **not** assert on the quality of the retrieved sources. With
`EMBED_BACKEND=ollama` and no local runtime installed, retrieval falls
back to the deterministic lexical-hash vectors, so an empty retrieval
set is a valid outcome. What it asserts is "the answer was produced and
persisted", not "the answer was well-grounded".

### The cost

**It spends real quota.** Every `ping()` is a completion. The live
suite makes a handful of completions per run against whatever key is
in the environment — and it reads that key through the server-side
config path (`config.puku.apiKey`), exactly as the server does, so the
test cannot drift from the deployment it is checking. The key is
never printed: where an identity has to be shown, only the masked form
(first 6 and last 4 characters) is.

The timeouts are generous (90s) and there are **no retries** — a retry
would mask a transient fault behind a lucky second attempt, and a
failure prints the upstream error body so a transient fault stays
distinguishable from a real defect.

## Where things live

### Server

- `server/index.ts` — Express bootstrap; mounts `/api/*` routers; serves `client/dist/` in prod
- `server/ai/` — Ollama client (`ollama.ts`), LM Studio client (`lmstudio.ts`), Puku client (`puku.ts`), TTS (`tts.ts`), visual alt text
- `server/chat/repository.ts` — retrieval-augmented generation pipeline (embeddings, cosine, context assembly); the fallback embedding path is `server/utils/embeddingFallback.ts`
- `server/routes/` — `auth`, `chats`, `chat` (SSE stream), `resources`, `practice`, `analytics`, `user`, `cohorts`, `students`, `assignments`, `announcements`, `teacherNotes`, `reports`, `audio`, `leaderboard` (Phase 8), `admin` (Phase 8), `notifications` (Phase 8 SSE)
- `server/middleware/currentUser.ts` — single-user mode via `TRUSTCAL_DEFAULT_USER_EMAIL`; resolves the `tc_uid` cookie first
- `server/middleware/auth.ts` — `requireRole` / `requireTeacher` / `requireAdmin` / `requireCohortMember` / `requireAssignmentAccess` / `requireStudentVisibleToTeacher`
- `server/auth/` — HMAC cookie, persona switcher, request resolver
- `server/cohorts/` — cohorts service + repository
- `server/assignments/` — service + repository + progress (Phase 7)
- `server/announcements/` — service + repository (broadcast hook wires into SSE bus in Phase 8)
- `server/teacherNotes/` — per-teacher private notes (isolated)
- `server/atRisk/` — at-risk engine (4 predicates, JSONB thresholds, recompute)
- `server/recommendations/` — weak_topic / recent_resources / spaced_repetition signals
- `server/reports/` — CSV + PDF generators
- `server/leaderboard/` — cohort leaderboard service (Phase 8)
- `server/notifications/` — SSE bus + subscriber registry (Phase 8)
- `server/teacher/` — teacher-side student lookup + cards
- `server/users/` — users repository (ensure default, get-by-id, get-by-email, profile/preferences update)
- `server/backup/` — the backup document format, the backup operation, the restore operation (F3-T10). The query runner is a **parameter**, not an import, so both are testable without a live database.
- `server/startup.ts` — the gate that refuses to start without a reachable database (F3-T1)
- `server/shutdown.ts` — the graceful drain on a termination signal (F3-T3)
- `server/logger.ts` — the structured logger, one JSON object per line (F3-T5)
- `server/middleware/requestContext.ts` — the request identifier and the access log (F3-T6)
- `server/routes/health.ts` — the liveness and readiness probes (F3-T7)

### Shared

- `shared/types.ts` — types shared between client and server (chat, resource, practice, analytics, auth, assignments, cohorts, announcements, at-risk, performance snapshot)
- `shared/leaderboard.ts` — Phase 8 leaderboard wire shapes (separate module to avoid pulling the mega-types file)
- `shared/audiobookQueue.ts`

### Client

- `client/src/App.tsx` — hash router; role-gated routes (teacher/admin)
- `client/src/pages/` — student routes + teacher subroutes + `admin/AdminPage` (Phase 8)
- `client/src/components/` — `layout/`, `sidebar/`, `chat/`, `intelligence/`, `audiobook/`, `viewer/`, `practice/`, `upload/`, `common/`, `teacher/` (LeaderboardTile — Phase 8)
- `client/src/context/SessionContext.tsx` — role + persona awareness
- `client/src/lib/api.ts` — typed wrappers for every `/api/*` endpoint (incl. Phase 8 leaderboard, admin, notifications)
- `client/src/styles/global.css` — see the QA report note below before touching CSS

## Migrations

18 SQL files run on boot in numeric order. Migrations are idempotent (`CREATE TABLE IF NOT EXISTS`, etc.):

| File | Adds |
|---|---|
| `001_init.sql` | users, chats, messages, resources, resource_chunks, chat_resources, sources_used, practice_questions, practice_attempts, flashcards, analytics_events |
| `002_clinical_regions.sql` | guideline_region tagging |
| `003_source_locators.sql` | page_label, source_start/end, video seek/duration |
| `004_tts_audio_cache.sql` | TTS cache table |
| `005_audiobook_preferences.sql` | audiobook_enabled + show_visualizations prefs |
| `006_practice_question_pools.sql` | exam/AI pool split |
| `007_exam_questions_seed.sql` | exam-pool seed |
| `008_roles_cohorts.sql` | users.role + cohorts + cohort_members |
| `009_assignments_announcements.sql` | assignments + targets + announcements + reads |
| `010_teacher_notes_alerts.sql` | teacher_notes + at_risk_alerts |
| `011_assignment_progress.sql` | assignment_progress + resource_ids + generator_mode + exam_question_id |
| `012_at_risk_engine.sql` | declining_performance reason + index |
| `013_leaderboard_denorm.sql` | index on (user_id, attempted_at DESC) for fast leaderboard queries |
| `014_password_auth.sql` | `users.password_hash` + `users.password_salt` + `users.password_algo` (all nullable for legacy personas) + `users_password_consistent` CHECK constraint |
| `015_sidebar_density.sql` | `user_preferences.sidebar_density` |
| `016_drop_sidebar_density.sql` | removes `user_preferences.sidebar_density` again |
| `017_source_kind.sql` | `sources_used.source_kind` — whether the attributed material was quoted or paraphrased |
| `018_youtube_source_url.sql` | canonicalises the stored YouTube `source_url` and clears the unrecoverable ones |

## Gotchas

- **Mobile layout regression risk** — `.qa/REPORT.md` documents a bug where `.sidebar` and `.intelligence-panel` mobile-hide media queries lost to a later base rule (specificity tie). The stylesheet now guards against it structurally: the consolidated `@media (max-width: 759px)` block at the end of `client/src/styles/global.css` (under the "MOBILE-HIDE LOCK" comment) hides both, and wins the cascade by source order. Keep mobile-hide rules in that block. If you touch `client/src/styles/global.css`, run `/qa-rerun` to confirm the regression didn't return.
- **Settings nav uses `<button role="tab">`** — flagged fixed in QA. Use `<button aria-current="page">` for new nav rows.
- **Mobile composer safe-area** — Phase 8 added `padding-bottom: calc(56px + env(safe-area-inset-bottom, 0px) + 8px)` on `.composer` inside `@media (max-width: 759px)`. Don't undo it.
- **SSE connections** — `/api/notifications/stream` keeps the response open until the client closes. The bus is in-process; multi-instance deployments need Redis pub/sub.
- **No linter configured** — `npm run lint` is a placeholder. `npm run typecheck` is the closest thing to a CI gate.
- **No formatter configured** — match the surrounding code; 2-space indent, single quotes, trailing commas, no semis in client (`client/src` uses Prettier defaults implicitly), semis in server (`tsconfig.server.json` is CommonJS).
- **Single-user app by default** — there's no real auth. `currentUserMiddleware` always resolves to `TRUSTCAL_DEFAULT_USER_EMAIL` when no `tc_uid` cookie is set. Use `/sign-in` to switch personas in dev. Don't add real auth without scoping the change — the `requireRole` middleware already gates every protected route.
- **Phase 9 — real auth lives behind `TRUSTCAL_ENABLE_DEV_AUTH=true`.** When the flag is off: `POST /api/auth/sign-up` + `POST /api/auth/login` are the only auth routes; the dev persona picker is hidden. When the flag is on: legacy persona accounts (`password_hash IS NULL`) remain reachable. `requireUser(req)` throws HTTP 401 when there is no authenticated user (vs the old 500). Promotion to teacher/admin goes through the admin console (`PATCH /api/admin/users/:id/role`) — public signup always creates students.
- **`TRUST_PROXY` decides how many proxy hops the server believes.** `req.ip` is what the rate limiter's address-keyed fallback counts against, so the value is a security setting rather than a cosmetic one. The default is one hop. "Trust everything" (`true`/`on`/`yes`) is **refused** — it is only safe when the server cannot be reached directly, and the server cannot know that; with it on, a client can send its own `X-Forwarded-For` and choose the bucket it is counted against. See `parseTrustProxy` in `server/config.ts`.
- **Server migrations auto-run on boot** — `runMigrations()` is called from `main()` in `server/index.ts`. To skip, set `NODE_ENV=production` only after the DB is at the desired schema.
- **The session route's cohort lookup is ONE statement.** `listCohortsWithRolesForUser` in `server/cohorts/repository.ts` selects the cohort columns *and* `m.role` from the join it already makes. The three session routes (`/login`, `/sign-up`, `/whoami`) and the dev `/sign-in` all call it — do not reintroduce a per-cohort `getMember` lookup, which made the query count grow with the number of cohorts. `getMember` still exists for the middleware, which checks one cohort at a time.
- **A stub rule matching `/FROM cohort_members/i` does not match the joined statement.** The session route's lookup says `JOIN cohort_members m ON …`, so a rule that matches "FROM cohort_members" never catches it — the harness throws and the route answers 500. Match on `/FROM\s+cohorts\s+c\s+JOIN\s+cohort_members\s+m\s+ON\s+m\.cohort_id\s*=\s*c\.id/i` instead. And assert `status === 200`, not `notEqual(status, 403)` — "not refused" is not "succeeded", and a 500 satisfies the weaker assertion.
- **A migration file must not carry transaction control.** The runner opens a transaction per file and commits it with the tracking insert. A `COMMIT;` inside the file ends that transaction early, and the tracking insert then runs in a separate transaction — so a failure in that window leaves the schema changed and the migration unrecorded, and the next boot applies it again on top of a schema that already has it. `findTransactionStatements` in `scripts/migrate.ts` rejects such a file; the guard tracks dollar-quoted regions, so the `BEGIN`/`END` inside a `DO $$ … $$` block (the PL/pgSQL block syntax) is correctly not reported.
- **Contrast is measured against the *composited* background.** The evidence chips' backgrounds are translucent — a 10%-alpha tint of the chip's own colour over the page — so the effective background is that tint composited over `--bg`. Measuring against the tint's nominal colour overstates the ratio, because a 10%-alpha tint is very close to the page behind it. `tests/client/contrast.test.ts` composites before it measures; `node scripts/contrast-report.js` prints the full matrix and exits non-zero if any pairing is below 4.5:1.
- **A chip's text colour and its tint are one coupled system.** The tint is derived from the text colour, so changing one without the other changes the ratio — the darker text on the *old* tint passes, and the same text on the *tint re-based on the new colour* can fail. Solve the value and its tint together.
- **The dark theme's muted text is fixed by lightening, not darkening.** In a dark theme the low-emphasis token has to move *away* from the background. A "darken until passing" search returns no solution for the dark theme at all.
- **`--accent` and `--accent-ai` are different tokens.** `--accent` is the indigo-slate brand primary; `--accent-ai` is the amber AI axis (streaming, correct-celebration, the paraphrase chip). "Leave the accent alone" means `--accent`; "the amber accent" means `--accent-ai`.
- **A `<button>` may not contain an interactive descendant.** The upload drop zone is a `<button>` and the file input it opens is a **sibling**, reached by id — a nested file input would re-trigger the button's own click handler and open the picker twice. The picker is *visually hidden* (clipped to one pixel), not `display: none`, which would remove it from the accessibility tree and the tab order.
- **`role="button"` is not a button.** A `<div role="button" tabIndex={0}>` is focusable and announced as a button but does **not** activate on Enter or Space, because that behaviour belongs to the element and not the role. Use the element.
- **The `<Modal>` primitive moves focus on mount, in a `setTimeout(…, 0)`.** A test that focuses a control before that timeout fires has its focus stolen a moment later, and the keystroke goes to the wrong element. Let the modal settle before touching it.
- **The YouTube video id is constrained by ONE shared rule.** `isYouTubeVideoId` in `shared/types.ts` holds it to YouTube's own shape — `/^[A-Za-z0-9_-]{11}$/`. The server's `parseYouTubeVideoId` (`server/resources/ingest.ts`) and the client's `parseYouTubeId` (`client/src/components/viewer/YouTubeEmbed.tsx`) both use it, and the two must not disagree about what counts as an id. The id reaches the iframe's `src` and the server's watch-page fetch URL, so an unconstrained id is an attacker-chosen path segment in both.
- **Match the YouTube host exactly.** `hostname.includes('youtube.com')` is satisfied by `evil-youtube.com` and by `youtube.com.evil.example`. Compare against `youtube.com`, `m.youtube.com`, `youtube-nocookie.com` and `youtu.be` after stripping a leading `www.`.
- **`globalThis.fetch` is also the test harness's own client.** A blanket stub of `globalThis.fetch` intercepts the harness's requests to the application under test, not just the outbound ones you meant to stub — every route test then answers with the stub's response instead of the route's. Intercept only the hosts you mean to, and pass everything else through to the original.
- **A route that works in the background outlives the test that called it.** `POST /api/resources/youtube` creates the row and *then* ingests; the harness's `restore()` makes a late query throw loudly, because a query reaching the real pool would fail for an unrelated reason. Wait for the background chain to land before the harness closes — `tests/security.youtubeId.test.ts` waits for the "no transcript" write as its sentinel.
- **`<Tabs>` is keyboard-operable — use it, don't hand-roll a tab row.** `client/src/components/ui/Tabs.tsx` implements the WAI-ARIA tabs pattern: Right/Down → next, Left/Up → previous, Home/End → the ends, disabled tabs skipped, movement wraps. It moves relative to the **focused** tab, not the selected one. Seven pages use it (`SettingsPage`, `SignInPage`, `PracticePage`, `AdminPage`, `StudentDetailPage`, `SortBar`, `PoolSelector`).
- **There is ONE focus trap.** `client/src/components/ui/useFocusTrap.ts` is the only implementation; `<Modal>` and `<BellDropdown>` both use it. Don't add a second copy — the two copies had already drifted. The hook reads `onEscape` through a ref on purpose: a new `onEscape` identity (an inline arrow function produces one on every render) must not tear the effect down, because the restart restores focus and then moves it back to the first focusable, throwing the user's focus to the top of an open dialog.
- **The trap's Tab cycling and its initial focus must use the same focusable list.** They used to differ — the cycling included `[tabindex]` elements and the initial focus did not — so a dialog whose first control carried a `tabindex` cycled through it but never received focus when it opened.
- **The PDF engine is behind a lazy boundary.** `pdfjs-dist` is reached only through `lazy(() => import('./PDFViewer'))` in `client/src/components/viewer/ResourceViewer.tsx`. This took the initial chunk from 817.88 kB to 449.52 kB. Don't add a static import of `./PDFViewer` back — and don't move the boundary to the page: both pages render `<ResourceViewer>` unconditionally (`open={!!resource}`), so a page-level boundary would still fetch the engine on every page load.
- **A Vite build inherits `NODE_ENV`.** `npm run build:client` under `NODE_ENV=test` bundles React's *development* build — the initial chunk is 903.88 kB instead of the production build's 449.52 kB. Any assertion about bundle size must build with `NODE_ENV=production` explicitly, or it measures the wrong artifact. `tests/client/bundle.test.tsx` sets it.
- **jsdom implements neither `URL.createObjectURL` nor `URL.revokeObjectURL`.** The client's viewers call both when they open a resource file as a blob. Both are stubbed in `tests/client/setup.ts`; without them the tests fail on a jsdom gap rather than on the code.
- **One owner for the unread announcement count.** `client/src/context/NotificationContext.tsx` owns the count, the `/api/notifications/stream` connection, and the connection state. The bell and the sidebar's Inbox row both read the count with `useNotifications()` — neither owns a timer, a stream, or a fetch. The polling timer runs **only while the stream is disconnected**; while the stream is up, the server pushes the count.
- **`<NotificationProvider>` must wrap `AppInner`.** Both readers live inside it — the sidebar in the shell, the bell in the mobile top bar.
- **Frontend QA harness lives in `.qa/`** — `.qa/run.js` is the playwright-driven smoke; `.qa/REPORT.md` and `.qa/REPORT-AFTER.md` are the latest findings. Use `/qa-rerun` to replay.
- **A migration is verified against a real Postgres, not by reading it.** `tests/reliability.youtubeMigration.test.ts` boots the PostgreSQL 18.4 binary that `@embedded-postgres/linux-x64` ships, on port 55432, and asserts on what the database then holds. `pg-mem` was tried first and **passed sixteen tests against a migration that had done nothing** — it implements neither the `~` operator nor `regexp_match`, the helper that ran the migration was `async` and never awaited, so the throw became an unhandled rejection rather than a failure, and the assertions held against an untouched table. An emulator that cannot run the statement cannot verify the statement.
- **The model runtime is chosen by `AI_BACKEND`, and it is a property of the deployment.** `ollama`, `lmstudio` and `puku` are the three values; anything else **refuses to start** rather than falling back to Ollama — a typo that silently changed the runtime would be noticed only from the model you chose not being used. The runtimes are not interchangeable at the wire level (Ollama's `/api/chat` vs LM Studio's OpenAI-compatible `/v1/chat/completions` vs Puku's Anthropic-compatible `/v1/messages`), which is why they are separate modules and the provider layer selects between them. `server/ai/ollama.ts` holds the shared `ChatRuntime`/`EmbeddingRuntime` interfaces and the selection.
- **`AI_BACKEND` no longer decides the embedding runtime — `EMBED_BACKEND` does.** The two were the same setting until Puku was added, because a vector is only comparable with vectors from the same model and no Puku embeddings endpoint is confirmed. So a Puku deployment still embeds locally, and `EMBED_BACKEND` is what says which local runtime does it. Left blank it inherits — `lmstudio` when `AI_BACKEND=lmstudio`, otherwise `ollama` — so an existing deployment's vectors stay comparable and nothing has to be re-ingested.
- **Puku's `/models` endpoint does not validate the key.** A request carrying a bogus key is answered `200` with the model list. So a `ping()` built on the model list would report a misconfigured deployment as reachable, and the operator would see a green health check on a server whose every chat call fails with a `401`. `ping()` therefore probes the **messages** endpoint with a one-token completion, which is the only request that proves the key works.
- **A Puku stream that ends without `message_stop` is a failure, not a truncated success.** The connection can drop mid-answer. A client that reported success would persist the truncated text as the assistant's reply, and the user would read a half-answer as a complete one with no error anywhere. So the missing sentinel raises.
- **Puku's system prompt is a top-level `system` field, not a message.** A `role: "system"` message left in the message list is a malformed request, so `buildBody` lifts it out. When `format: 'json'` is set the JSON instruction is *appended* to the system prompt rather than replacing it — the grounding instructions matter as much as the format.
- **`AI_BACKEND=puku` sends data off the machine.** Prompts, questions and the **excerpts of uploaded resources** go to the Puku API. The key stays in the server's environment — never a `VITE_` prefix, because Vite inlines every `VITE_` variable into the client bundle.
- **The vision fallback fires on any HTTP failure, not on 4xx alone.** When Puku answers an error for an image — a refusal (4xx) *or* its own failure (5xx) — the local vision model is asked instead. A 5xx is Puku being unwell, and the image is perfectly readable; the alternative is a resource with no extracted text. A timeout or a connection failure is *not* handed over: the network is down, so the local call would fail for the same reason, and trying it would turn one failure into two.
- **The *default* test suite never calls the model runtime.** A test that uploads an image would otherwise reach whatever runtime the deployment has configured — a live request against a real account's quota for a Puku deployment — and would then fail for a reason that has nothing to do with the code under test. `server/resources/vision.ts` carries a `setVisionDescriber` seam, and the upload test installs a stub through it. The seam follows the pattern `server/resources/urlSafety.ts` already uses for its address connector. `npm test` is that suite, and it stays hermetic — the live suite is a separate, opt-in thing (see "The live test suite" above), so a run of the default suite spends no quota.
- **Switching `AI_BACKEND` changes the embedding space, and the old resources stop being retrievable.** A vector is only comparable with vectors from the same model, so chunks ingested under Ollama are not compared with a query embedded by LM Studio. This is the `embedding_model` column's whole purpose — the mismatch is *correctly* excluded rather than scored against a partial overlap. Re-ingest resources after switching the **embedding** model (see `EMBED_BACKEND`).
- **LM Studio's streaming sentinel is `data: [DONE]`, and it is not JSON.** The OpenAI-compatible endpoint answers with Server-Sent Events; each event is a `data:` line carrying one JSON chunk, and the stream ends with `data: [DONE]`. The sentinel has to be recognised **before** the JSON parse — a parser that tried to read it as JSON would throw on every stream, including the ones that worked.
- **LM Studio's embedding rows come back with an `index`, and the rows are ordered by it.** A server is free to answer out of order, and an embedding attached to the wrong chunk is worse than a missing one — it silently attaches the wrong meaning to a passage.
- **The `Authorization` header is sent only when a key is configured.** LM Studio's server requires no authentication by default, and a request carrying `Authorization: Bearer ` with an empty token is rejected by servers that would otherwise accept it.
- **`@embedded-postgres/linux-x64` is an OPTIONAL dependency.** It declares `os: ["linux"], cpu: ["x64"]`, so a plain `devDependency` would make `npm ci` fail with `EBADPLATFORM` on macOS or Windows. As an optional dependency the install succeeds everywhere and the binary is simply absent where it does not apply — and the suite **skips** rather than failing. CI runs on `ubuntu-latest`, which matches, so the suite runs there.
- **A migration test must seed its rows BEFORE the migration runs.** A test that applies the migration and then inserts the rows never exercises the migration — and the assertions still pass, because a row that was never touched happens to look the same as a row that was correctly left alone. `withMigratedDb(seed, verify)` enforces the order.
- **A migration test needs a fresh schema per test.** `CREATE SCHEMA mig_N; SET search_path TO mig_N;` — otherwise the second test's `CREATE TABLE resources` collides with the first's.
- **The migration's canonical form is its own idempotence guard.** `018_youtube_source_url.sql` clears the rows whose URL does not match `^https://www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}$` — which is exactly the canonical form. A row the migration has already canonicalised does not match it and is left alone. Changing the canonical form without changing that guard breaks the idempotence.
- **A mutation harness must restore per mutation, not per run.** `scripts/f4t15-mutations.py` writes the broken file, runs the suite, and puts the original back inside a `finally` — so a mutation that leaves the file broken cannot poison the next one and a crash cannot leave a corrupted migration in the tree. Write the mutations in Python, not as `sed` scripts: the statements contain `|`, `&` and `?`, every one of which is special to `sed`, and a shell-quoted Python string adds a second layer of escaping on top of that.
- **A mutation that leaves the data identical is an equivalent mutant, not a suite gap.** Dropping the `<>` guard that skips an already-canonical row rewrites the row to the value it already has — no observable difference. Such a mutant cannot be "detected" and should be replaced with one that changes behaviour.
- **A migration never promotes a row's status.** `018_youtube_source_url.sql` only ever *sets* `failed`; it does not set `ready`. The table's default is `uploading` (`001_init.sql:83`), so a test that asserts `status === 'ready'` after the migration is asserting something the migration does not do.

## Don't do

- Don't run raw `xcrun simctl`, `adb`, or simulator ports directly — this is a web app, no mobile targets.
- Don't add a top-level `dist/` cleaner that wipes server build artifacts without checking `npm run build` would re-run.
- Don't switch `module: "ESNext"` → `CommonJS` in `tsconfig.json` — the client depends on ESM-shaped Vite output.
- Don't introduce cross-folder relative imports when an alias exists.
- Don't write to `req.user` directly in routes — always use `requireUser(req)` / `requireRole(req, ...)` so the middleware's contract is enforced.