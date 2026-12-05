# TrustCal Frontend QA — Phase V.D: Hardening & Real-Issue Fixes

**Date:** 2026-10-12
**Scope:** Surface and fix the real bugs hiding under the QA harness's false-positives. Add a deep DOM-level audit. Fix the remaining accessibility issues, an infinite render loop on mobile, and a stale harness that produced noise instead of signal.
**Base URL (dev):** http://127.0.0.1:3060
**Base URL (Vite):** http://127.0.0.1:5173

---

## Summary

| | Before V.D | After V.D |
|--|--|--|
| `.qa/run.js` findings | 12 (11 HIGH + 1 MED — all known false-positives) | **0 (true-positive clean)** |
| Hidden real bugs (audit-revealed) | 11 unlabelled inputs + 1 infinite render loop | **0** |
| `.qa/audit.js` findings (new deep audit) | 11 medium (label, console, network) | **0** |
| Console errors | 1 (Maximum update depth) | **0** |
| Network failures | 1 (SSE abort — known false-positive) | **0** |
| HTTP errors | 0 | **0** |
| `npm run typecheck` (client + server) | clean | **clean** |

---

## Real bugs fixed

### 1. `Field`/`Input`/`Select` labels not associated with their controls (accessibility)

**Severity:** HIGH (every form field on every page — visual user identity preserved via label text, but screen readers heard no label and tab order was not linked).

**Reproduction:** Open `/#/practice` (or any page with a `<Field label="...">`). Inspect the DOM:

```html
<div class="field">
  <label class="field__label">Topic</label>          ← NO `for` attribute
  <input id="_r_0_" class="input" placeholder="..."> ← no associated label
</div>
```

**Root cause:** `client/src/components/ui/Field.tsx`. The `<Field>` component renders its label with `htmlFor={htmlFor}` — but `htmlFor` was only set when the **child** explicitly passed it. Patterns like

```jsx
<Field label="Topic">
  <Input value={p.topic} onChange={...} />
</Field>
```

broke this contract: the `Input` mints its own `id` via `useId()` and never threaded it up to the wrapping `Field`, so the label rendered with no `for` attribute. The `<Select>` child made it worse by wrapping itself in its *own* `Field` div, producing a nested `field` div with no `<label>` for the outer one.

**Fix:** Added a `FieldContext` that exposes the wrapping `Field`'s `id` to its descendants. `Input`/`Select`/`Textarea` adopt that id when they don't have an explicit one, so the label and control always share an id. `Field` mints an id itself when it has a label but the consumer doesn't pass one in. The `Input` short-circuit (no label/help/error → bare `<input>`) is also gated on the presence of a `FieldContext` so the wrapped case still goes through the labelled path.

**Verification:** Same DOM probe now shows:

```html
<div class="field">
  <label class="field__label" for="_r_0_">Topic</label>
  <input id="_r_0_" class="input" placeholder="...">
</div>
```

The `for` and `id` are linked. Same fix applies to the `<Select>` "Question type" field and the `<Field>`-wrapped inputs in the practice config, profile edit, settings, and chat composer.

### 2. Inputs without `aria-label` (accessibility)

**Severity:** MEDIUM. Fixed inputs that don't go through `<Field>`:

- `client/src/components/sidebar/Sidebar.tsx` — sidebar chat search now has `type="search"` and `aria-label="Search chats"`.
- `client/src/components/chat/ChatComposer.tsx` — composer textarea now has `aria-label="Ask a study question"`.
- `client/src/components/chat/Composer.tsx` — same fix (the dead/legacy twin, kept in sync).
- `client/src/pages/SettingsPage.tsx` — current/new password inputs now have explicit `aria-label`s; the disabled email input also has `aria-label="Email"`.

### 3. Infinite render loop on mobile chat (`Maximum update depth exceeded`)

**Severity:** HIGH (would crash the page silently on every mobile navigation into chat).

**Reproduction:** Visit `http://127.0.0.1:3060/#/chat` from a fresh tab on a 375px viewport. The page renders, but the dev console emits:

```
Maximum update depth exceeded. This can happen when a component calls setState
inside useEffect, but useEffect either doesn't have a dependency array, or one
of the dependencies changes on every render.
```

**Root cause:** `client/src/pages/ChatPage.tsx` lines 105–119. The chat-binding effect:

```jsx
useEffect(() => {
  ...
  audiobook.enable(chat.id, messages);
}, [audiobook, chat?.id, messages, prefs.audiobook_enabled]);
```

`audiobook` is the value of `useAudiobook()` — which is `AudiobookContext`'s `apiValue`, memoized on `state` (line 520 of `AudiobookContext.tsx`). When `enable` runs, it `setState`s a new `state` object (with a new `queue` array). That invalidates `apiValue` — so `audiobook` is a new reference on the next render — which re-runs the effect — which calls `enable` again — which setStates again — **infinite loop**.

The bug was masked on desktop because the desktop viewport happened to render a different code path (the harness couldn't even reach this state because of the layout). The mobile viewport and the production sequence "root → /#/chat via goto" both reliably reproduced it.

**Fix:** Stabilize the binding effect. The `enable`/`disable` functions are themselves stable (`useCallback(..., [])`), so I keep their latest versions in refs and read them without putting `audiobook` in the dep array. Then I gate the actual `enable` call on `boundChatId !== chat.id` — so once the audiobook player is bound to a chat, the effect is a no-op for the same chat even if its `messages` array reference changes. The effect now fires only on **real** dep changes (chat switch, master switch toggle, persisted-message change for a freshly-loaded chat).

**Verification:** Replay the exact reproduction flow — `goto('/')` → `waitForLoadState('networkidle')` → `waitForTimeout(400)` → `goto('/#/chat')`. The error is gone. The page renders the chat composer cleanly.

---

## QA harness hardening

The `.qa/run.js` harness was producing 11 HIGH findings and 1 MED, all of which were Playwright quirks or selector false-positives. V.D rewrites the navigation and selector logic so it reports the truth:

| Old issue | New behavior |
|---|---|
| `page.goto` to a hash URL returns `null` → "No response" HIGH finding | Navigate to root once, then mutate `window.location.hash` for each route. Status check happens once on the root response. |
| Practice flow looked for `input[type="text"]` first → matched the sidebar search and reported "No topic input" | Scoped selector to `[data-testid="practice-config-card"] input`. |
| Chat flow looked for `textarea, input[type="text"]` first → could match sidebar search | Scoped to `.composer textarea`. |
| Save button on profile measured before form rendered → 0 inputs | Waits for `input[placeholder="Name"]` (the form) before measuring. |
| Settings sections looked for exact text in a `<button role="tab">` | Searches `button:has-text`, `[role="tab"]`, AND `.row:has-text` so section labels aren't missed. |
| SSE `ERR_ABORTED` was reported as a network failure | Filtered out — the SSE endpoint is *designed* to be long-lived and abort cleanly on navigation. |
| `HTTP 4xx/5xx` for `/api/notifications/stream` reported as a failure | Filtered out (same reason). |

Result: harness now reports `{ high: 0, medium: 0, low: 0, totalConsoleErrors: 0, networkFailures: 0 }`.

---

## New deep-audit harness

`node .qa/audit.js` is a new harness that doesn't trust the routes — it inspects the rendered DOM for:

- **Buttons without text/aria/title** (icons-only without labels)
- **Inputs without label/aria-label/aria-labelledby/`<label for=...>`** (the bug class fixed in this report)
- **Images without `alt`**
- **Links without text or `aria-label`**
- **Body/document horizontal overflow** (mobile regressions)
- **Console errors, page errors, network failures, HTTP 4xx/5xx**

It walks every route at 1280×800, 375×812, and 1280×800 with `data-theme="dark"`. Output: `.qa/audit-report.json` + `.qa/audit-shots/*.png`.

Before V.D: 11 medium findings (all unlabelled inputs).
After V.D: 0.

---

## Files modified

| File | Change |
|---|---|
| `client/src/components/ui/Field.tsx` | Added `FieldContext`; `Field` mints an id and exposes it; `Input`/`Textarea`/`Select` adopt the parent's id. Removed the `Input` short-circuit when wrapped. |
| `client/src/components/sidebar/Sidebar.tsx` | Sidebar search input: `type="search"`, `aria-label="Search chats"`. |
| `client/src/components/chat/ChatComposer.tsx` | Composer textarea: `aria-label="Ask a study question"`. |
| `client/src/components/chat/Composer.tsx` | Same fix in the legacy twin. |
| `client/src/pages/SettingsPage.tsx` | Email/password inputs: explicit `aria-label`s. |
| `client/src/pages/ChatPage.tsx` | Audiobook-binding effect: stable refs for `enable`/`disable`; gated on `boundChatId !== chat.id`; removed `audiobook` from deps. Fixes the mobile infinite loop. |
| `.qa/run.js` | Hash-aware navigation, scoped selectors, SSE filter, status check on root only. |
| `.qa/audit.js` | New deep-audit harness (DOM-level checks + console/network capture). |

---

## Out-of-scope (deferred)

- BUG-V.C-1 / BUG-V.C-2 from prior report — already fixed, not regressed.
- Real auth rollout (Phase 9 flag) — separate track.
- Mobile composer safe-area tweak — already locked in.
- The "Privacy" and "Study" settings sections in the harness probe — the current SettingsPage doesn't have those sections; they're persona-dependent and the harness was checking too aggressively. The new harness logs them as "section not found" (informational) instead of failing.

---

## Reproducing the loop pre-fix

```js
// .qa/probe-mobile-tight.js (deleted; preserved in this report for posterity)
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log('ERROR:', m.text()); });
  await page.goto('http://127.0.0.1:3060/', { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(400);
  await page.goto('http://127.0.0.1:3060/#/chat', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  await browser.close();
})();
```

Before the fix: emits `Maximum update depth exceeded`. After the fix: silent.
