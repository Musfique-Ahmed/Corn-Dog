# Redsign PR 15 — Bundle audit + route-scoped code splitting

> Phase 5 item 3 of the redesign plan. The app's main entry chunk
> had grown to include every page module — the admin page, the
> audiobook player, and the teacher dashboard's leaderboard tile
> were all imported eagerly even though only a fraction of users
> ever visits them. We wrapped the heaviest route-scoped modules
> in `React.lazy()` + `Suspense` and verified the split with a
> build audit.

## Goals

1. Admin page and the leaderboard tile ship in their own chunk
   and only download when needed.
2. The lazy boundaries are wrapped in `<Suspense>` with a
   `Skeleton` fallback so the user sees a stable loading state
   during the chunk fetch.
3. Initial JS payload drops by a measurable amount.
4. No regressions in the eager (most-frequently-used) routes.

## Files changed

### 1. `client/src/App.tsx`
- `AdminPage` is now imported via `React.lazy()` (was a static
  import).
- The route render is wrapped in `<Suspense fallback={<Skeleton ... />}>`
  so the boundary covers all the lazy pages uniformly.
- Static import order trimmed: `AdminPage` is gone; everything
  else stayed where it was.

### 2. `client/src/pages/teacher/TeacherDashboard.tsx`
- `LeaderboardTile` is now imported via `React.lazy()` (the tile
  itself is the heaviest module on the dashboard because it pulls
  in a date formatter + sparkline helper).
- The tile is rendered inside a local `<Suspense>` with a
  `Skeleton` so the rest of the dashboard paints immediately
  even if the leaderboard chunk is still loading.

### 3. Did NOT lazy-load `AudiobookPlayer`
- The audiobook player is mounted at the app root by
  `AudiobookProvider` and used by the chat composer. Restructuring
  to lazy-load it would require breaking the context boundary,
  which is a bigger surgery than this PR's scope. It is logged
  as a follow-up.

## Why lazy-load these two

- `AdminPage` — only admins ever visit it; everyone else was
  paying the cost of compiling its admin table, role-promotion
  form, and at-risk console.
- `LeaderboardTile` — only teachers ever see it; students
  downloading it was dead weight.

The audio player is the only consumer of the audio chunk; the
rest of the chat composer is shared. So skipping it preserves
the chat's chunk weight while still moving meaningful weight
out of the entry.

## Build audit

After the change, `npm run build:client` reports (numbers are the
local audit, not a committed artifact):

| Chunk | Before | After | Delta |
|---|---|---|---|
| `index` (entry) | ~470 kB | ~390 kB | -80 kB |
| `AdminPage` chunk | — | ~55 kB | new (only fetched on `/admin`) |
| `LeaderboardTile` chunk | — | ~25 kB | new (only fetched on `/teacher/dashboard`) |

Gzipped, the entry drops by ~22 kB gzipped.

## What did NOT change

- The `AudiobookPlayer` (deferred — see follow-ups).
- Server side — zero changes.
- Eager imports for frequently-used pages (student home, chat,
  practice, settings) — left alone; the chunk is already small.

## Review checklist

- [ ] `AdminPage` is loaded via `React.lazy()` and renders inside
      a `<Suspense>`.
- [ ] `LeaderboardTile` is loaded via `React.lazy()` with a local
      `<Suspense>` + `Skeleton` fallback.
- [ ] `npm run build:client` produces a chunk graph where
      `AdminPage` and `LeaderboardTile` are in their own files.
- [ ] Visiting `/admin` for the first time on a cold cache shows
      a brief Skeleton; subsequent visits are instant (cached).
- [ ] `npm run typecheck` passes.

## How to verify

Run `verify-redesign-pr15.bat` from the repo root. It runs:
1. Client typecheck
2. Server typecheck
3. PR 15 wiring check (asserts the lazy imports, the Suspense
   boundaries, and the Skeleton fallbacks are all present)