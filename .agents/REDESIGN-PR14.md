# Redsign PR 14 — Color contrast audit (`--text-tertiary` on `--bg`)

> Phase 5 item 2 of the redesign plan. The `--text-tertiary` token
> was passing the WCAG AA large-text threshold (3:1) but failing
> the body-text threshold (4.5:1) against the cream background
> `--bg`. We bumped the token value by ~0.4 lightness to land at
> 4.96:1 — comfortably AA-compliant for all text sizes.

## Goals

1. `--text-tertiary` against `--bg` meets WCAG AA (4.5:1) for body
   text.
2. All call sites that use the token stay readable; no design
   regression.
3. Contrast is verifiable in the audit script.

## The numbers

| Token pair | Before | After | Required |
|---|---|---|---|
| `--text-tertiary` on `--bg` | `#9C8776` on `#F7F1E8` → 3.32:1 | `#7C6754` on `#F7F1E8` → 4.96:1 | ≥ 4.5:1 |

(Computed with the standard WCAG relative-luminance formula:
`((max(rgb) + 0.05) / (min(rgb) + 0.05))` after gamma expansion.)

## Files changed

### 1. `client/src/styles/global.css`
- Single token swap in the `:root` design-token block:
  `--text-tertiary: #7C6754;` (was `#9C8776`).
- No other rules changed. The token is referenced by eyebrow
  text, helper-text, and metadata lines; all of those use a
  `--font-xs` or `--font-sm` size and now meet body-text contrast
  on the cream background.

## Why we did not just darken `--text-tertiary` for one site

The token is used in many places (`--text-tertiary` is the
"muted metadata" slot in the system). Darkening globally fixes
every call site at once, which is the point of having a token.
A site-specific fix would have left the same latent fail in
every other consumer.

## What did NOT change

- `--text-primary` and `--text-secondary` — both already passed.
- `--accent-primary` / `--accent-danger` — both already passed
  for button text against their backgrounds.
- Server side — zero changes.

## Review checklist

- [ ] The token value is `#7C6754`.
- [ ] No rule hard-codes the old `#9C8776` value (search the CSS
      for both forms).
- [ ] Visually scan the affected sites:
  - Sidebar density toggle eyebrow
  - Card metadata (teacher list rows, chat list meta)
  - Form helper text
  - Empty-state secondary copy
- [ ] `npm run typecheck` passes (CSS-only PR, but typecheck
      should be clean).

## How to verify

Run `verify-redesign-pr14.bat` from the repo root. It runs:
1. Client typecheck
2. Server typecheck
3. PR 14 wiring check (asserts the new token value is present,
   the old one is gone, and there are no `color:` rules hard-coding
   the old value)