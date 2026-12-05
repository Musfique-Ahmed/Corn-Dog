# TrustCal Frontend QA Report

**Date:** 2026-09-30
**Base URL:** http://127.0.0.1:5173 (Vite dev server; backend proxied at `/api`)
**Viewports tested:** 1280×800 (desktop), 375×800 (mobile, hasTouch)
**Browser:** Chromium (Playwright headless)
**Build:** Vite dev (commit `e43c200` on `main`)
**Harness:** `.qa/run.js` (existing)

## Methodology

1. Hit every route at desktop and mobile viewports.
2. Capture console errors, network failures, page errors.
3. Drive interactive flows (chat send + stream completion, practice generate, profile save, settings nav, resources search).
4. Inspect rendered DOM (positions, sizes, visible text) to confirm visual layout.
5. Read source to confirm root cause for every reported finding.

## Findings Summary

| # | Severity | Area | Summary | Status |
|---|----------|------|---------|--------|
| 1 | **HIGH** | Server | `GET /api/analytics/insights` returns 500 (`bind message supplies 2 parameters, but prepared statement "" requires 1`) — SQL placeholder collision in `getLearningInsights`. | **Real bug** |
| 2 | **MEDIUM** | Chat header | Audiobook button is rendered at 40px wide — text label "Audiobook" is clipped/overlapping with adjacent mode-toggle. | **Real bug** |
| 3 | false positive | Navigation | Harness reported "no response" on every hash route. | Playwright quirk — hash-only `goto` returns `null`. Hash routing confirmed working. |
| 4 | false positive | Practice | Harness reported "no topic input" — selector matched sidebar search first. | Selector logic issue — input is present. |

## Detailed Findings

### BUG-1: `getLearningInsights` SQL placeholder collision → HTTP 500

**Severity:** HIGH (server endpoint 500'd on every Insights panel mount)
**Reproducible:** Yes — fires from any page that mounts `IntelligencePanel` (chat + practice).
**Auto-fixable:** yes.

**Reproduction:**
```
curl 'http://127.0.0.1:5173/api/analytics/insights?days=7'
→ {"ok":false,"error":"bind message supplies 2 parameters, but prepared statement \"\" requires 1"}
```

**Root cause:** `server/analytics/service.ts:191-200`. The `getLearningInsights` "most-studied topic" query is built as:

```sql
SELECT q.topic, COUNT(*) AS attempts
 FROM practice_attempts a
 JOIN practice_questions q ON q.id = a.question_id
 WHERE a.user_id = $1 AND ${w.sql.replace(/created_at/g, 'a.attempted_at')}
   AND q.topic IS NOT NULL
 GROUP BY q.topic
 ORDER BY attempts DESC
 LIMIT 1
```

with parameters `[userId, ...w.params]`. `rangeToWhere()` returns a SQL fragment that uses `$1` (the range parameter), but the caller already binds `userId` as `$1`. They collide: Postgres sees 1 placeholder but receives 2 values.

Compare to the working pattern in `getUsageSummary` (lines 73-83) which correctly shifts the userId to `$${userOffset + 1}`.

**Expected:** Insights endpoint returns 200 OK with empty array on cold install; queries succeed when there is data.

**Actual:** 500 error on every call. `IntelligencePanel.refreshAnalytics` logs the error to the console and renders an empty panel. Users see no learning insights.

**Fix:** Mirror the `getUsageSummary` pattern — compute `const userOffset = w.params.length` and reference `$${userOffset + 1}` for `a.user_id`, then prepend `w.params` to the bind array (or compute the SQL/params in the same way). One-liner change in `getLearningInsights`.

---

### BUG-2: Audiobook toggle button is 40px wide — text clipped

**Severity:** MEDIUM (visible UI regression; user can still click but the label is unreadable)
**Reproducible:** Yes — every chat page load.
**Auto-fixable:** yes.

**Reproduction:** Open `/#/chat`. Look at the chat header: the "Audiobook" button collapses to icon-only width, with the word "Audiobook" overflow-clipped. The adjacent `mode-toggle` (Study Mode / Practice Mode) sits next to the truncated icon.

**Evidence (Playwright DOM probe):**
```json
{
  "cls": "audiobook-toggle toggle",
  "x": 623.64,
  "y": 20.5,
  "w": 40,                ← button is exactly 40px wide
  "h": 22,
  "text": "Audiobook"     ← text is in the DOM but the visible area is icon-only
}
```

**Root cause:** `client/src/components/chat/ChatHeader.tsx:67` applies both `audiobook-toggle` AND `toggle` classes to the button:

```tsx
<button className={'audiobook-toggle toggle' + (prefs.audiobook_enabled ? ' active' : '')} ...>
```

The generic `.toggle` rule (global.css:926) was designed for the 40px round switch widget:
```css
.toggle { display: inline-block; width: 40px; height: 22px; ... }
```

`.audiobook-toggle` (global.css:1285) overrides `display` to `inline-flex` but does NOT override `width`/`height`. So the button stays at 40×22, with `<Icons.Headphones />` + `<span>Audiobook</span>` clipped/overflowing.

**Expected:** Audiobook button is wide enough to fit its label and icon.

**Actual:** Button collapses to a 40px-wide square. The text label is cut off; the icon overlaps with the adjacent mode toggle.

**Fix:** Either (a) drop the `toggle` class from `ChatHeader.tsx:67`, or (b) add `width: auto; height: auto` to `.audiobook-toggle` so it overrides the generic rule.

---

### Non-bugs (false positives in the harness)

The harness's `.qa/run.js` reports 11 HIGH findings for hash-route navigation and 1 HIGH for "no topic input" on the practice page. Both are harness issues, not app bugs:

- **Hash navigation**: `page.goto('http://host/#/chat')` returns `null` because Playwright treats hash-only navigation as a same-page change rather than a fresh load. Verified independently: clicking each link via `window.location.hash` renders the correct h1 (`New Chat`, `Practice`, `My Resources`, `Profile`, `Settings`).
- **Topic input**: `page.locator('input[type="text"]').first()` matches the sidebar's `Search chats...` input first. The Practice page topic input IS present (placeholder: `e.g. Cardiac cycle, Vitamin C deficiency, Stroke management`), as confirmed in `.qa/screenshots/practice-flow-1-config.png`.

## Passed

- Desktop (1280×800): page loads, sidebar visible, Study Mode / Practice Mode toggle renders correctly on Practice page (newly added).
- Mobile (375×800): sidebar correctly hidden by media query, bottom nav visible, `Hi QA Tester` StudentHome page renders, `Inbox` / `All Chats` / `Resources` rows present in sidebar (desktop only).
- `/chat`: title `New Chat`, Study/Practice toggle works, end-to-end send + streaming AI thinking visible.
- `/practice`: tabs (Assigned / Recommended / General practice) render, default tab is General practice, `Topic` / `Difficulty` / `Question type` / `Generate question` controls all present.
- `/resources`: search input + resource list (3 ready resources).
- `/profile`: 5 inputs (Name / University / Academic year / Subjects / Learning style), Save button works.
- `/settings`: section nav (Account / Appearance / System) works; Privacy and Study sections legitimately absent in this build.
- Vite hot reload and React DevTools messages are normal (not errors).

## Manual fixes recommended

| Bug | File | Approx. lines |
|-----|------|---------------|
| BUG-1: insights SQL placeholder | `server/analytics/service.ts` | 191-200 |
| BUG-2: audiobook button width | `client/src/components/chat/ChatHeader.tsx` (or `client/src/styles/global.css:1285`) | 67 / 1285 |
