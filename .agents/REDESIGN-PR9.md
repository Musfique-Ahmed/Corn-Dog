# Redsign PR 9 — Empty states for all list pages

> Phase 4 item 3 of the redesign plan. Most list pages already used the
> `<EmptyState>` primitive; this PR brought the four teacher pages
> (`StudentsPage`, `NotesPage`, `AssignmentsPage`, `AnnouncementsPage`)
> and the admin console up to the same level: every empty state now
> has **title + body + icon + (where reachable) primary CTA**.

## Goals

1. Every list page has an empty state with title + body.
2. Where the page exposes a way to create the missing record, the
   empty state also offers a primary CTA pointing at the same handler.
3. The teacher / admin / resource empty states all carry a meaningful
   icon (the matching `<Icons.X>` from the icon set).
4. Zero behavior change for users — only the empty state renders when
   the list is empty, and the CTA just dispatches the same handler
   the page-header button does.

## Files changed

### 1. `client/src/pages/teacher/StudentsPage.tsx`
The empty students panel now carries `<Icons.Users size={28} />`. No
CTA because the page has no add-student flow (that lives in the admin
console).

### 2. `client/src/pages/teacher/NotesPage.tsx`
Added `<Icons.NotePencil size={28} />` + a primary `New note` button
that calls the same `setShowForm(true)` the header button uses.

### 3. `client/src/pages/teacher/AssignmentsPage.tsx`
Same treatment: `<Icons.ClipboardList size={28} />` + `New assignment`
CTA pointing at the same `setShowForm(true)`.

### 4. `client/src/pages/teacher/AnnouncementsPage.tsx`
`<Icons.Megaphone size={28} />` + `New announcement` CTA.

### 5. `client/src/pages/admin/AdminPage.tsx`
Imported `Icons`. Users empty now has `<Icons.Users size={28} />`,
cohorts empty has `<Icons.GraduationCap size={28} />`. No CTA — admin
"create" actions live elsewhere (signup for users, separate cohort
endpoint).

## What did NOT change

- `ResourcesPage`, `InboxPage`, `StudentHomePage`, `AssignedTab` — all
  already had title + body + icon (resources also had the dot-grid
  variant). Untouched.
- The `<EmptyState>` primitive — unchanged.
- Server side — zero changes.
- The empty state copy was not rewritten; this PR only adds icons and
  CTAs.

## Review checklist

- [ ] Every list page renders `<EmptyState title body />` when empty.
- [ ] Pages that have a create flow expose a primary CTA in the empty
      state pointing at the same handler as the page-header button.
- [ ] `npm run typecheck` passes.

## How to verify

Run `verify-redesign-pr9.bat` from the repo root (or from `.agents/`).
It runs three checks:
1. Client typecheck
2. Server typecheck
3. PR 9 wiring check (asserts each teacher + admin empty state has
   title + body + icon)