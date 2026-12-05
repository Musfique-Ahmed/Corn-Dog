# Redsign PR 8 — Cmd/Ctrl+Shift+D density shortcut

> Phase 8 of the redesign plan (see `REDESIGN-PLAN.md`). PRs 4–7 made
> the sidebar density-aware. This PR adds the keyboard shortcut that
> lets a power user flip density without leaving the current view
> and **moves the source of truth for density from the server-side
> `UserPreferences` row to per-machine `localStorage`**.

## Why the storage moved to localStorage

PR 5 originally persisted density on the server (`UserPreferences`).
That work was reverted because:

- Density is a pure chrome concern — it never affects anything the
  server cares about (search ranking, RAG, practice grading, etc.).
- Per-machine storage avoids the "I switched personas and my density
  changed" surprise — density follows the keyboard, not the account.
- A new sign-in on a fresh machine gets `comfortable` (the safe
  default), which is what they probably want anyway.
- It removes a write per density toggle. The shortcut is meant to be
  spammed; hammering `/api/user/preferences` is wasteful.

The hook now lives in the client, broadcasts via a CustomEvent so
every `useSidebarDensity()` subscriber on this tab re-renders, and
listens for the browser's `storage` event so toggling density in
tab A also updates tab B.

## Goals

1. Cmd/Ctrl+Shift+D toggles sidebar density from anywhere in the app.
2. The shortcut works on the desktop rail, on the mobile drawer, and
   on full-page routes (settings, profile, etc.) — anywhere.
3. The shortcut announces the new value via the existing toast
   surface so the user gets feedback even if the sidebar is hidden.
4. The shortcut is suppressed when focus is inside an INPUT,
   TEXTAREA, or contentEditable element so it never steals
   keystrokes during normal typing.
5. Density persists across reloads via `localStorage` and across
   tabs via the browser's `storage` event.
6. The `<NavRow>`, `<ChatListItem>`, and search-input compact CSS
   introduced in PRs 4/6/7 keeps working — this PR does not
   touch the visual contract.

## Files changed

### 1. `client/src/lib/useSidebarDensity.ts` (NEW)

A new client-side hook that owns the source of truth.

```ts
export type SidebarDensity = 'comfortable' | 'compact';

const STORAGE_KEY = 'trustcal:sidebar-density';

function readInitial(): SidebarDensity {
  if (typeof window === 'undefined') return 'comfortable';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'comfortable' || raw === 'compact') return raw;
  } catch { /* private mode, etc. */ }
  return 'comfortable';
}

export function useSidebarDensity() {
  const [density, setDensityState] = useState<SidebarDensity>(readInitial);
  // ... storage event listener (cross-tab sync)
  // ... CustomEvent listener (same-tab sync — storage events only
  //     fire for *other* tabs, so we dispatch one ourselves)
  // ... setDensity / toggleDensity callbacks that write to
  //     localStorage AND broadcast a CustomEvent
  return { density, setDensity, toggleDensity };
}
```

Two listeners wired:

- **`storage`** — fires when *another* tab writes to the same key
  via `localStorage.setItem`. Updates state on this tab so density
  toggled in tab A also updates tab B.
- **`trustcal:density-change`** (CustomEvent) — fires when *this*
  tab's setter writes. Updates every other `useSidebarDensity()`
  instance mounted on this tab (the Sidebar and the AppShell both
  mount the hook in this PR) without remounting them.

`setItem` is wrapped in `try/catch` because `localStorage` can
throw in private-browsing modes or when disabled by enterprise
policy; the read path already falls back to `'comfortable'`.

### 2. `client/src/components/sidebar/Sidebar.tsx`

The sidebar now reads density from the local hook, not from
`prefs.sidebar_density`:

```diff
- // Phase 7 — read density from server-side prefs.
- const density = prefs.sidebar_density ?? 'comfortable';
+ // Phase 8 — density is a per-machine localStorage value now.
+ const { density } = useSidebarDensity();
```

The import is the only other change. No CSS, no JSX, no API
surface change. PRs 6/7's wiring still passes density down to
`<NavRow>`, `<ChatListItem>`, and the search input.

### 3. `client/src/components/layout/AppShell.tsx`

The shell now owns the keyboard shortcut. The shortcut handler:

1. Skips when focus is in `INPUT` / `TEXTAREA` / `contentEditable`
   so it doesn't steal keystrokes during normal typing.
2. Skips when `Alt` is held — that's usually a window-manager
   chord on every OS, and we don't want to fight it.
3. Skips when the modifier isn't Cmd (macOS) or Ctrl (everywhere
   else). Plain Shift+D / plain D are not bound.
4. Calls `toggleDensity()` (which writes `localStorage` and
   dispatches the CustomEvent so the Sidebar re-renders).
5. Pushes a toast announcing the new value so the user gets
   feedback on full-page screens where the sidebar is hidden
   (settings, profile, resources, sign-in).

```ts
const toast = useToast();
const { density, toggleDensity } = useSidebarDensity();
const densityRef = React.useRef(density);
useEffect(() => { densityRef.current = density; }, [density]);
useEffect(() => {
  const onKey = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || !e.shiftKey || e.altKey) return;
    if (e.key.toLowerCase() !== 'd') return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
    e.preventDefault();
    const wasCompact = densityRef.current === 'compact';
    toggleDensity();
    toast.push(
      `Sidebar density: ${wasCompact ? 'Comfortable' : 'Compact'}`,
      'info'
    );
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}, [toggleDensity, toast]);
```

`densityRef` mirrors the density value into a ref so the keydown
listener doesn't have to re-register on every toggle. The closure
inside `onKey` reads the fresh value without forcing the effect
to depend on `[density]`.

### 4. `client/src/pages/SettingsPage.tsx` (REVERTED — already restored)

A previous attempt at PR 5 put a Segmented control in
**Settings → Appearance**. That work has been reverted. Density
no longer has any presence in the Settings page; the only way to
change it is the shortcut (and direct localStorage writes for
QA / scripted tests).

## Why this PR matters

Without a shortcut, density is a "change it on day one and never
touch it again" preference. With the shortcut:

- A user previewing a fresh chat list can flip density twice and
  compare without leaving the keyboard.
- A power user who uses the app on a laptop and a desktop can
  pick a density per machine (each has its own `localStorage`).
- New users discover density is configurable without us writing a
  tooltip or a "?" link. The toast is the tutorial.

The shortcut lives in `AppShell` (not the Sidebar) because the
shell is mounted once for the lifetime of the app. The Sidebar
mounts and unmounts as routes change, so putting the listener
there would re-register it on every navigation.

## What did NOT change

- `<NavRow>` density work from PR 4 — unchanged.
- `<ChatListItem>` density work from PR 6 — unchanged.
- Sidebar search input density work from PR 7 — unchanged.
- The CSS in `global.css` — unchanged.
- The shortcut is suppressed in INPUT / TEXTAREA / contentEditable.
  Adding a typing passthrough is a follow-up, not in scope.
- The shortcut is suppressed when Alt is held. Browser / OS chords
  win; this PR doesn't try to override them.
- Storage fallback is `'comfortable'`. We don't try to
  auto-detect the best starting value from the viewport size.

## Follow-ups (deferred to PR 9+)

- **PR 9 — Sidebar empty state density.** The "No chats yet"
  panel could shrink its padding in compact mode for visual
  consistency with the other compact surfaces.
- **PR 9 — Brand mark + favicon audit.** Visual identity work;
  outside the density scope.
- **PR 10 — Storybook for primitives.** Dev tooling; long-running.
- **PR 11 — Sync density toggle to user prefs behind a feature
  flag.** If we ever want server-side persistence again, the hook
  already has the right shape — swap `localStorage` for `api.updatePreferences`.

## Review checklist

- [ ] `client/src/lib/useSidebarDensity.ts` exists with the
      `SidebarDensity` type, `STORAGE_KEY` constant, and a hook
      returning `{ density, setDensity, toggleDensity }`.
- [ ] The hook listens for both the browser `storage` event AND
      a `'trustcal:density-change'` CustomEvent.
- [ ] `Sidebar.tsx` imports `useSidebarDensity` and reads density
      from the hook (not from `prefs.sidebar_density`).
- [ ] `AppShell.tsx` imports `useToast` AND `useSidebarDensity`,
      and has a keydown listener that triggers `toggleDensity()`
      on Cmd/Ctrl+Shift+D.
- [ ] The keydown listener skips when focus is in INPUT / TEXTAREA /
      contentEditable and when Alt is held.
- [ ] `npm run typecheck` passes for both client and server.
- [ ] PRs 4 / 6 / 7 visual wiring is unchanged (NavRow,
      ChatListItem, search all still respect density).

## How to verify

Run `verify-redesign-pr8.bat` from the repo root (or from
`.agents/`). It runs three checks and stops on the first failure:

1. Client typecheck (`npx tsc --noEmit`)
2. Server typecheck (`npx tsc --noEmit -p tsconfig.server.json`)
3. PR 8 wiring check (calls `check-pr8-wiring.ps1` — confirms
   the hook exists, Sidebar imports it, AppShell wires the
   shortcut, and the prior density surfaces still resolve).