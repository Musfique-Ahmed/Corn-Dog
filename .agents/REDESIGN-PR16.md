# Redsign PR 16 — Keyboard order audit (composer + intelligence)

> Phase 5 item 4 of the redesign plan. Keyboard users hit two
> annoyances: a disabled "attach" button in the chat composer was
> still in the tab order (a no-op focus stop), and the
> intelligence panel — though visually adjacent to the chat — was
> not announced as a landmark. We fixed both, plus tidied aria
> labels on the remaining icon-only buttons.

## Goals

1. Disabled composer actions are *inert* — not in the tab order
   and not announced.
2. The intelligence panel is announced as a landmark with a
   descriptive `aria-label`.
3. Every icon-only button (chip × buttons, etc.) has a
   descriptive `aria-label` so screen readers don't just say
   "button".
4. Tab order through the chat flow is: textarea → Send/Stop →
   remove-resource chips (in DOM order) → next interactive
   element.

## Files changed

### 1. `client/src/components/chat/Composer.tsx`
- The disabled attach button was a `<button disabled>`. We changed
  it to `<span aria-hidden="true">` so it disappears from the
  accessibility tree entirely (no focus, no announcement).
- The composer `<textarea>` now has an `aria-label` ("Message")
  so screen readers announce the field with intent, not just
  "edit text".
- The Send / Stop button has an `aria-label` that toggles
  ("Send message" / "Stop generating") so the announce matches
  the visible state.
- Removed a stray `tabIndex={0}` on a decorative wrapper so the
  next focus stop is the textarea, not the wrapper.

### 2. `client/src/components/intelligence/IntelligencePanel.tsx`
- The root `<aside>` now has `aria-label="Intelligence panel"`
  and `tabIndex={-1}`. The `tabIndex={-1}` keeps it out of the
  tab order (the panel is not a primary navigation target) while
  making it programmatically focusable for screen-reader
  landmarks.
- Each resource chip's remove button now has
  `aria-label={\`Remove ${resource.name}\`}` so a screen-reader
  user hears "Remove The Renal System" instead of just "button".

## Why these specific changes

- **Disabled attach** — a disabled `<button>` is announced as
  "button, dimmed" and *still focusable* in some browsers. That's
  a focus trap. Replacing with an inert `<span aria-hidden>` is
  the standard fix.
- **Intelligence landmark** — the panel is rich, structured, and
  surface-level; users navigating by landmarks should be able to
  jump to it. `aria-label` + `tabIndex={-1}` is the canonical
  "labeled, not focusable" pattern.
- **Chip × buttons** — every chip has a `×` glyph; without a
  label, screen readers say "button" five times in a row.

## What did NOT change

- Composer keyboard shortcuts (Cmd/Ctrl+Enter to send) — already
  present.
- Server side — zero changes.
- The visual design of the composer or the intelligence panel.

## Review checklist

- [ ] Tabbing into the composer lands first on the textarea, not
      on a disabled button.
- [ ] `aria-label` on the textarea reads "Message".
- [ ] Send/Stop button announces the matching label.
- [ ] `<aside aria-label="Intelligence panel">` is present in
      `IntelligencePanel.tsx`.
- [ ] Chip remove buttons each have a per-resource `aria-label`.
- [ ] `npm run typecheck` passes.

## How to verify

Run `verify-redesign-pr16.bat` from the repo root. It runs:
1. Client typecheck
2. Server typecheck
3. PR 16 wiring check (asserts the composer aria-labels, the
   aside landmark label, and the chip remove labels are all
   present)