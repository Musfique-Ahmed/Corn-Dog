# Redsign PR 4 — Route transitions + sidebar density

> Phase 4 of the redesign plan (see `REDESIGN-PLAN.md`). PR 3 polished
> the feel (focus rings, motion tokens, responsive rail). This PR adds
> motion *between* views and a density knob for the sidebar rows.

## Goals

- A subtle, tokenized crossfade when navigating between top-level
  routes. Implemented as a new `<RouteTransition>` primitive so any
  app shell can adopt it.
- A `density` prop on `<NavRow>` (`'comfortable' | 'compact'`) so the
  sidebar can fit more navigation on smaller / denser screens without
  rewriting the entire Sidebar component.
- Default to today's visual (`comfortable` everywhere). The compact
  variant is opt-in per prop until a follow-up PR wires
  `sidebar_density` into `UserPreferences`.
- Zero behavior change for users who don't pass `density="compact"`.
- Zero new dependencies. Zero backend changes.

## Files changed

### 1. `client/src/components/ui/RouteTransition.tsx` (new)

A 30-line wrapper that:

```tsx
<RouteTransition routeKey={route.name}>{renderRoute()}</RouteTransition>
```

- Holds the current `children` in a buffer keyed by `routeKey`.
- When `routeKey` changes, React unmounts the old subtree and mounts
  the new one; the new mount triggers the CSS `@keyframes
  route-enter` animation.
- The wrapper itself uses `display: contents` so it doesn't insert a
  new box into the grid layout — the new page lays out exactly where
  the old one did.
- Respects `prefers-reduced-motion` for free via the existing
  global guard in `client/src/styles/global.css`.

### 2. `client/src/App.tsx`

- Imported `RouteTransition` from the primitive barrel.
- Wrapped `{renderRoute()}` inside `<AppShell>` with
  `<RouteTransition routeKey={route.name}>…</RouteTransition>`.

### 3. `client/src/components/ui/NavRow.tsx`

- Added `density?: 'comfortable' | 'compact'` to `NavRowProps`.
- Default `'comfortable'` (today's padding) — every existing call site
  in the sidebar gets the same visual without changing anything.
- Added a `data-density={density}` attribute so any future CSS
  selector or test can target rows by density without a class
  string match.
- Forwarded `NavRowDensity` type through the barrel
  (`client/src/components/ui/index.ts`).

### 4. `client/src/components/ui/index.ts`

- Re-exported `RouteTransition` + `RouteTransitionProps`.
- Re-exported the new `NavRowDensity` type.

### 5. `client/src/styles/global.css`

Two new additive sections:

**a) Route-transition keyframe (right after the focus-visible block):**

```css
.route-transition {
  display: contents;
}
.route-transition > * {
  animation: route-enter var(--dur-base) var(--ease-emphasized) both;
}
@keyframes route-enter {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
```

`animation-fill-mode: both` keeps the final frame painted so the new
view doesn't briefly flash at the "from" state. The 4px translateY
is intentionally small — a route change should feel like a *settle*,
not a slide.

**b) Compact density for `.row` variants (right after the existing
`.row__right` block):**

```css
.row--default.row--compact {
  padding: 6px 10px;
  font-size: 13px;
  gap: 8px;
}
.row--default.row--compact.active::before {
  top: 5px;
  bottom: 5px;
}
.row--footer.row--compact {
  padding: 5px 10px;
  font-size: 12px;
  gap: 8px;
}
```

The active rail's `top`/`bottom` shrinks by the same amount so the
3px stripe stays visually consistent in compact mode.

## What did NOT change

- No backend contract changes.
- No new third-party packages.
- No new primitives (RouteTransition joins the existing library;
  NavRowDensity extends the existing NavRow).
- All existing call sites of `<NavRow>` are unchanged — the new
  `density` prop is optional with a default that produces the
  current visual.
- The MOBILE-HIDE LOCK block at the bottom of `global.css` is
  untouched.
- The `prefers-reduced-motion` guard is untouched.
- The `AppShell.tsx` `route-announcer` for screen readers still
  fires — it's keyed by `route.name` in AppShell, which is the same
  value we're using for the RouteTransition key.

## Follow-ups (deferred to PR 5+)

- **PR 5 — persist density.** Add `sidebar_density` to
  `UserPreferences`, write a SQL migration, expose a setting in
  `SettingsPage`, propagate via Sidebar so a user preference wins
  over the component default.
- **PR 5 — RouteTransition: cross-fade.** Right now we unmount +
  remount. A future PR could keep both old and new in flight for
  ~100 ms to get a smoother crossfade. Today's version trades
  polish for simplicity (one DOM tree, not two).
- **PR 6 — route-aware motion direction.** Some apps animate
  *forward* (slide in from right) and *back* (slide in from left)
  depending on the navigation history. Hash routing doesn't give
  us that for free; would require a small router-state shim.

## Review checklist

- [ ] `client/src/components/ui/RouteTransition.tsx` exists and
      re-exports through `index.ts`.
- [ ] `client/src/App.tsx` wraps `renderRoute()` with
      `<RouteTransition routeKey={route.name}>`.
- [ ] `client/src/components/ui/NavRow.tsx` has the new
      `density?: NavRowDensity` prop with default `'comfortable'`.
- [ ] `client/src/styles/global.css` has the `@keyframes
      route-enter` block + the `.row--compact` rules.
- [ ] `npm run typecheck` passes for both client and server.
- [ ] No new tests are required for this PR (the visual change is
      CSS-only; route-transition behavior is a single wrapper
      component).

## How to verify

Run `verify-redesign-pr4.bat` from the repo root (or from `.agents/`).
It runs three checks and stops on the first failure:

1. Client typecheck (`npx tsc --noEmit`)
2. Server typecheck (`npx tsc --noEmit -p tsconfig.server.json`)
3. PR 4 wiring check (calls `check-pr4-wiring.ps1` — confirms
   RouteTransition is imported in App.tsx and the
   `@keyframes route-enter` is in global.css)