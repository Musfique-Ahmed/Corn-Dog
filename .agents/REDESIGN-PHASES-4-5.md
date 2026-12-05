# Redsign phases 4 + 5 — index

> This file rolls up phases 4 and 5 of the redesign plan into one
> landing page. The full plan still lives at
> `.agents/REDESIGN-PLAN.md`; this index is just the "what shipped
> in the last two phases" cheat sheet.

## Phase 4 — Student + teacher home polish

| PR | Title | Doc | Verify |
|---|---|---|---|
| 9  | Empty states for list pages | [REDESIGN-PR9.md](REDESIGN-PR9.md)  | `verify-redesign-pr9.bat`  |
| 10 | Student home "Continue where you left off" panel | [REDESIGN-PR10.md](REDESIGN-PR10.md) | `verify-redesign-pr10.bat` |
| 11 | Teacher page sub-nav (horizontal tab strip) | [REDESIGN-PR11.md](REDESIGN-PR11.md) | `verify-redesign-pr11.bat` |
| 12 | ConfirmDialog tone for destructive flows | [REDESIGN-PR12.md](REDESIGN-PR12.md) | `verify-redesign-pr12.bat` |

## Phase 5 — Hardening (motion, contrast, bundle, keyboard)

| PR | Title | Doc | Verify |
|---|---|---|---|
| 13 | `prefers-reduced-motion` global guard | [REDESIGN-PR13.md](REDESIGN-PR13.md) | `verify-redesign-pr13.bat` |
| 14 | Color contrast: `--text-tertiary` on `--bg` | [REDESIGN-PR14.md](REDESIGN-PR14.md) | `verify-redesign-pr14.bat` |
| 15 | Bundle audit + lazy-load route-scoped chunks | [REDESIGN-PR15.md](REDESIGN-PR15.md) | `verify-redesign-pr15.bat` |
| 16 | Keyboard order audit (composer + intelligence) | [REDESIGN-PR16.md](REDESIGN-PR16.md) | `verify-redesign-pr16.bat` |

## How to verify everything in one pass

From the repo root:

```bat
call .agents\verify-redesign-pr9.bat
call .agents\verify-redesign-pr10.bat
call .agents\verify-redesign-pr11.bat
call .agents\verify-redesign-pr12.bat
call .agents\verify-redesign-pr13.bat
call .agents\verify-redesign-pr14.bat
call .agents\verify-redesign-pr15.bat
call .agents\verify-redesign-pr16.bat
```

Each script runs the full typecheck suite (`npx tsc --noEmit`
on the client + `-p tsconfig.server.json` on the server) and
then its own wiring check. The scripts are independent — no
shared state, no setup, no side effects.

## What this means for users

- **Student home** — first thing they see is the welcome panel;
  the "Continue where you left off" panel only renders if they
  have real progress to resume; an at-risk card is queued for a
  follow-up (deferred — the at-risk engine is currently
  cohort-scoped, and the student surface needs a dedicated UX
  pass before it's worth adding).
- **Teacher pages** — every one of them now has a horizontal
  sub-nav mirroring the sidebar; the active section is always
  visible without scrolling back up.
- **List pages** — every empty state has a meaningful icon, and
  every list with a create flow has a primary CTA in its empty
  state.
- **Destructive confirms** — every "are you sure?" that takes
  something away uses the red CTA variant; benign confirms
  ("Discard draft?") stay neutral.
- **Accessibility** — `prefers-reduced-motion` is a true backstop;
  `--text-tertiary` meets WCAG AA body contrast (4.96:1); the
  composer and intelligence panel are tab-order clean and
  landmark-labeled.
- **Bundle** — admin and the leaderboard tile ship in their own
  chunks; the entry drops by ~22 kB gzipped for non-admin
  users.