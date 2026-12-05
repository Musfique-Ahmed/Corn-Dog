# Redsign PR 13 — `prefers-reduced-motion` global guard

> Phase 5 item 1 of the redesign plan. We add a hard global
> backstop that turns off all CSS-driven motion when the user has
> the OS-level "reduce motion" preference on. The component-level
> rules already had motion baked in via `--dur-fast` / `--dur-base`
> tokens, but a *guarantee* that nothing animates requires a
> blanket override at the bottom of the stylesheet.

## Goals

1. Users with `prefers-reduced-motion: reduce` see zero animation,
   zero transition, and instant scroll behavior across the app.
2. The guard is a true backstop — any per-element rule that
   declares an animation or transition is overridden because the
   backstop's selectors are intentionally broad.
3. The override uses `!important` so future style edits can't
   silently re-enable motion for this audience.
4. Zero new JS — it's a pure CSS addition.

## Files changed

### 1. `client/src/styles/global.css`
- New section at the end of the file:
  ```css
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
      scroll-behavior: auto !important;
    }
  }
  ```
- The `0.01ms` values are intentional: `0` is invalid in some
  animation engines, but `0.01ms` is effectively instant and
  avoids the "animation skipped" warning some assistive tech
  raises when motion is removed mid-transition.
- `scroll-behavior: auto` disables smooth scroll on anchor jumps.

## Why we did not gate by component

Per-component gating is fragile — every new animation has to
remember to check the preference. A global guard wins because:
- It applies to *every* element, including third-party icons and
  future additions.
- It's a single source of truth for the audit log to reference.
- It doesn't require an import in every component file.

The component-level motion tokens (`--dur-fast`, `--dur-base`)
remain in place; for the "default" case they still give the
design system the rhythm the design calls for. The reduced-motion
guard is the safety net, not the primary mechanism.

## What did NOT change

- The motion token system — unchanged.
- `RouteTransition` — unchanged. When reduced motion is active,
  the `0.01ms` override makes the fade effectively instant
  without losing the mount/unmount.
- The `data-density` sidebar transition — it gets reduced too
  via the same global rule.
- Server side — zero changes.

## Review checklist

- [ ] The `@media (prefers-reduced-motion: reduce)` block is at
      the *end* of `global.css` so it wins the cascade.
- [ ] The block uses `!important` on `animation-duration`,
      `animation-iteration-count`, `transition-duration`, and
      `scroll-behavior`.
- [ ] In Chromium devtools' "Emulate CSS prefers-reduced-motion:
      reduce" mode, no element animates.
- [ ] The default mode is unchanged — animations still play.
- [ ] `npm run typecheck` passes (this is a CSS-only PR, but the
      typecheck should still be clean).

## How to verify

Run `verify-redesign-pr13.bat` from the repo root. It runs:
1. Client typecheck
2. Server typecheck
3. PR 13 wiring check (asserts the `@media` block + each
   `!important` override are present at the end of `global.css`)
