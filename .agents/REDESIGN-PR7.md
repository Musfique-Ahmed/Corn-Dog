# Redsign PR 7 — Density-aware sidebar search input

> Phase 7 of the redesign plan (see `REDESIGN-PLAN.md`). PR 6 made the
> recent-chats list density-aware. This PR completes the sidebar's
> compact treatment by also tightening the search input + its
> surrounding margin, so the whole sidebar reads as a single density
> instead of "tight rows + default search + tight list".

## Goals

- The sidebar search input + its wrapper padding + its margin shrink
  in compact mode, matching the ~30% reduction already applied to
  `<NavRow>` and `<ChatListItem>`.
- The single `prefs.sidebar_density` value drives the whole sidebar
  (nav rows, search, recent chats).
- Default `'comfortable'` produces the current visual unchanged.
- Zero behavior change for users on `'comfortable'`.
- Zero backend changes — density is already persisted by PR 5.

## Files changed

### 1. `client/src/components/sidebar/Sidebar.tsx`

- The search wrapper now conditionally applies the
  `sidebar-search--compact` class when density is `'compact'`.
- Also sets `data-density={density}` on the wrapper for test parity
  with `<NavRow>` and `<ChatListItem>`.

### 2. `client/src/styles/global.css`

- New additive section right after the existing
  `.sidebar-search input::placeholder` rule:
  ```css
  .sidebar-search--compact {
    padding: 4px 8px;
    gap: 6px;
    margin: 2px 10px 4px;
  }
  .sidebar-search--compact input { font-size: 12px; }
  ```
- Compact shrinks: wrapper padding (7/10 → 4/8), gap (8 → 6), margin
  (4/14/8 → 2/10/4), input font (13 → 12). Mirrors the same
  proportion used elsewhere in the sidebar's compact treatment.

## Why this PR matters

PR 5 made density a real, persisted preference. PR 6 extended it to
the recent-chats list. Without this PR, the sidebar reads as
"tight rows + default-height search + tight list" when compact is
selected — three different visual densities in one surface. The
search input was the lone holdout. This PR unifies the whole
sidebar around a single density.

## What did NOT change

- The `<NavRow>` primitive is unchanged.
- The `<ChatListItem>` density work from PR 6 is unchanged.
- The persisted preference (`sidebar_density`) is unchanged.
- The route transition, focus ring, motion tokens, and responsive
  rail from PR 3/4 are unchanged.
- The search input's `Icons.Search` icon size is unchanged (14px) —
  shrinking the icon to 12 would force the user to re-tune the
  visual weight of the search affordance, and the icon already
  reads at a comfortable size.

## Follow-ups (deferred to PR 8+)

- **PR 8 — Cmd/Ctrl+Shift+D density shortcut.** Quick toggle without
  leaving the current view.
- **PR 8 — Sidebar empty state density.** The "No chats yet" panel
  could shrink its padding in compact mode for visual consistency.
- **PR 9 — Brand mark + favicon audit.** Defer the visual identity
  work to a later PR; outside the density scope.
- **PR 10 — Storybook for primitives.** Dev tooling; long-running.

## Review checklist

- [ ] `client/src/components/sidebar/Sidebar.tsx` conditionally
      applies `sidebar-search--compact` based on density.
- [ ] `client/src/styles/global.css` has the
      `.sidebar-search--compact` rules right after the existing
      `.sidebar-search input::placeholder` rule.
- [ ] No other consumers of `.sidebar-search` need updating
      (it's only used in Sidebar; verified by reading the file's
      imports).
- [ ] `npm run typecheck` passes for both client and server.

## How to verify

Run `verify-redesign-pr7.bat` from the repo root (or from
`.agents/`). It runs three checks and stops on the first failure:

1. Client typecheck (`npx tsc --noEmit`)
2. Server typecheck (`npx tsc --noEmit -p tsconfig.server.json`)
3. PR 7 wiring check (calls `check-pr7-wiring.ps1` — confirms the
   Sidebar wires the compact class and the CSS rules are in
   `global.css`)