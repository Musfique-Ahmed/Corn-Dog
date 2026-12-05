# Redsign PR 11 — Teacher page sub-nav

> Phase 4 item 2 of the redesign plan. Teachers now see a
> horizontal tab strip at the top of every teacher page that mirrors
> the sidebar's teacher navigation. The active item is highlighted,
> and on the student-detail page the parent "Students" tab stays
> active. The strip is hidden on mobile because the existing
> `TeacherMobileNav` already covers the same surface.

## Goals

1. Teachers never lose the "which section am I in" cue when they
   scroll a long page away from the sidebar.
2. Sub-nav is rendered in one place (the app shell) so every teacher
   page gets it for free.
3. The active item uses `aria-current="page"` for screen readers.
4. The strip is a no-op on mobile and for non-teacher roles.
5. Zero new server endpoints.

## Files changed

### 1. `client/src/components/layout/TeacherSubnav.tsx` (new)
- Defines the section list (5 entries: dashboard, students,
  assignments, announcements, notes) with icon + label + hash.
- Reads the current route name from the `Route` prop and uses it
  to pick the active item, mapping `teacher-student` →
  `teacher-students` so the parent tab lights up on a detail page.
- Returns `null` for any role other than `teacher` or `admin`.
- Renders `<nav aria-label="Teacher sections">` with an `<ul>` of
  `<a>` items, the active one carrying `aria-current="page"` and
  the `teacher-subnav__item--active` class.

### 2. `client/src/components/layout/AppShell.tsx`
- Imports `TeacherSubnav` and renders it once between the top bar
  and `<PageBody>`, but only when the current route is a teacher
  route AND the user is a teacher/admin AND the page isn't
  full-screen (the sign-in page hides it).
- One mount point → every teacher page automatically gets the
  strip.

### 3. `client/src/styles/global.css`
- New section:
  - `.teacher-subnav` — sticky horizontal bar with
    `border-bottom: 1px solid var(--border-subtle)` and a soft
    `--bg-elev-1` background.
  - `.teacher-subnav__list` — flex row with a 4px gap and the
    existing `--space-2` horizontal padding.
  - `.teacher-subnav__item` — small uppercase text (font size
    `--font-xs`, weight 500, color `--text-secondary`) that grows
    on hover (`color: var(--text-primary)`).
  - `.teacher-subnav__item--active` — bottom border in
    `--accent-primary`, color `--text-primary`, weight 600.
- Hidden on `@media (max-width: 759px)` because the mobile teacher
  nav already exposes the same sections.

## What did NOT change

- The sidebar — unchanged. The sub-nav is a *supplement*, not a
  replacement; users on desktop keep the vertical nav.
- `TeacherMobileNav` — unchanged. Mobile teachers still navigate
  via the bottom sheet.
- The teacher pages themselves — unchanged. They don't import the
  sub-nav; the shell mounts it for them.
- Server side — zero changes.

## Review checklist

- [ ] `TeacherSubnav` is rendered once, in `AppShell`.
- [ ] The active item is highlighted on every teacher route,
      including the student-detail page (parent tab "Students").
- [ ] The strip is hidden on `TeacherMobileNav` viewports
      (≤ 759px) and for non-teacher roles.
- [ ] The active `<a>` has `aria-current="page"`.
- [ ] Clicking a tab navigates via `href` (no JS handler — keyboard
      and screen-reader users get the same behavior as mouse).
- [ ] `npm run typecheck` passes.

## How to verify

Run `verify-redesign-pr11.bat` from the repo root. It runs:
1. Client typecheck
2. Server typecheck
3. PR 11 wiring check (asserts the new component, the shell
   wiring, and the CSS classes are all present)
