# TrustCal — Frontend Redesign Plan

> Generated after auditing `client/src/App.tsx`, `components/layout/AppShell.tsx`,
> `components/sidebar/Sidebar.tsx`, and `styles/global.css` (lines 1–600).
> Three skills were recommended (frontend-design, redesign-existing-projects,
> web-design-guidelines); install via `.agents/install-redesign-skills.bat`.

## TL;DR

TrustCal already has a **legitimate, well-named design system** (Phase B tokens,
dark/light themes, semantic aliases, motion easings, control hit-targets). The
problem is not the foundation — it is **adoption**: most components still bypass
the tokens and write their own values, which produces the inconsistent feel.
The plan is therefore a **"tokenise + harmonise"** redesign, not a visual
overhaul. We will:

1. Codify the design language that already exists in `:root`.
2. Sweep the rest of the codebase to consume those tokens (not invent new ones).
3. Compose the existing primitive library (`client/src/components/ui/`) into the
   few places still rolling their own DOM.
4. Add the motion + hierarchy polish that the foundation allows but nothing yet
   uses.

This is the path `redesign-existing-projects` calls "augment, don't replace".

---

## What I found in the code

### The good (keep)
- **Color & theme** — `--bg`, `--surface`, `--primary`, `--accent`, semantic
  aliases (`--text-1/2/3`, `--border-1/2`, `--surface-1/2/3`) all defined; dark
  theme mirrors them. A11y-grade `color-mix()` already in use. **Don't touch.**
- **Typography** — Plus Jakarta Sans with `ss01`/`cv11` stylistic sets,
  comfortable line-heights, six-step scale (`--font-xs..3xl`). **Don't touch.**
- **Spacing & radius** — 4 px spacing scale (`--sp-1..8`), five-step radius
  scale (`--radius-xs..xl` + `--radius-pill`). **Don't touch.**
- **Motion** — three durations + two named easings, ready to use. **Underused —
  this is opportunity #1.**
- **Layout grid** — `AppShell` already has three variants
  (`solo | no-intel | no-sidebar`) and a `SidebarDrawer` for mobile. The
  hamburger/drawer path is the right pattern. **Keep.**
- **Accessibility** — `aria-current="page"`, route announcer, `aria-live` on
  the announcer, `prefers-reduced-motion` is not yet checked. **Extend.**

### The gaps (fix)

| # | Gap | Evidence |
|---|-----|----------|
| 1 | **Magic numbers everywhere** | Inline `padding: 32`, `height: 100vh`, `gap: 12` in JSX. No token consumed. |
| 2 | **Five "section title" patterns** | `.section-title`, `.intel-section`, `.sidebar-section__label`, `.eyebrow`, and ad-hoc `text-transform: uppercase` in components. |
| 3 | **Four "card" variants** | `.card`, `.card.error-card`, `.teacher-page .card`, and inline `style={{...}}` ones in pages. |
| 4 | **Two input styles** | `input/textarea/select` in global, but pages sometimes use `<input className="…">` with inline styles. |
| 5 | **Iconography is heterogeneous** | `Icons` exists; some pages still render emoji or inline SVG strings. |
| 6 | **No focus ring system** | `input:focus` only sets `border-color`. No visible focus on buttons or `row` links. |
| 7 | **No motion in the system** | Tokens exist; nothing uses `--dur-base` / `--ease-standard` except hover `.15s ease` literals. |
| 8 | **Sidebar is dense on mobile** | 264 px width is hardcoded; no collapse to icons, no grouping of recent chats. |
| 9 | **Intelligence panel is a hard 320 px column** | Cramped at 1120–1300 px viewports, wastes space > 1600 px. |
| 10 | **No `prefers-reduced-motion` respect** | Every transition is unconditional. |

---

## The plan — five phases, each shippable

### Phase 1 — Lock the design language (1 PR)
**Goal:** the system tokens become the single source of truth and the lint
catches drift.

1. Add an ESLint rule (or `stylelint-declaration-strict-value` if you adopt it)
   that flags raw hex / px in component CSS. Comment in the rule.
2. Promote the "primitive" sub-system to **typed** constants:
   `client/src/lib/design-tokens.ts` re-exports the CSS variables as a TS
   const so non-CSS contexts (canvas, charts) can read the same values.
3. Document the tokens in a `client/src/styles/TOKENS.md` (short — one page).

### Phase 2 — Compose the primitive library (2 PRs)
**Goal:** every page renders through primitives; ad-hoc `<div style>` is gone.

1. Audit every JSX `style={…}` occurrence (`Grep` for `style={{`) and route
   each one to either a primitive (`<Card>`, `<Stack>`, `<Inline>`, `<Field>`)
   or a token (`var(--sp-3)`).
2. Pick **one section title pattern** and migrate all five. The candidate is
   `.section-title` (already in global) — extend it with optional `eyebrow`
   modifier and an `icon` slot, then replace the four others.
3. Pick **one card pattern**: extend `.card` with `tone="info|success|warning|danger"`
   and `padding="sm|md|lg"`. Replace `.error-card` and ad-hoc inline cards.
4. Pick **one input pattern**: a `<Field label="…" hint="…" error="…">` primitive
   that wraps `label + input + hint + error`. Phase 8 already has it
   (`@/components/ui`); confirm coverage.

### Phase 3 — Visual & motion polish (2 PRs)
**Goal:** the app feels deliberate, not assembled.

1. **Focus rings.** Add a global `:focus-visible` rule that uses `--accent` at
   `outline 2px solid` with `outline-offset: 2px` — covers buttons, links,
   rows. Keep the existing `input:focus` border change for affordance.
2. **Hover & active states** consume motion tokens. Replace the dozen
   `transition: … 0.15s ease` literals with `var(--dur-fast) var(--ease-standard)`.
3. **Page transitions.** Wrap `AppShell`'s `<main>` content in a tiny
   `<RouteTransition>` that adds a 120 ms opacity + 4 px translate on
   `route.name` change. Honor `prefers-reduced-motion: reduce` by collapsing
   to a 1 ms swap.
4. **Sidebar density modes.** Add a `data-density="comfortable|compact"` to
   `.sidebar`. Compact reduces row padding from 9 → 6 px and hides the
   section label count badge. Persist in `localStorage` as `tc_sidebar_density`.
5. **Intelligence panel responsive width.** Replace the fixed 320 px with
   `clamp(280px, 22vw, 360px)`. At < 1300 px, the panel already collapses via
   the existing media query — that stays.
6. **Brand mark** — the current `T` block is good. Add a real SVG logomark
   (optional, can be deferred) and use it on the SignIn page so the brand is
   consistent end-to-end.

### Phase 4 — Layout & information architecture (1–2 PRs)
**Goal:** the IA feels intentional.

1. **Student home** is currently a single page (`StudentHomePage`). Surface a
   **welcome panel + "Continue where you left off"** (last chat, last practice
   attempt) + **at-risk card** (uses existing at-risk engine from Phase 7).
2. **Teacher dashboard** has 5 sidebar rows. Add a **tab strip** at the top of
   each teacher page so the active section is also obvious inside the page,
   not only in the sidebar (parity with the role gating work in Phase 6).
3. **Empty states** — every list (`chats`, `resources`, `students`, `announcements`)
   gets a deliberate empty state with illustration + 1-line copy + primary CTA.
   Most already have one (e.g. `sidebar-empty`); copy the pattern to
   `ResourcesEmpty`, `StudentsEmpty`, `AssignmentsEmpty`.
4. **Confirm dialog tone** — the `ConfirmDialog` already accepts a `tone` prop
   (saw `tone="danger"` in Sidebar). Make sure all destructive flows (delete
   chat, delete resource, drop student from cohort, delete assignment) use
   `tone="danger"`.

### Phase 5 — Accessibility & performance pass (1 PR)
**Goal:** match the standard the foundation already implies.

1. **`prefers-reduced-motion`** — single global guard:
   ```css
   @media (prefers-reduced-motion: reduce) {
     *, *::before, *::after {
       animation-duration: 1ms !important;
       transition-duration: 1ms !important;
     }
   }
   ```
2. **Color contrast audit** — `--text-3` on `--bg` in light mode and
   `--text-3` on `--bg` in dark mode. Both are tertiary labels; if they fail
   AA, darken/lighten until they pass.
3. **Keyboard order** in the chat composer and the intelligence panel — the
   existing `tabindex` is implicit; verify with a keyboard-only pass.
4. **Bundle** — every component import path I saw uses `@/components/...` and
   `@shared/...`. After Phase 2, run `vite-bundle-visualizer` and report the
   top three chunks; lazy-load the audiobook player, the leaderboard tile, and
   the admin console (they are route-scoped and rarely needed together).

---

## Specific file-by-file changes (Phase 2 starter)

These are the small, low-risk edits you can make today to start the migration:

| File | Current | Replace with |
|------|---------|--------------|
| `client/src/App.tsx:130` | inline `style={{ display: 'grid', placeItems: 'center', height: '100vh' }}` | `<CenteredFill>` primitive (new, 8 lines) |
| `client/src/App.tsx:131` | `style={{ padding: 32, display: 'flex', gap: 12, alignItems: 'center' }}` | `<Card padding="lg" tone="neutral">` |
| `client/src/App.tsx:154` (×2) | `.teacher-page .card.error-card` | `<Card tone="danger" padding="lg">` |
| `client/src/components/sidebar/Sidebar.tsx:165-213` | five nearly identical `<button class="row">` blocks | `<NavRow icon=… label=… to=… badge=… />` primitive |
| `client/src/styles/global.css:380-410` | the `display:none` / `display:flex` toggle for sidebar | already fine — leave |

For each migration, the QA gate is `npm run typecheck` + a visual screenshot at
`1280×800` and `390×844` (iPhone 14 size, since the mobile breakpoints are at
760 px). The frontend QA harness in `.qa/run.js` is the regression net — run
`/qa-rerun` after each phase per PUKU.md's gotcha about CSS regressions.

---

## What I did NOT change (deliberate)

- The **color palette** (brown + teal). It is distinctive and committed to;
  changing it now is brand churn, not design improvement.
- The **AppShell 3-column grid**. It is the right structure; only the
  intelligence column width wants responsiveness (Phase 3.5).
- The **icon set**. If there are inconsistencies, they want an audit, not a
  swap.
- The **hash router**. Out of scope for a visual redesign.

---

## Acceptance criteria for "redesign done"

- [ ] No JSX `style={…}` outside the few exceptions documented in TOKENS.md
      (e.g. dynamic `width` from computed values).
- [ ] All section titles, cards, inputs go through primitives.
- [ ] `prefers-reduced-motion: reduce` collapses every transition to ≤ 1 ms.
- [ ] Focus ring is visible on every interactive element at all viewports.
- [ ] All empty states have a deliberate illustration + CTA.
- [ ] `.qa/run.js` still passes at all three viewports (1280, 768, 390).
- [ ] The teacher mobile nav, sidebar drawer, and audiobook player still work
      end-to-end (regression net).
- [ ] Light + dark themes both pass WCAG AA for the new combinations.

---

## Suggested first PR

Open with **Phase 1 + Phase 2 item 1** (no JSX `style={…}` outside an
allowlist). That is the smallest change that pays back everywhere: once
`Card`/`Stack`/`Field` exist as primitives, every later phase is just
consuming them. Avoid the temptation to do a "big reveal" redesign — the
`redesign-existing-projects` skill is explicit that augmentation beats
replacement when the foundation is sound, and TrustCal's foundation is sound.
