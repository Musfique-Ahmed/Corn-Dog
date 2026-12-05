# Redsign PR 5 — Persist sidebar density

> Phase 5 of the redesign plan (see `REDESIGN-PLAN.md`). PR 4 introduced
> the `density` prop on `<NavRow>` with a per-component default. This
> PR closes the loop: persists the user's choice as a new
> `sidebar_density` preference, surfaces it in Settings → Appearance,
> and wires it through `<Sidebar>` so the choice survives reloads +
> persona switches.

## Goals

- A new `sidebar_density` column on `user_preferences` with the two
  known values (`'comfortable' | 'compact'`) enforced at the DB layer.
- A new `SidebarDensity` union type in `@shared/types` mirrored from
  the client-side `NavRowDensity` so the wire + UI agree on the same
  vocabulary.
- A new segmented control in Settings → Appearance that writes the
  preference through the existing `/api/preferences` PATCH route.
- `<Sidebar>` reads `prefs.sidebar_density` and propagates it as
  `density` on every `<NavRow>`.
- Default value is `'comfortable'` so any user who never opens
  Settings sees today's behavior unchanged.
- Validation: bogus values are rejected with HTTP 400 (not 500).

## Files changed

### 1. `db/migrations/015_sidebar_density.sql` (new)

- Adds `sidebar_density TEXT NOT NULL DEFAULT 'comfortable'` to
  `user_preferences`.
- Adds a `CHECK (sidebar_density IN ('comfortable', 'compact'))`
  constraint via `DO $$ ... ALTER TABLE ... ADD CONSTRAINT` (the
  same idempotent pattern as 014's `users_password_consistent`).
- Wrapped in `BEGIN; ... COMMIT;` to match the 014 pattern.
- Idempotent: `ADD COLUMN IF NOT EXISTS` + constraint existence
  check.

### 2. `shared/types.ts`

- New `SidebarDensity = 'comfortable' | 'compact'` union.
- New `sidebar_density: SidebarDensity` field on `UserPreferences`,
  with a JSDoc comment explaining it drives `<NavRow density>`.

### 3. `server/users/repository.ts`

- Added `sidebar_density: 'comfortable'` to `DEFAULT_PREFS` so any
  read returns a valid value even if the migration hasn't run yet.
- Added `sidebar_density: 'sidebar_density'` to the `map` in
  `updatePreferences` so PATCH requests persist the new field.
- Added an up-front value validation: if `patch.sidebar_density` is
  not one of the two known values, throw an `Error` whose message
  starts with `'Invalid sidebar_density:'`. The route layer turns
  that into a clean HTTP 400 instead of letting the DB CHECK surface
  as a 500.

### 4. `server/routes/user.ts`

- Wrapped `updatePreferences(...)` in a try/catch that maps
  `Invalid sidebar_density:` errors to HTTP 400 (same pattern as
  the existing `Invalid practicing_area` mapping on the
  `/profile` PATCH).

### 5. `client/src/pages/SettingsPage.tsx`

- Added a `Row label="Sidebar density"` entry to the Appearance
  section (right under Theme — chrome density belongs with
  chrome). Uses `<Segmented>` with two options:
  `[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]`.
- Includes a `subtle` helper line: "Compact packs more rows in the
  sidebar with tighter padding."

### 6. `client/src/components/sidebar/Sidebar.tsx`

- Reads `prefs.sidebar_density` once at the top of
  `SidebarContents` as `density: 'comfortable' | 'compact'`.
- The `?? 'comfortable'` is a safety net for any prefs row that
  pre-dates the migration — should never fire in practice because
  the column has NOT NULL DEFAULT, but cheap insurance.
- Added `density={density}` to every `<NavRow>` (11 call sites:
  6 teacher rows, 3 student rows, 2 footer rows, plus the sign-out
  row). Every row gets the same value so the whole sidebar
  switches together.

## Why this PR matters

PR 4 shipped the `<NavRow density>` prop with a hard-coded
`'comfortable'` default. That works, but it means a user who
prefers compact density has to remember to set it on every reload —
not useful. PR 5 turns the prop into a real, persisted preference:
open Settings → Appearance → Sidebar density, pick one, and the
choice survives page reloads, persona switches (Phase 9's
`tc_uid` cookie swap), and DB re-seeds (because the migration's
DEFAULT clause restores `'comfortable'`).

## What did NOT change

- The `<NavRow>` primitive is unchanged — the new prop is still
  optional with the same `'comfortable'` default.
- The `RouteTransition` primitive from PR 4 is unchanged.
- The CSS rules from PR 4 (`.row--default.row--compact` and
  `.row--footer.row--compact`) are unchanged.
- The existing `prefers-reduced-motion` guard, MOBILE-HIDE LOCK
  block, and focus-visible ring are all preserved.
- `ChatListItem` (the per-chat rows in the Recent section) does
  *not* react to density. Out of scope; the chat list has its own
  density pattern and it's not a nav row.

## Follow-ups (deferred to PR 6+)

- **PR 6 — Live preview.** Right now density takes effect on next
  page reload. A small `useEffect` in SettingsPage could mount a
  hidden sidebar sample and swap it for a moment, so the user
  sees the new density without leaving Settings. Low value, but
  nice.
- **PR 6 — Density-aware chat list.** Add density to the
  `ChatListItem` row so compact density also tightens those rows.
- **PR 7 — Keyboard shortcut.** Cmd/Ctrl+Shift+D to toggle density
  without leaving the current view.

## Review checklist

- [ ] `db/migrations/015_sidebar_density.sql` exists and has the
      CHECK constraint.
- [ ] `shared/types.ts` has both `SidebarDensity` and the
      `sidebar_density: SidebarDensity` field.
- [ ] `server/users/repository.ts` has `sidebar_density` in both
      `DEFAULT_PREFS` and the `updatePreferences` map.
- [ ] `server/routes/user.ts` maps `Invalid sidebar_density:` to
      HTTP 400.
- [ ] `client/src/pages/SettingsPage.tsx` shows the Sidebar
      density segmented control in the Appearance section.
- [ ] `client/src/components/sidebar/Sidebar.tsx` reads
      `prefs.sidebar_density` and passes `density={density}` to
      every `<NavRow>`.
- [ ] `npm run typecheck` passes for both client and server.

## How to verify

Run `verify-redesign-pr5.bat` from the repo root (or from
`.agents/`). It runs three checks and stops on the first failure:

1. Client typecheck (`npx tsc --noEmit`)
2. Server typecheck (`npx tsc --noEmit -p tsconfig.server.json`)
3. PR 5 wiring check (calls `check-pr5-wiring.ps1` — confirms the
   migration exists with the right constraint, the shared types
   were extended, the repo + route accept the new field, the
   SettingsPage UI is wired, and every NavRow in Sidebar gets a
   `density` prop)