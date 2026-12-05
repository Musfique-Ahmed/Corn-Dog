# Redsign PR 6 — Density-aware chat list

> Phase 6 of the redesign plan (see `REDESIGN-PLAN.md`). PR 5 made the
> sidebar row density a real, persisted user preference. This PR
> extends the same preference to the recent-chats list inside the
> sidebar so compact density also tightens those rows — finishing the
> loop on PR 4's deferred "density-aware chat list" follow-up.

## Goals

- `<ChatListItem>` accepts a `density?: 'comfortable' | 'compact'`
  prop with the same default as `<NavRow>` (`'comfortable'`).
- The same `prefs.sidebar_density` value drives both the nav rows
  and the chat list — one preference, two surfaces.
- Compact chat rows shrink padding (10/12 → 6/10), font (14 → 13),
  gap (2 → 1), margin-bottom (2 → 1), and the meta line (12 → 11).
  Title row gets a smaller `gap` so the dismiss button stays close
  to the title.
- Default `'comfortable'` produces the current visual unchanged.
- Zero behavior change for users on `'comfortable'`.
- Zero backend changes — density is already persisted by PR 5.

## Files changed

### 1. `client/src/components/layout/ChatListItem.tsx`

- New `ChatListItemDensity = 'comfortable' | 'compact'` type
  (mirror of `NavRowDensity`; not re-exported because chat list is
  an internal surface, not a primitive).
- New `density?: ChatListItemDensity` prop with default
  `'comfortable'`.
- Adds `chat-list-item--compact` class when density is compact
  (parallel to NavRow's `row--compact`).
- Sets `data-density={density}` for test parity with NavRow.
- Memo equality check now also compares `prev.density ===
  next.density` so a density change correctly invalidates the
  memoized row.

### 2. `client/src/styles/global.css`

- New additive section right after the existing `.chat-list-item .meta`
  rule:
  ```css
  .chat-list-item--compact {
    padding: 6px 10px;
    gap: 1px;
    font-size: 13px;
    margin-bottom: 1px;
  }
  .chat-list-item--compact .title { gap: 4px; }
  .chat-list-item--compact .meta { font-size: 11px; }
  ```
- Mirrors the proportion of the `.row--compact` rules from PR 4
  (~30% tighter padding, font down by 1px).

### 3. `client/src/components/sidebar/Sidebar.tsx`

- The `density` local const (added in PR 5) is now also passed to
  every `<ChatListItem>` in the Recent chats section as
  `density={density}`.

## Why this PR matters

PR 5 made density a real preference — but only half the sidebar
listened to it. A user who chose compact density saw a tighter nav
and the same chat list as before. The two halves of the sidebar
should agree. This PR makes them agree.

## What did NOT change

- The `<NavRow>` primitive is unchanged.
- The persisted preference (`sidebar_density`) is unchanged — it's
  read the same way in Sidebar and passed straight through.
- The route transition, focus ring, motion tokens, and responsive
  rail from PR 3/4 are unchanged.
- The `<ChatListItem>` deletion flow (the `x` button, the modal
  confirm) is unchanged.
- The memo structure (`React.memo` with shallow equality) is
  preserved — only the equality check got one new comparison.

## Follow-ups (deferred to PR 7+)

- **PR 7 — Keyboard shortcut.** Cmd/Ctrl+Shift+D to toggle density
  without leaving the current view.
- **PR 7 — Density-aware search input.** The sidebar search field
  could shrink vertically in compact mode to match the row height.
- **PR 8 — Brand mark + favicon.** Defer the visual identity work
  to a later PR; outside the density scope.

## Review checklist

- [ ] `client/src/components/layout/ChatListItem.tsx` has the
      `density` prop with default `'comfortable'`.
- [ ] `client/src/styles/global.css` has the
      `.chat-list-item--compact` rules right after the existing
      `.chat-list-item .meta` rule.
- [ ] `client/src/components/sidebar/Sidebar.tsx` passes
      `density={density}` to every `<ChatListItem>`.
- [ ] No other consumers of `<ChatListItem>` need updating (it's
      only used in Sidebar; verified by reading the file's
      imports).
- [ ] `npm run typecheck` passes for both client and server.

## How to verify

Run `verify-redesign-pr6.bat` from the repo root (or from
`.agents/`). It runs three checks and stops on the first failure:

1. Client typecheck (`npx tsc --noEmit`)
2. Server typecheck (`npx tsc --noEmit -p tsconfig.server.json`)
3. PR 6 wiring check (calls `check-pr6-wiring.ps1` — confirms the
   `density` prop is on ChatListItem, the compact CSS rules are in
   global.css, and the Sidebar wires density through)