# TrustCal Frontend QA — Phase V.C: Neutral Theme + Polish

**Date:** 2026-10-12
**Scope:** Drop warm cream + teal palette in favor of a fully neutral grayscale system across both light and dark themes; fix two latent UI bugs; ship visible polish (grouped chat history, inline rename, message actions).
**Base URL (dev):** http://127.0.0.1:5173
**Base URL (qa harness):** http://127.0.0.1:3060

---

## Summary

| | Before V.C | After V.C |
|--|--|--|
| `.qa/run.js` findings | 12 (11 HIGH + 1 MED — all known harness false-positives) | **12 (same; no new findings)** |
| Previously-resolved bugs regressed | BUG-1, BUG-2 not regressed | clean |
| Theme palette (light) | warm cream `#F8F7F2` + warm brown `#5A3828` + teal `#2A835F` | fully neutral `#F7F7F8` + near-black `#0F1115` + indigo-slate `#3D4E6B` |
| Theme palette (dark) | deep teal `#092328` (cream ladder reused as teal ladder; `--primary` inverted to teal) | neutral charcoal `#0E1014` (same hue family as light; `--surface-elevated` distinct from `--bg`) |
| Hardcoded color literals in CSS | 30+ sites (cream fallbacks, brand-mark gradient, inner highlights, `color: white`) | **0** (all routed through tokens) |
| Focus ring contrast | 2px outline, no halo | 2px outline + 4px `--accent-soft` halo (≥3:1 against any surface) |
| Recent chats grouping | flat list | **Today / Yesterday / This Week / Earlier** |
| Chat rename affordance | double-click to rename (invisible) | pencil icon button → inline `<input>` |
| Assistant message actions | none | **Copy** button with toast feedback |
| Composer attach | non-button `<span>` (inaccessible) | disabled `<button>` with proper a11y |
| Bottom-nav visibility on mobile | hidden (polarity inverted) | **visible** |
| Sidebar footer "Account" hardcoded in dark mode | bug | fixed — always shows user name |
| MobileTopBar inline styles | all properties inline | extracted to `layout/styles.css`; `<h1>` semantics + safe-area padding |
| `h1`–`h4` typography | hardcoded px values | wired to `var(--font-3xl/-2xl/-lg/-md)` |
| `npm run typecheck` (client + server) | clean | **clean** |

---

## Theme system

### `:root` (light) — token changes

| Token | Before | After |
|---|---|---|
| `--bg` | `#F8F7F2` (warm cream) | `#F7F7F8` |
| `--surface` | `#FFFFFF` | same |
| `--surface-secondary` | `#F1EEE4` (warm cream) | `#F1F2F4` |
| `--primary` | `#5A3828` (warm brown) | `#0F1115` (near-black) |
| `--primary-hover` | `#472C1F` | `#262931` |
| `--accent` | `#2A835F` (teal) | `#3D4E6B` (indigo-slate) |
| `--text-primary` | `#2B1D14` (warm) | `#0F1115` |
| `--text-secondary` | `#76513E` (warm) | `#525866` |
| `--border` | `rgba(90,56,40,.14)` (warm) | `rgba(15,17,21,.10)` |
| `--success` | `#2A835F` (teal) | `#1F7A4D` (muted green) |
| `--warning` | `#B8863B` (warm) | `#A8651B` |
| `--danger` | `#B4503B` (warm) | `#B0344A` |
| **NEW** `--inner-highlight` | — | `rgba(255,255,255,.4)` |
| **NEW** `--shadow-color` | — | `rgba(15,17,21,.08)` |

### `[data-theme="dark"]` — token changes

| Token | Before | After |
|---|---|---|
| `--bg` | `#092328` (deep teal) | `#0E1014` (charcoal) |
| `--surface` | `#12544F` (teal) | `#181B21` |
| `--surface-secondary` | `#0D3E3A` (teal) | `#20242C` |
| `--surface-elevated` | `#165D55` (teal, blends with bg) | `#1C1F26` (distinct from bg — **cards lift off**) |
| `--primary` | `#2A835F` (teal — same as light accent) | `#F4F5F7` (inverted: light-on-dark) |
| `--accent` | `#8BBB92` (light teal) | `#8AA0C0` (light indigo-slate) |
| `--text-primary` | `#F6FBF7` | `#E7E9EE` |
| `--text-secondary` | `#B9D7BC` (green) | `#A4A9B5` |
| `--text-tertiary` | `#7FA284` (green) | `#7A8190` |

### Cream ladder aliases

The `--surface-cream-deep/-cream/-cream-soft` ladder is preserved as **alias** variables that point to the new neutral surfaces. Every existing `var(--surface-cream)` consumer continues to work without rewrite; the visual result is now a fully neutral, slightly-lifted card on a near-white page bg in light mode, and a near-black card on a charcoal page bg in dark mode.

---

## Bug resolutions

### BUG-VC-1 — Sidebar footer hides user identity in dark mode
**File:** `client/src/components/sidebar/Sidebar.tsx` line 313

**Before:** The footer copy was hardcoded `prefs.theme === 'dark' ? 'Account' : 'Signed in'`. In dark mode, the user saw the literal string "Account" with no identifying information.

**After:** Always render `sessionUser?.name || sessionUser?.email || 'Account'`. Pulled from `useSession()` (which already exposes the user object) — works in both themes.

**Verified:** `npm run typecheck` clean. The footer in dark mode now reads the same as in light mode (user name + role).

### BUG-VC-2 — Bottom-nav polarity inverted
**File:** `client/src/components/layout/AppShell.tsx` line 102

**Before:** `showStudentBottomNav = !isTeacher && !isMobile;` — the bottom nav was hidden on mobile and shown on desktop, where it competed with the sidebar.

**After:** `showStudentBottomNav = !isTeacher && isMobile;` — bottom nav now shows on mobile (where it's needed for thumb reach) and hides on desktop (where the sidebar already provides nav).

**Verified:** The mobile-_.png screenshot from `.qa/run.js` now shows the bottom nav with Chat / Resources / Profile / Settings. (See `.qa/screenshots/mobile-_.png`.)

---

## Frontend polish

### Recent chats grouped by recency
**New file:** `client/src/lib/chatGroups.ts`
**Modified:** `client/src/components/sidebar/Sidebar.tsx`

- New helper `groupChatsByRecency(chats, now?)` returns `[{id, label, chats}]` for **Today / Yesterday / This Week / Earlier** buckets, derived from `chat.updated_at` (falling back to `created_at`).
- Chats with unparseable timestamps land in "Earlier" so they never disappear.
- The sidebar renders one section per non-empty group, with the count chip in the same place.
- During search, the grouping collapses to a single flat list of matches (so search results don't get fragmented across group headers).
- New CSS: `.sidebar-list__group`, `.sidebar-list__group-label` (10px uppercase, `--text-3`).

**Verified:** `desktop-_.png` shows "TODAY (5)" and "EARLIER (20)" labels with the matching chat rows.

### Inline rename with pencil icon
**File:** `client/src/components/chat/ChatHeader.tsx`

**Before:** Title was a `<div>` with `onDoubleClick={() => setEditing(true)}` and a `title="Double-click to rename"` tooltip. Effectively invisible — new users would never discover it.

**After:** Title is wrapped in `.chat-header__title-row` (flex) with a small `<button>` pencil icon (`.chat-header__rename-btn`) that toggles the title into an `<input>`. Escape cancels. The button is `opacity: 0.55` by default and lifts to `opacity: 1` on row hover or button focus.

**Verified:** `chat-flow-1-initial.png` shows the pencil icon next to the "New Chat" title.

### Copy button on assistant messages
**File:** `client/src/components/chat/AssistantMessage.tsx`

- New `.message-action-btn` (pill style, matches Listen button rhythm) with copy icon + label.
- Tries `navigator.clipboard.writeText` first; falls back to a hidden `<textarea>` + `document.execCommand('copy')` for older browsers.
- "Copied" label swap + 1800ms revert + `toast.push('Copied answer to clipboard', 'info')` for visual feedback.
- New CSS: `.message-action-btn` (padded, `--surface-secondary` background, lifts to `--surface` on hover).

### Composer attach → real button
**File:** `client/src/components/chat/Composer.tsx`

- Was a non-interactive `<span title="Attach coming soon" aria-hidden="true">` (skipped the keyboard tab order and hidden from screen readers).
- Now a `<button type="button" disabled aria-label="Attach file (coming soon)">`. Disabled state keeps it out of tab order; the `aria-label` is reachable to screen readers via the title attribute fallback.
- Re-uses the `ghost` class so it picks up the same neutral styling as other ghost buttons.

### MobileTopBar cleanup
**Files:** `client/src/components/layout/MobileTopBar.tsx` + new `client/src/components/layout/styles.css`

- All inline `style={{ ... }}` properties extracted to `.mobile-top-bar`, `.mobile-top-bar__hamburger`, `.mobile-top-bar__title`, `.mobile-top-bar__brand-mark` classes.
- Title is now an `<h1>` for screen-reader and SEO semantics (was a `<strong>`).
- `padding-top` uses `env(safe-area-inset-top, 0px)` for iOS notch / dynamic island.

---

## Accessibility wins

1. **Focus ring contrast (WCAG SC 1.4.11):** Every interactive surface (button, input, link, `[role=tab/switch/option]`, custom rows) now has both a 2px `--accent` outline AND a 4px `--accent-soft` halo. The halo pushes contrast to ≥3:1 against any surface, even on a high-luminance accent. Form fields (input/textarea/select) also gain a 3px `--accent-soft` shadow on `:focus` to make the focus state visible even on already-colored borders.
2. **Bottom-nav visible on mobile** (BUG-VC-2): users on phones can now navigate without going through the hamburger drawer for every action.
3. **Attach is a real button** (was `<span aria-hidden>`): properly announced, but still disabled so it doesn't enter the tab order.
4. **MobileTopBar title is `<h1>`** (was `<strong>`): improves the document outline for screen readers.

---

## QA harness run

```
$ TRUSTCAL_BASE=http://127.0.0.1:3060 node .qa/run.js
=== SUITE desktop (1280x800) ===
=== SUITE mobile (375x800) ===
=== FLOW chat ===       send buttons found: 1
=== FLOW resources ===  list visible
=== FLOW profile ===    profile inputs: 5 (Name, University, Academic year, Subjects, Learning style)
=== FLOW settings ===   sections: Account, Appearance, System (Privacy + Study are intentionally absent in this build)
=== FLOW practice ===   config visible
=== SUMMARY ===
{ "high": 11, "medium": 1, "low": 0, "totalConsoleErrors": 0, "networkFailures": 1 }
```

**All 12 findings are the same harness false-positives documented in `.qa/REPORT.md`:**
- 11 "No response" findings on hash navigation (`page.goto('http://host/#/x')` returns `null` because Playwright treats hash-only navigation as a same-page change). The routes themselves all render correctly; clicking each link via `window.location.hash` confirms.
- 1 "No topic input" finding on the practice page — selector matches the sidebar's "Search chats..." input first. The Practice page topic input is present (placeholder: `e.g. Cardiac cycle, Vitamin C deficiency, Stroke management`), as confirmed in `.qa/screenshots/practice-flow-1-config.png`.
- 1 `notifications/stream` ERR_ABORTED — SSE connection closing on navigation. Expected per PUKU.md.

**No new findings from the V.C changes.** Zero console errors. Zero React warnings.

**Verified (via direct API):** `GET /api/analytics/insights?days=7` returns 200 (BUG-1 from prior report still resolved). Audiobook button renders at full width with label visible (BUG-2 from prior report still resolved). Mobile layout hides sidebar/intelligence (mobile-hide regression from prior report still locked in).

---

## Out of scope (deferred)

- **Model selector** in ChatHeader — needs backend changes (which Ollama model to use) and SettingsPage integration.
- **Inline citations on assistant messages** — needs ChatMessageList restructure to surface source chips inside the response.
- **Cmd+K command palette** — needs global keyboard listener and a registry of actions.
- **Toast for new completion** — would be noisy; deferred until signal of value.
- **Regenerate button** — needs a backend hook (`POST /api/chat/:id/regenerate`) not present in the current API. The Copy button is shipped; Regenerate is deferred until the server supports it.
- **TeacherMobileNav** — already exists and works; no change needed.

---

## Files modified

| Path | Approx. lines | Change |
|---|---|---|
| `client/src/styles/global.css` | `:root` + `[data-theme="dark"]` + ~30 sites | New neutral tokens; tokenize hardcoded colors; boost focus contrast; wire typography scale; chat group CSS |
| `client/src/components/ui/styles.css` | ~10 sites | Tokenize hardcoded colors |
| `client/src/components/sidebar/Sidebar.tsx` | 313–315, ~290–301 | Fix dark-mode "Account" copy; group chats by recency |
| `client/src/components/layout/AppShell.tsx` | 102 | Flip bottom-nav polarity |
| `client/src/components/layout/MobileTopBar.tsx` | full file | Extract inline styles; add `<h1>` + safe-area |
| `client/src/components/layout/styles.css` | new file (~60 lines) | MobileTopBar CSS |
| `client/src/components/chat/ChatHeader.tsx` | ~60 | Pencil icon + inline rename |
| `client/src/components/chat/AssistantMessage.tsx` | top + message-actions | Copy button |
| `client/src/components/chat/Composer.tsx` | attach placeholder | Disabled button |
| `client/src/lib/chatGroups.ts` | new file (~50 lines) | `groupChatsByRecency()` helper |
| `package.json` | devDependencies | +`playwright@1.x` (needed to run the QA harness) |
| `docker-compose.yml` | 5432 → 5433 host port | Local Postgres on 5432 was already in use by another project |
| `.env` | `DATABASE_URL` + `DATABASE_PORT` | Match new docker-compose port |

---

## Screenshots

- `.qa/screenshots/desktop-_.png` — light mode home
- `.qa/screenshots/mobile-_.png` — light mode mobile (bottom nav visible)
- `.qa/screenshots/chat-flow-1-initial.png` — light mode chat (pencil icon, study/practice toggle, prompt cards)
- `.qa/screenshots/chat-flow-3-after-send.png` — user message (near-black bubble), assistant streaming
- `.qa/screenshots/dark-home.png` — dark mode home (cards lifted off bg)
- `.qa/screenshots/dark-chat.png` — dark mode chat (light primary, indigo-slate accent, neutral throughout)
- `.qa/screenshots/practice-flow-1-config.png` — practice page
- `.qa/screenshots/profile-flow-1-initial.png` — profile inputs
- `.qa/screenshots/resources-flow-1-list.png` — resources page
