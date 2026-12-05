import { useCallback, useEffect, useState } from 'react';

export type SidebarDensity = 'comfortable' | 'compact';

const STORAGE_KEY = 'trustcal:sidebar-density';

/**
 * Phase 8 — sidebar density hook backed by localStorage.
 *
 * Reads on mount, writes on change, and broadcasts a
 * `trustcal:density-change` CustomEvent so other components (and other
 * tabs via the `storage` event) can re-render when the value flips.
 *
 * Why localStorage instead of a server preference? The density is a
 * pure chrome concern — it never changes anything the server cares
 * about, and a per-machine value avoids the "I switched personas and
 * my density changed" surprise. The Cmd/Ctrl+Shift+D shortcut writes
 * here; the Sidebar reads here.
 *
 * Two listeners are wired:
 *
 *  - `trustcal:density-change` — fired by `setDensity` on this tab so
 *    every hook instance (e.g. the Sidebar) re-renders immediately.
 *  - `storage` — fired by the browser when *another* tab writes to the
 *    same key, so toggling density in tab A also updates tab B.
 */
function readInitial(): SidebarDensity {
  if (typeof window === 'undefined') return 'comfortable';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'comfortable' || raw === 'compact') return raw;
  } catch {
    // localStorage may be disabled (private mode, etc.) — fall through.
  }
  return 'comfortable';
}

export function useSidebarDensity() {
  const [density, setDensityState] = useState<SidebarDensity>(readInitial);

  // Re-read when other tabs change the value.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return;
      const next = e.newValue;
      if (next === 'comfortable' || next === 'compact') {
        setDensityState(next);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Re-read when a CustomEvent from the same tab fires (the storage
  // event only fires for *other* tabs).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onLocal = (e: Event) => {
      const ce = e as CustomEvent<SidebarDensity>;
      if (ce.detail === 'comfortable' || ce.detail === 'compact') {
        setDensityState(ce.detail);
      }
    };
    window.addEventListener('trustcal:density-change', onLocal as EventListener);
    return () =>
      window.removeEventListener('trustcal:density-change', onLocal as EventListener);
  }, []);

  const setDensity = useCallback((next: SidebarDensity) => {
    if (next !== 'comfortable' && next !== 'compact') return;
    setDensityState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore — read path already falls back to 'comfortable'
    }
    window.dispatchEvent(
      new CustomEvent<SidebarDensity>('trustcal:density-change', { detail: next })
    );
  }, []);

  const toggleDensity = useCallback(() => {
    setDensityState((curr) => {
      const next: SidebarDensity = curr === 'compact' ? 'comfortable' : 'compact';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore
      }
      window.dispatchEvent(
        new CustomEvent<SidebarDensity>('trustcal:density-change', { detail: next })
      );
      return next;
    });
  }, []);

  return { density, setDensity, toggleDensity };
}