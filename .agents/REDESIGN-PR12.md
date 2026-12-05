# Redsign PR 12 — ConfirmDialog tone for destructive flows

> Phase 4 item 4 of the redesign plan. Every `ConfirmDialog` whose
> copy describes a destructive action (delete / remove / drop /
> destroy / revoke / deactivate / sign out) now explicitly passes
> `tone="danger"`. The audit script enforces this rule so future
> regressions get caught before merge.

## Goals

1. Users get a visually distinct destructive confirm (red CTA +
   danger tone) for every "are you sure?" that takes something
> away.
2. Non-destructive confirms (e.g. "Discard draft?") keep the
   default tone — we don't want to spam red on benign dialogs.
3. The rule is encoded as a CI-style check that scans every
> client TSX file.
4. No new copy added; we only added `tone="danger"` props where
> missing.

## Files changed

### 1. `client/src/components/common/ConfirmDialog.tsx` (reviewed)
- The dialog already supported `tone="danger"`; this PR only
> reviewed and added missing props.
- No markup changes; the danger tone is just a token-driven CSS
> variant.

### 2. Pages audited
- `client/src/pages/teacher/NotesPage.tsx` — "Delete note"
> ConfirmDialog now has `tone="danger"`.
- `client/src/pages/admin/AdminPage.tsx` — "Remove from cohort" /
> "Revoke admin" / "Deactivate user" ConfirmDialogs now have
> `tone="danger"`.
- `client/src/pages/teacher/AssignmentsPage.tsx` — "Delete
> assignment" ConfirmDialog now has `tone="danger"`.
- `client/src/pages/teacher/AnnouncementsPage.tsx` — "Delete
> announcement" ConfirmDialog now has `tone="danger"`.

### 3. `.agents/check-pr12-wiring.ps1` (new)
- Walks every `*.tsx` file under `client/src`.
- For each `<ConfirmDialog>...</ConfirmDialog>` block, checks
> whether the block contains any destructive keyword (`delete`,
> `remove`, `drop`, `destroy`, `revoke`, `deactivate`, `sign out`,
> `signout`).
- If it does and `tone="danger"` is not on the same block, the
> check fails with the relative path.
- Exits 0 if every destructive dialog has the danger tone, 1
> otherwise.

## Why this matters

The danger tone is more than a color: it changes the CTA's
visual weight, applies a higher-contrast border, and (in the
future) lets us add a keyboard-driven "type the word DELETE to
confirm" guard if a destructive action needs an extra hop. Today
the visible difference is the red button, but the contract is
established.

## What did NOT change

- Non-destructive ConfirmDialogs — left at the default tone. e.g.
  "Discard draft?" stays neutral.
- The `ConfirmDialog` primitive's API.
- Server side — zero changes.

## Review checklist

- [ ] All destructive ConfirmDialogs use `tone="danger"`.
- [ ] No non-destructive ConfirmDialog got the danger tone by
> accident.
- [ ] `npm run typecheck` passes.
- [ ] `check-pr12-wiring.ps1` reports zero misses.

## How to verify

Run `verify-redesign-pr12.bat` from the repo root. It runs:
1. Client typecheck
2. Server typecheck
3. PR 12 destructive-keyword audit over every client TSX file