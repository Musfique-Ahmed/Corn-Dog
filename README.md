# TrustCal AI

A source-grounded study companion for medical students — and a multi-role
educational platform for teachers. Chat over uploaded PDFs, take AI-graded
MCQ / short-answer practice, see learning analytics, and (for teachers)
manage cohorts, run assignments, post announcements, and track at-risk
students. Runs locally with no API keys by default — or against the hosted
Puku AI API when you configure it.

> **Status:** Phases 1–8 shipped. Built and tested against `qwen3:8b`
> (chat), `moondream:latest` (vision), and `pgvector` (retrieval).

---

## What's inside

| Surface                  | What it does                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Chat** (`/#/chat`)     | Streaming SSE chat with RAG over selected resources. Citations are surface-visible; answer shows a confidence gauge + `[n]` preview. |
| **Resources** (`/#/resources`) | Upload PDFs (text extraction + vision fallback). Manage selection; pick what a chat is grounded on.                            |
| **Practice** (`/#/practice`)   | Generate MCQ / short-answer / case-based / viva / clinical_reasoning / true-false. Two pools (exam vs AI). Server-side grading.    |
| **Profile** (`/#/profile`)     | Dashboard: total attempts, accuracy, **practice streak**, AI-assisted sessions, topic mastery with the `0.6·acc + 0.3·volume + 0.1` formula. |
| **Inbox** (`/#/inbox`)         | Cohort announcements with read receipts. Real-time push via SSE.                                                              |
| **Settings** (`/#/settings`)   | Profile, appearance, study preferences, AI grounding. A11y-correct tabs.                                                      |
| **Teacher** (`/#/teacher/*`)   | Dashboard (alerts, leaderboard, class overview, assignments), students (cards + per-student detail), assignments (issue/track), announcements, private notes, CSV/PDF reports. |
| **Admin** (`/#/admin`)         | System health, user roles, cohort membership (admin role only).                                                              |

The app is hash-routed and ships with a dev-only persona switcher
(`/api/auth/personas` + HMAC-signed `tc_uid` cookie) so a single install
can play student / teacher / admin without separate accounts.

---

## Roles

- `student` (default) — chats, practice, profile, inbox.
- `teacher` — student routes + teacher dashboard / cohorts / assignments / announcements / notes / reports.
- `admin` — everything a teacher can do + system health, user role management, cohort overview.

Per-cohort roles (`student` / `teacher` / `ta`) are independent of the
global `users.role` — a teacher in cohort A can be a student in cohort B.

---

## Stack

- **Server** — Express 4, PostgreSQL 16 + pgvector, `pg`, `multer`, `pdf-parse`, `uuid`
- **AI** — a model runtime, chosen with `AI_BACKEND`: **Ollama** (the default), **LM Studio**, or the hosted **Puku AI** API. Ollama defaults to `qwen3:8b` chat, `moondream:latest` vision; LM Studio speaks its OpenAI-compatible `/v1` API; Puku speaks an Anthropic-compatible `/v1/messages` API. Embeddings are **always local** — Ollama or LM Studio, chosen with `EMBED_BACKEND` — because a vector is only comparable with vectors from the same model and no Puku embeddings endpoint is confirmed. **TTS** is a separate OpenAI-compatible provider on `TTS_BASE_URL` with content-hash caching.
- **Client** — React 19, Vite 6, plain CSS (no UI library). Hash-routed SPA with mobile-first layout + bottom-nav.
- **Notifications** — SSE bus per process; per-user subscribe with keep-alive; announcement creator publishes to every cohort member.
- **Tests** — Node `node:test` with TS source compiled to `dist/server/tests/`.

TypeScript 5.7 across **two tsconfigs** because client and server ship in
different module systems — see `PUKU.md` for the table. Path aliases
(`@/*`, `@shared/*`, `@server/*`, `@db/*`) are resolved by both tsc
configs and `vite.config.ts`.

---

## Phase history (what shipped and when)

| Phase | Theme | Highlights |
|---|---|---|
| **1** | RAG core | Streaming chat, retrieval, confidence gauge (transparent formula) |
| **2** | Resource ingest | PDF text + Moondream vision fallback for scanned pages |
| **3** | Source locators + Audiobook | Page labels, char offsets, video seek/duration; persistent TTS player |
| **4** | Two-pool practice | Exam bank + AI-generated questions; pool-aware attempts + analytics |
| **5** | Performance + advice | Single-fetch snapshot, rule-based advice (weak_topic / recent_drop / type_skew / exam_ai_gap / streak_pause / declining_performance / volume_low) |
| **6** | Multi-role platform | HMAC `tc_uid` cookies, persona switcher, roles, cohorts, assignments, announcements, teacher notes, CSV/PDF reports, authorization helpers |
| **7** | Progress + at-risk | Per-student assignment progress, recommended practice, at-risk engine (4 predicates incl. declining_performance) |
| **8** | **Close gaps** | Cohort leaderboard, SSE notification transport, admin console, declining-perf advice branch, QA polish (mobile composer, AI sessions denominator, recent-attempts question text) |
| **9** | **Real auth** | `POST /api/auth/login` + `/sign-up` (scrypt-hashed passwords), real Sign-in/Sign-up UI replacing the dev persona picker, role student on signup unless a teacher or admin code is given, `requireUser` now returns 401 |

---

## Prerequisites

1. **Docker** (or local Postgres 16 + pgvector)
2. **Node.js** 22+ and npm
3. **A local model runtime** — either Ollama or LM Studio:

   **Ollama** (the default) running on `localhost:11434`, with the chat and
   vision models pulled:
   ```bash
   ollama pull qwen3:8b
   ollama pull moondream:latest
   # optional: ollama pull <your-embed-model>
   ```

   **LM Studio** — open the app, load a model, then press **Start server**
   in the **Developer** tab (or run `lms server start`). It serves an
   OpenAI-compatible API on `http://localhost:1234/v1`.

> The `.env.example` was wired for Postgres on port **5433** but
> `docker-compose.yml` exposes Postgres on host port **5432**. Override
> the env to match your setup.

---

## Quick start

```bash
git clone https://github.com/Musfique-Ahmed/TrustCal.git
cd TrustCal
npm install

docker compose up -d
cp .env.example .env
# If you used docker-compose (5432), update .env:
#   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/trustcal
#   DATABASE_PORT=5432

npm run db:migrate
npm run db:seed

npm run dev     # server + client under one process
# → http://localhost:3060
```

The persona switcher at `/sign-in` lists every seeded user — pick a
student or teacher persona to start.

### Single-port mode (default port 3060)

```bash
SERVER_PORT=3060 npm run dev
```

`scripts/dev.js` runs both server and client under one process.

### Choosing the model runtime

TrustCal talks to one model runtime, selected with `AI_BACKEND`.
Chat, streaming, practice generation and vision follow that choice;
**embeddings do not** — they are always local.

| `AI_BACKEND` | Runtime | API | Default address |
|---|---|---|---|
| `ollama` (default) | Ollama | `/api/chat` | `http://localhost:11434` |
| `lmstudio` | LM Studio | `/v1/chat/completions` | `http://localhost:1234/v1` |
| `puku` | Puku AI (hosted) | `/v1/messages` | `https://api-cli.puku.sh/v1` |

**Ollama** (the default):

```bash
AI_BACKEND=ollama \
OLLAMA_CHAT_MODEL=qwen3:8b \
OLLAMA_VISION_MODEL=moondream:latest \
npm run dev
```

**LM Studio** — start its local server first (Developer tab → **Start
server**, or `lms server start`), then:

```bash
AI_BACKEND=lmstudio \
LMSTUDIO_BASE_URL=http://localhost:1234/v1 \
LMSTUDIO_CHAT_MODEL="lmstudio-community/Qwen3-8B-GGUF" \
LMSTUDIO_EMBED_MODEL="lmstudio-community/nomic-embed-text-v1.5-GGUF" \
npm run dev
```

The model identifier is whatever LM Studio reports — it usually carries
the publisher and the quantisation. Leave `LMSTUDIO_CHAT_MODEL` blank to
use the first model the server reports.

**Puku AI** — the hosted backend. Create a key at
[puku.sh/user-keys](https://puku.sh/user-keys), then:

```bash
AI_BACKEND=puku \
PUKU_AI_API_KEY="your-key" \
PUKU_CHAT_MODEL=puku-ai-2.8 \
PUKU_VISION_MODEL=puku-ai-2.8 \
EMBED_BACKEND=ollama \
OLLAMA_EMBED_MODEL=nomic-embed-text \
npm run dev
```

The key is a **server-side secret**. It is read from the environment, never
sent to the browser, and must never be given a `VITE_` prefix — Vite inlines
every `VITE_`-prefixed variable into the client bundle, which would publish
the key to every visitor.

> **Puku leaves the machine.** With `AI_BACKEND=puku`, your prompts, your
> questions, and the **excerpts of the resources you uploaded** are sent to
> the Puku AI API. Read [Puku's privacy policy](https://puku.sh/privacy)
> before using it with real student data, and confirm your subscription's
> Commercial Terms allow one key to serve an app with other users.

> **Embeddings stay local.** Puku is not an option for `EMBED_BACKEND`,
> because a vector is only comparable with vectors from the same model and
> no Puku embeddings endpoint is confirmed. Leave `EMBED_BACKEND` blank to
> inherit (`lmstudio` when `AI_BACKEND=lmstudio`, otherwise `ollama`).

> **Vision.** `VISION_BACKEND` chooses who reads images: `puku` (the
> default when `AI_BACKEND=puku`) or `local`. Set it to `local` to keep
> scanned pages on the machine even while Puku serves the chat. When Puku
> *refuses* an image, the local vision model is tried automatically.

An unrecognised `AI_BACKEND` **refuses to start** rather than falling back
to Ollama: a typo that silently changed the runtime would be noticed only
from the model you chose not being used, with nothing in the output to
explain why.

> **One embedding model per deployment.** Changing the embedding model
> changes the *embedding space* — a vector is only comparable with vectors
> from the same model. Resources ingested under one embedding model are not
> retrieved by the other. Re-ingest them after switching.

---

## Each user's own AI key

Settings → AI key lets a signed-in user save their own free Gemini key. Their
chats, practice questions, uploads and images then use it, whatever
`AI_BACKEND` is set to. Without one, the runtime configured for the server
answers; a hosted copy with no key of its own asks the user to add theirs.

The key is checked with Google before it is saved, and stored encrypted with
a key derived from `TRUSTCAL_COOKIE_SECRET`. Changing that secret means users
have to add their keys again. See `server/ai/userKey.ts`.

---

## Deploying to Vercel

`vercel.json` runs the whole server as one function (`api/index.js`) and
serves the client's files from Vercel's CDN. `scripts/vercel-build.js`
applies the database migrations on each production deployment.

The project needs, in its **production** environment:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | A Postgres connection string (Neon's pooled one works) |
| `TRUSTCAL_COOKIE_SECRET` | A long random string |
| `BLOB_READ_WRITE_TOKEN` | Set by connecting a **private** Vercel Blob store |
| `NODEJS_HELPERS` | `0` — Express parses the requests itself |

Do not set `NODE_ENV`: Vercel sets it at run time, and setting it for the
build would leave out the build tools.

What differs from a normal server: uploads go from the browser straight to
the Blob store, processing one resource must finish within 5 minutes, new
announcements appear within about 30 seconds rather than instantly, and the
rate limits are counted per running instance.

---

## Command reference

| Goal                          | Command                                        |
| ----------------------------- | ---------------------------------------------- |
| Full dev (server + client)    | `npm run dev`                                  |
| Server only (watch + run)     | `npm run dev:server`                           |
| Client only (Vite)            | `npm run dev:client`                           |
| Build server                  | `npm run build` → `dist/server/`               |
| Build client                  | `npm run build:client` → `client/dist/`        |
| Run migrations                | `npm run db:migrate`                           |
| Seed                          | `npm run db:seed`                              |
| Reset DB                      | `npm run db:reset`                             |
| Back up the database          | `npm run db:backup -- [path]`                  |
| Restore from a backup         | `npm run db:restore -- <path>`                 |
| Typecheck (both configs)      | `npm run typecheck`                            |
| Tests                         | `npm run test`                                 |

### Backup and restore

The database can be backed up and restored with the project's own
commands — no `pg_dump`, no container runtime, nothing to install
first.

```bash
# Back up. With no path, the dump goes to data/backups/ under a name
# derived from the database and the time. The path is printed.
npm run db:backup

# Back up to a chosen place.
npm run db:backup -- /var/backups/trustcal.json

# Restore. The command names the file and the database it is about to
# write to, and says that the database's contents will be replaced,
# before it writes anything.
npm run db:restore -- data/backups/trustcal-2026-01-01.json
```

A backup is a JSON document: readable, diffable, and restorable
without external tooling. A restore runs in one transaction, so either
every table ends up holding the backup's rows or none of them do.

**A restore replaces; it does not merge.** The database's existing
contents in the covered tables are dropped and replaced with the
backup's.

The backup covers every table the application owns. It deliberately
skips `schema_migrations` — that table records which migrations have
been applied, which belongs to the schema rather than to the data.

---

## Authentication (Phase 9)

Real email + password auth landed in Phase 9.

- **`POST /api/auth/sign-up`** `{ name, email, password, code? }` — creates a student account, or a teacher or admin one with the matching code (see below). Server-side validation: email format, password ≥ 8 chars, name 1–120 chars. Returns the `AuthSession` envelope and sets the `tc_uid` cookie. Duplicate email → HTTP 409.
- **`POST /api/auth/login`** `{ email, password }` — verifies the scrypt hash, sets the cookie, returns `AuthSession`. Wrong email or wrong password → identical `401 invalid credentials` (anti-enumeration; both branches share a 50ms equalising delay).
- **Password storage** — `crypto.scrypt` with `N=2^15, r=8, p=1, keylen=64`, per-user 16-byte salt, params embedded in the salt string. Constant-time comparison via `crypto.timingSafeEqual`. The DB constraint `users_password_consistent` enforces the (all-NULL legacy) | (scrypt + hash + salt) invariant.
- **Sign-in UI** (`/#/sign-in`) — three tabs: **Log in**, **Sign up**, and **Dev personas** (only rendered when `TRUSTCAL_ENABLE_DEV_AUTH=true`). Both forms use the same a11y-correct tab pattern as the Settings page; on success the client routes to `/#/` (students) or `/#/teacher/dashboard` (teacher/admin).
- **Role escalation is not allowed via signup** — the `role` field in the sign-up body is silently forced to `student`. Without a code, promotion happens via `PATCH /api/admin/users/:id/role` in the admin console (admin role required).
- **Dev persona picker is opt-in** — set `TRUSTCAL_ENABLE_DEV_AUTH=true` in `.env` to expose `GET /api/auth/personas` and the dev sign-in route. Default is `false`; production-style runs only see the login/sign-up form.
- **Session** — the existing HMAC-signed `tc_uid` cookie is the session carrier. `verifySession` is unchanged; `buildSetCookie` is reused.

---

### Teachers, admins and classes

Sign-up makes a student account. Someone who chooses "I'm a teacher" also enters a code:

| Variable | What the code does |
|---|---|
| `TRUSTCAL_TEACHER_CODE` | makes the new account a teacher |
| `TRUSTCAL_ADMIN_CODE` | makes the new account an admin, who can change anyone's role |

With neither set, only an existing admin can make a teacher. A teacher creates a class and gets a
six-character class code. Students enter it on their home page to join. Changing the code stops the old
one and keeps everyone who already joined.

## How the AI is grounded

- **Retrieval** — On every chat turn the server retrieves top-K chunks from selected resources (or all of them, depending on UI mode), computes cosine similarity over pgvector, ranks, and limits to the budget.
- **Prompt assembly** — `server/chat/prompt.ts` builds the system prompt with the retrieved chunks labelled `[1] [2] …` so the model can cite them. If there are no in-scope resources, the prompt explicitly tells the model it's answering generally.
- **Citations in the answer** — The client parses `[n]` markers; the right-side **Intelligence Panel** shows the source preview when the user hovers a citation.
- **Confidence gauge** — `server/chat/confidence.ts` computes a transparent score from real signals only (no LLM self-rating): retrieval strength × 0.55 + citation density × 0.25 + base × 0.2 − resource penalty − hedge penalty, then clamped to `[0, 0.99]`. `extractSupportedClaims()` flags citations that reference a missing chunk so the UI can warn.

---

## How practice scoring works

- **MCQ / true-false** — The model's `correct_answer` is normalised (strips `A./B./…` prefixes, case-insensitive). Exact string match after normalisation → 1.0.
- **Free text / short answer / viva / clinical_reasoning** — A transparent lexical-overlap score: split both expected and given on `\W+`, filter tokens ≤ 3 chars, count hits, scale against token count. Correct iff score ≥ 0.6.

Both paths are pure functions covered by `tests/practiceGrading.test.ts`.

---

## How the at-risk engine works

Four predicates per student over a configurable JSONB threshold
(`cohorts.settings.at_risk`):

| Reason                    | Fires when |
| ------------------------- | ---------- |
| `low_accuracy`            | accuracy < `min_accuracy` && attempts ≥ `min_attempts` |
| `high_ai_dependency`      | learning_balance.ai_share > `max_ai_dependency` |
| `inactive`                | no analytics events in `inactivity_days` |
| `declining_performance`   | recent-half accuracy dropped ≥ `declining_drop_pct` vs prior half |

Defaults: `min_accuracy=0.55`, `min_attempts=10`, `max_ai_dependency=0.75`,
`inactivity_days=7`, `declining_drop_pct=0.15`, `declining_window_days=14`.

PATCH `/api/cohorts/:id/alerts/config` updates the JSONB and returns the
merged config; `POST /api/cohorts/:id/alerts/recompute` runs the engine.

---

## Cohort leaderboard

`GET /api/cohorts/:id/leaderboard` returns the top-N students ranked by a
transparent weighted score over a rolling window (default 30 days):

```
score = 0.55 · accuracy_norm + 0.25 · volume_norm + 0.2 · streak_norm
```

Alternative metrics: `accuracy`, `attempts`, `streak_days`. Returns `[]`
when the cohort has fewer than 3 graded attempts in the window — the
leaderboard would be noise otherwise.

---

## Notifications

Announcements are server-pushed to cohort members via SSE. The browser
opens an `EventSource` to `/api/notifications/stream`; the server sends
`event: announcement` with the announcement payload; the bell badge
refreshes immediately. Falls back to 30s polling if SSE is unavailable.
Other transports (email / push) plug into `server/notifications/bus.ts`.

---

## Where things live

```
server/
  index.ts                 ← Express bootstrap, mounts /api/*, serves client/dist in prod
  ai/                      Ollama + LM Studio + TTS clients
  chat/                    prompt, repository, confidence, streaming service
  resources/               PDF + vision ingest, chunking, repository
  practice/                question generation, grading, advice, performance snapshot
  auth/                    HMAC cookie, persona switcher, request resolver
  cohorts/                 cohorts service + repository (Phase 6); leaderboard lives in server/leaderboard/
  assignments/             service, repository, progress
  announcements/           service + repository
  teacherNotes/            per-teacher private notes (isolated)
  atRisk/                  at-risk engine (4 predicates + recompute)
  recommendations/         weak_topic / recent_resources / spaced_repetition signals
  reports/                 CSV + PDF generators, streaming service
  leaderboard/             cohort leaderboard service (Phase 8)
  notifications/           SSE bus + subscriber registry (Phase 8)
  teacher/                 teacher-side student lookup + cards
  routes/                  /api/* routers — auth, cohorts, students, assignments,
                            announcements, teacher-notes, reports, practice, chat,
                            resources, analytics, audio, leaderboard, admin,
                            notifications, user
  middleware/              currentUser, requireRole/Teacher/Admin/CohortMember/AssignmentAccess
  db/                      pg pool + withTransaction
shared/
  types.ts                 types shared between client and server
  leaderboard.ts           Phase 8 — leaderboard wire shapes (kept separate to
                           avoid pulling the mega-types file into every module)
  audiobookQueue.ts
client/src/
  App.tsx                  hash router; role-gated routes (teacher/admin)
  pages/                   ChatPage, ResourcesPage, PracticePage, ProfilePage,
                           SettingsPage, InboxPage, SignInPage, student/StudentHomePage,
                           teacher/{Dashboard,StudentsPage,StudentDetailPage,
                                    AssignmentsPage,AnnouncementsPage,NotesPage},
                           admin/AdminPage
  components/
    layout/                AppShell, Sidebar (≥ 760px), BottomNav (< 760px), MobileTopBar
    intelligence/          IntelligencePanel, UsagePerformance, LearningBalance, LearningInsights, ResourceSelector
    chat/                  AssistantMessage, Composer, ChatHeader, ResourceChipStrip, SourcePreviewModal, UserMessage
    audiobook/             AudiobookContext, AudiobookPlayer, ListenButton, QueueList
    viewer/                PDFViewer, VideoViewer, YouTubeEmbed, FallbackTextViewer, ResourceViewer
    practice/              PoolSelector, FilterBar, SortBar, QuestionList, QuestionDetailModal,
                           PracticeList, PracticeAnswerCard, RecommendedSection, AssignedFeedSection
    teacher/               LeaderboardTile (Phase 8)
    common/                Bell (SSE-aware), BellDropdown, Icon, MarkdownLite, CustomizeModal, Toaster
    sidebar/               Sidebar (admin nav row added in Phase 8)
  context/SessionContext   role + persona awareness
  lib/                     api (typed wrappers), session (localStorage hint), analyticsRange, audiobookQueue
  styles/global.css        mobile-first layout
tests/                     node:test specs (compile to dist/server/tests/)
db/migrations/             001–013 SQL migrations, auto-run on server boot
scripts/                   migrate.ts, seed.ts, reset.ts, dev.js
```

---

## Testing

```bash
npm test
```

Compiles the server (`tsc -p tsconfig.server.json`) and runs all
`tests/*.test.ts` via `node --test`.

Coverage includes: cosine similarity, embedding fallback, practice grading,
practice streak, practice advice (incl. `declining_performance`), confidence,
pool list, scoring, TTS provider, guideline region types, prompt region,
visual alt text, audiobook persistence, audio cache migration,
narratable queue, **leaderboard** (Phase 8), **notifications bus** (Phase 8),
cohorts repository, **at-risk service**, **recommendations service**,
**assignments generation + progress**, cross-teacher isolation,
notes isolation, student can't access teacher APIs, requireCohortMember,
requireTeacher, auth cookie, source attribution, resource viewer, reports
CSV + PDF.

---

Most server tests run without a database and check a model of the SQL. `npm run test:db` runs the class,
assignment and chat flows against the real server and database in `.env`; use a development database.

## QA

The `.qa/` directory holds the QA harness and reports. The Playwright
scripts assume the server is already running on `:3060`:

```bash
NODE_PATH="$(npm root -g)" node .qa/final.js
NODE_PATH="$(npm root -g)" node .qa/final-mobile.js
```

- `.qa/REPORT.md` — the original QA findings (8 issues).
- `.qa/REPORT-AFTER.md` — the post-fix state (all resolved).

Phase 8 closes the three QA follow-ups that were left as LOW priority:
mobile composer safe-area, AI sessions denominator, recent-attempts
question text.

---

## Known limitations / open follow-ups

- **No password reset / email verification.** Requires an outbound mailer; can plug into `server/notifications/bus.ts` later. Logins never leak which path failed (anti-enumeration).
- **No rate limiting.** The login + signup routes are rate-unprotected. Production deployments should front them with an IP-throttling proxy.
- **No 2FA / WebAuthn.** The session-cookie contract is 2FA-agnostic; this is a planned follow-up.
- Leaderboard only ranks within a single cohort. Cross-cohort ranking is a
  future feature.
- SSE bus is in-process. Multi-instance deployments would need Redis pub/sub.
- The advice rule for `declining_performance` uses a long-window split
  (recent vs prior halves) so it's distinct from the short-window
  `recent_drop` rule.
- No CI yet; `npm run test` + `npm run typecheck` is the closest gate.

---

## License

Private. Not published.