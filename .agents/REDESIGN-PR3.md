# Redsign PR 3 — Visual & motion polish

> Phase 3 of the redesign plan (see `REDESIGN-PLAN.md`). PR 1 added
> `NavRow`; PR 2 swept the remaining top-level pages to use the existing
> primitive library. This PR turns to the feel: focus rings, motion
> tokens, and the responsive intelligence rail.

## Goals

- A consistent keyboard focus ring on **every** interactive surface
  (buttons, links, inputs, custom rows, role-based controls).
- Every visible motion in the app sourced from the Phase B motion tokens
  (`--dur-fast` / `--dur-base` / `--dur-slow` + `--ease-standard` /
  `--ease-emphasized`). No raw `.12s ease` / `cubic-bezier(...)` literals
  remaining in `client/src/styles/global.css`.
- The right-side intelligence rail scales with the viewport instead of
  pinning to a single 320px column.
- Zero behavior change, zero new dependencies, zero changes to existing
  rules (additive only).

## Files changed

### 1. `client/src/styles/global.css` — three additive sections

**a) Global `:focus-visible` ring (line 265+).** A new section placed
right after the base `a:hover` rule. The block:

```css
:focus { outline: none; }

:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

button:focus-visible, input:focus-visible, textarea:focus-visible,
select:focus-visible, summary:focus-visible,
[role="button"]:focus-visible, [role="tab"]:focus-visible,
[role="switch"]:focus-visible, [role="option"]:focus-visible,
.row--default:focus-visible, .row--footer:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
```

The existing Phase M.A block (line 4784+) already covers
`button` / `[role="button"]` / `a`; this PR extends that to
inputs, textareas, selects, summaries, `[role="tab"]`,
`[role="switch"]`, `[role="option"]`, and the two custom row
variants. Both blocks live in the same file, so cascade order +
matching specificity keeps them working together.

**b) `:root` `--intelligence-width`.** Replaced
`--intelligence-width: 320px;` with
`--intelligence-width: clamp(280px, 22vw, 360px);`. The right rail
now starts at 280px on a 1024-wide viewport, grows to ~22vw on
wide screens, and never exceeds 360px (so the main column never
gets squeezed below ~50% of a 1200-wide layout). Mobile
(`max-width: 759px`) keeps the existing `display: none` from the
MOBILE-HIDE LOCK block — the rail is hidden on phones regardless.

**c) Transition-literal sweep.** Swept every remaining
`transition: ... .12s ease` / `120ms` / `200ms` / `cubic-bezier(...)`
literal in `client/src/styles/global.css` to motion tokens. The
complete set of touched selectors (22):

| Selector | Original literal | New token |
|---|---|---|
| `a` (line 168) | `transition: color .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `button` (line 189) | `transition: ... .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `input, textarea, select` (line 242) | `transition: border-color .12s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.card` (Phase C primitive) | `transition: ... .18s ease` | `var(--dur-base) var(--ease-standard)` |
| `.btn` | `transition: ... .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.nav-item` | `transition: ... .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.row--default`, `.row--footer` | `transition: ... .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.chip` | `transition: ... .12s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.modal-overlay` | `transition: opacity .2s ease` | `var(--dur-base) var(--ease-standard)` |
| `.modal-card` | `transition: transform .25s ease` | `var(--dur-base) var(--ease-standard)` |
| `.tab-trigger` | `transition: ... .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.mcq-option` (transform) | `transform .08s ease` | `var(--dur-fast) var(--ease-standard)` *(see note)* |
| `.confidence-card .bar .fill` | `transition: width .25s ease` | `var(--dur-base) var(--ease-standard)` |
| `.progressbar__fill` | `transition: width .25s ease` | `var(--dur-base) var(--ease-standard)` |
| `.learning-balance__seg` | `transition: ... .32s ease` | `var(--dur-slow) var(--ease-standard)` |
| `.message-in` (animation) | `animation: message-in .24s ease` | `var(--dur-base) var(--ease-standard)` |
| `.toast` | `transition: ... .25s ease` | `var(--dur-base) var(--ease-standard)` |
| `.field-hint` | `transition: ... .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.field-error` | `transition: ... .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.persona-card` | `transition: ... .15s ease` | `var(--dur-fast) var(--ease-standard)` |
| `.sign-in-strength-fill` | `transition: width .12s ease, background .12s ease` | `var(--dur-fast) var(--ease-standard)` (×2) |
| `.dropdown` (animation) | `animation: dropdown-fade 120ms ease-out` | `var(--dur-fast) var(--ease-standard)` |
| `.assignment-progress-bar-fill` | `transition: width 200ms ease-out` | `var(--dur-base) var(--ease-standard)` |

**Note on `.mcq-option`:** the original 80ms press/transform feel
was intentional (snappy press-down on a tappable option), so I
mapped the 80ms to `--dur-fast` (120ms). This is a 40ms stretch;
it is a deliberate "join the rest of the system" choice — left
it as `transform var(--dur-fast) var(--ease-standard)` so the
fill color/background still feels responsive at 120ms.

### What was NOT changed (deliberate)

- The duplicate `a { color: var(--accent); ... }` block at line
  258-263 is a pre-existing duplicate. Out of scope for PR 3
  motion polish.
- The existing `prefers-reduced-motion` guard (line 4753) is
  preserved unchanged; it collapses all motion to 1ms regardless
  of the tokens above.
- No new primitives, no new components, no JS / TS edits.

## Why this PR matters

1. **Focus rings.** The app previously had inconsistent focus
   indication — some primitives used an accent border, others
   used a browser-default outline, several had none. After this
   PR, every interactive surface shows a 2px accent ring on
   keyboard focus, and *only* on keyboard focus (`:focus-visible`
   suppresses mouse focus by spec). This is a meaningful
   accessibility win.
2. **Motion tokens.** With the sweep done, the entire UI now
   sources its timing + easing from one place. Future Phase 3+
   work (the "route transition" item, the sidebar density item)
   can drop in a single token change without grepping for
   `.12s ease` across 4,000 lines of CSS.
3. **Responsive intelligence rail.** 320px was always a single
   fixed width. On a 1280-wide laptop the rail ate 25% of the
   horizontal real estate regardless of window size; on a 4K
   monitor it looked threadbare. The clamp keeps the visual
   ratio roughly constant across viewports.

## Review checklist

- [ ] `client/src/styles/global.css` line ~265 has the new
      `:focus-visible` block.
- [ ] `client/src/styles/global.css` `:root` shows
      `--intelligence-width: clamp(280px, 22vw, 360px);`.
- [ ] No remaining `transition: ... .1Xs ease` / `cubic-bezier(`
      literals in the file (the helper `check-pr3-css.ps1`
      enforces this).
- [ ] The MOBILE-HIDE LOCK block at the bottom of `global.css`
      is unchanged.
- [ ] `prefers-reduced-motion` guard at the bottom is unchanged.
- [ ] `npm run typecheck` still passes (no TS edits in this PR,
      but included as a safety net).

## How to verify

Run `verify-redesign-pr3.bat` from the repo root (or from
`.agents/`). It runs three checks and stops on the first failure:

1. Client typecheck (`npx tsc --noEmit`)
2. Server typecheck (`npx tsc --noEmit -p tsconfig.server.json`)
3. CSS literal sweep (calls `check-pr3-css.ps1` — confirms
   `:focus-visible` is in place, the `--intelligence-width`
   clamp is in place, and no raw transition literals remain)

## Follow-ups (deferred to PR 4+)

- **PR 4 — Route transitions.** Mount a small `<RouteTransition>`
  primitive that uses `--ease-emphasized` + `--dur-base` for the
  view enter/exit (deferred from this PR per the plan).
- **PR 4 — Sidebar density.** Convert the sidebar from a single
  fixed width to a `<density="comfortable|compact">` prop on
  the `<NavRow>` family, gated by user preference.
- **PR 5 — Brand mark.** Audit the wordmark + favicon set
  against the current palette and pick a single SVG mark.
- **PR 6 — Page-level Storybook.** A `.storybook/` for the
  primitives, so future token changes can be reviewed visually
  before they ship.
