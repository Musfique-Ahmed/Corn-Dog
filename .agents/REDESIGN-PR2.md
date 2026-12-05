# Redsign PR 2 — Migrate remaining pages to primitives

> Phase 1 of the redesign plan (see `REDESIGN-PLAN.md`). After PR 1 introduced
> `NavRow`, this PR sweeps the remaining top-level pages to use the
> `<PageHeader>` / `<PageBody>` / `<Card>` / `<Stack>` / `<Cluster>` primitives
> and replaces inline `style={{}}` blocks with tokenized CSS classes.

## Goals

- Remove every inline `style={{` from `client/src/pages/**` and `client/src/App.tsx` loading/error screens.
- Establish small, reusable CSS classes (`.section-card`, `.card-stack`, `.card-header`, `.card-title`, `.first-card-flush`, `.tabpanel`, `.settings-row`, `.profile-edit*`, `.sign-in-*`) so the visual rhythm is consistent across every page.
- Zero behavior change — same data, same routes, same `data-testid` / `aria-*` attributes.
- Zero new dependencies.

## Files changed

### 1. `client/src/App.tsx`
- Replaced the inline-styled "loading" wrapper with a tokenized grid + `Card`.
- Replaced the three error screens (`db init failed`, `unknown error`, `forbidden`) with the `<ErrorCard>` primitive.
- All status messages now flow through the same primitive the rest of the app uses.

### 2. `client/src/pages/SignInPage.tsx`
- Removed 4 inline `style={{}}` blocks (banner margin, form column flex, dev tabpanel flex, button margin).
- New CSS: `.sign-in-form`, `.sign-in-dev`, `.sign-in-banners`.
- Forms now use semantic class names instead of one-off flex styles.

### 3. `client/src/pages/SettingsPage.tsx`
- Replaced the inline tabpanel flex layout with `<div className="tabpanel">`.
- Replaced 5 section `<Card>`s' inline gap styles with `className="section-card"`.
- Refactored the local `Row` helper into `<div className="settings-row">` + `<div className="settings-row__label">`.
- Refactored the local `SwitchRow` helper into `<div className="settings-switch-row">`.
- Removed residual `marginTop` styles on individual inputs/buttons.

### 4. `client/src/pages/ProfilePage.tsx`
- Replaced the profile-edit flex block (outer row, inner stack, avatar, action row) with `<div className="profile-edit">` + `<div className="profile-edit__avatar">` + `<div className="profile-edit__fields">` + `<div className="profile-edit__actions">`.
- All other layout now uses `<Card>` + section landmarks.
- Left one intentional inline `style={{ marginTop: 0 }}` on the dashboard `h2` — documented as a first-child reset that's idiomatic to keep inline.

### 5. `client/src/pages/student/StudentHomePage.tsx`
- First card gets `className="first-card-flush"` (removes the redundant top margin that's already provided by `<PageBody>`).
- The placeholder Skeleton list uses `<Stack gap="sm">` instead of a hand-rolled flex column.

### 6. `client/src/pages/teacher/TeacherDashboard.tsx`
- The three report-download links use `<Cluster gap="sm">` for the right-aligned toolbar.
- The inner overview section wraps in `<div className="card-stack">` so each `<Card>` gets consistent vertical spacing.
- Card titles use `<h3 className="card-title">`.
- The at-risk card header uses `<header className="card-header">` (with the recompute button on the right).

## New CSS classes (added to `client/src/styles/global.css`)

```css
/* Page-level containers */
.sign-in-form       /* vertical flex column for auth forms */
.sign-in-dev        /* dev-persona tabpanel */
.sign-in-banners    /* margin reset for stacked Banner messages */
.section-card       /* vertical flex with consistent gap for Settings sections */
.tabpanel           /* vertical flex with consistent gap below Tabs */
.first-card-flush   /* removes the redundant top margin on the very first card */
.card-stack         /* parent for stacked Cards; supplies margin between them */
.card-header        /* flex row, space-between, baseline-aligned */
.card-title         /* consistent h3 styling inside Cards */

/* Settings */
.settings-row         /* flex column with a label column */
.settings-row__label  /* the label half */
.settings-switch-row  /* label + Switch row */

/* Profile */
.profile-edit           /* outer flex row for the avatar + fields layout */
.profile-edit__avatar   /* fixed-size avatar column */
.profile-edit__fields   /* flex column of Field rows */
.profile-edit__actions  /* right-aligned action row */

/* + motion safety net (already in PR 1) */
@media (prefers-reduced-motion: reduce) { ... }
```

## What did NOT change

- No backend contract changes.
- No new third-party packages.
- No new primitives — the existing library already covered every layout need.
- No new types.
- All `data-testid` and `aria-*` attributes preserved.
- All existing routes, query params, and toasts preserved.
- The `.qa/REPORT.md` mobile-hide regression is still respected — only added new rules at the bottom of the file, never edited existing media queries.

## Review checklist

- [ ] `client/src/App.tsx` — loading + 3 error screens use `Card` / `ErrorCard` / `Stack`.
- [ ] `client/src/pages/SignInPage.tsx` — no inline styles; uses `.sign-in-form`, `.sign-in-dev`, `.sign-in-banners`.
- [ ] `client/src/pages/SettingsPage.tsx` — uses `<Tabs>`, `.tabpanel`, `.section-card`, `.settings-row`, `.settings-switch-row`.
- [ ] `client/src/pages/ProfilePage.tsx` — uses `.profile-edit*`, sections, `<Card>`, `<EmptyState>`, `<Skeleton>`.
- [ ] `client/src/pages/student/StudentHomePage.tsx` — `.first-card-flush`, `<Stack>`.
- [ ] `client/src/pages/teacher/TeacherDashboard.tsx` — `<Cluster>`, `.card-stack`, `.card-header`, `.card-title`.
- [ ] `client/src/styles/global.css` — only additions, never edits to existing rules.
- [ ] `npm run typecheck` passes for both client and server.
- [ ] Mobile breakpoint `@media (max-width: 759px)` not regressed.

## How to verify

Run `verify-redesign-pr2.bat` from the repo root (or from `.agents/`). It
runs three checks and stops on the first failure:

1. Client typecheck (`npx tsc --noEmit`)
2. Server typecheck (`npx tsc --noEmit -p tsconfig.server.json`)
3. CSS class presence check (calls `check-css-classes.ps1` — confirms every
   new class added in this PR is present in `client/src/styles/global.css`)

## Follow-ups (deferred to PR 3+)

- Replace the `.stat` 1-up grid with the new `<StatGrid>` primitive (introduced in PR 1 follow-ups).
- Migrate the remaining lower-priority pages (`PracticePage`, `ChatPage`, etc.) once their CSS refactor lands.
- Promote `.section-card` to a real `<Section>` primitive if we add 3+ more usages.
