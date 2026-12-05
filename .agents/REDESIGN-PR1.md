# PR 1 — Phase 2.0: Compose the primitive library

> First PR of the TrustCal frontend redesign (see `.agents/REDESIGN-PLAN.md`).
> Goal: kill the ad-hoc `<div style>` and raw `<button class="row">` patterns
> in two high-traffic files. Establishes one new primitive (`NavRow`) and
> routes the existing ones (`Card`, `Stack`, `ErrorCard`, `Button`) into
> `App.tsx`.

## Changes

| File | Kind | What |
|---|---|---|
| `client/src/components/ui/NavRow.tsx` | NEW | One-row nav primitive, two variants (`default` for sidebar section, `footer` for sidebar footer). Composes `leftIcon` / `label` / `rightSlot`, sets `aria-current` from `active`, auto-applies the `focus-ring` class. |
| `client/src/components/ui/index.ts` | EDIT | Re-export `NavRow` + `NavRowProps` + `NavRowVariant`. |
| `client/src/styles/global.css` | EDIT | New `.row--default` / `.row--footer` / `.row__label` / `.row__right` rules (compose with the existing `.row` base). Also: `prefers-reduced-motion: reduce` guard (Phase 5 item, lifted up because it pairs naturally with the new motion-token transitions). |
| `client/src/components/sidebar/Sidebar.tsx` | EDIT | Replaced **9** raw `<button className="row">` blocks (5 teacher rows + admin + 3 workspace rows + 2 footer rows + 1 sign-out) with `<NavRow>` instances. Behavior unchanged: same hashes, same icons, same active detection, same unread badge. |
| `client/src/App.tsx` | EDIT | Loading state and the three "not authorized / forbidden" error screens now use `Card` + `Stack` + `ErrorCard` + `Button`. Removed three `<div className="card error-card">` and one inline `style={{ display: 'grid', ... }}` centring pattern (one surviving full-viewport wrapper is documented inline). |

## Why this PR is small

The redesign plan called for the **smallest change that pays back everywhere**.
This PR adds exactly one new primitive (NavRow), migrates 13 call sites across
2 files, and fixes the only "card" inconsistency that lived in `App.tsx`.
No new tokens, no breaking changes, no behavior changes.

## Manual review checklist

- [ ] `npm run typecheck` passes (run `.agents/verify-redesign-pr1.bat`)
- [ ] Sidebar renders identically in light + dark, at 1280 / 768 / 390 px
- [ ] Active rail (3 px accent stripe) still appears on the active row
- [ ] Unread Inbox badge still shows + is announced to screen readers
      (NavRow sets `aria-label` from `badgeLabel`)
- [ ] Tab key cycles through the sidebar in the same order
- [ ] `prefers-reduced-motion: reduce` collapses transitions to 1 ms
- [ ] `data-testid="admin-nav-link"` still present (preserved through `...rest`)

## Risk

Low. The CSS additions are additive — anything that used bare `.row` before
still works because the new `.row--default` / `.row--footer` are independent
classes. The behavior of the buttons is byte-for-byte equivalent (same `onClick`,
same `aria-current` derivation).

## Follow-up PRs (not in this one)

- Migrate the `app-shell` grid inline `style` (none left, but keep an eye).
- Migrate the `SignInPage` inline `style={{ display: 'flex', flexDirection: 'column' }}`.
- Audit the other 12 pages for the same patterns — the migration checklist
  lives in `.agents/REDESIGN-PLAN.md` Phase 2.
