import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useSession } from './SessionContext';

/**
 * Phase M.G.5 — single source of truth for "which cohort is the user
 * looking at". Persists to `localStorage` under `tc.cohort` so a refresh
 * keeps the selection; falls back to the first cohort from
 * `useSession().cohorts` when none is stored.
 *
 * Replaces the per-page cohort picker (`<Field><Select>`) so the
 * selection is shared across the three teacher pages that need it
 * (Dashboard, Assignments, Announcements).
 */

const STORAGE_KEY = 'tc.cohort';

export interface CohortState {
  cohortId: string | null;
  setCohortId: (id: string | null) => void;
}

const CohortContext = createContext<CohortState>({
  cohortId: null,
  setCohortId: () => {},
});

export function useCohort(): CohortState {
  return useContext(CohortContext);
}

export function CohortProvider({ children }: { children: React.ReactNode }) {
  const { cohorts } = useSession();
  const [cohortId, setCohortIdState] = useState<string | null>(null);

  // Hydrate from localStorage on mount; auto-pick first cohort when none
  // stored (and the session has loaded at least one).
  useEffect(() => {
    if (cohortId !== null) return;
    if (cohorts.length === 0) return;
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored && cohorts.some((c) => c.id === stored)) {
        setCohortIdState(stored);
        return;
      }
    } catch {
      /* storage may be blocked */
    }
    setCohortIdState(cohorts[0].id);
  }, [cohorts, cohortId]);

  const setCohortId = useCallback((id: string | null) => {
    setCohortIdState(id);
    try {
      if (id) window.localStorage.setItem(STORAGE_KEY, id);
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* storage may be blocked */
    }
  }, []);

  const value = useMemo<CohortState>(
    () => ({ cohortId, setCohortId }),
    [cohortId, setCohortId]
  );

  return <CohortContext.Provider value={value}>{children}</CohortContext.Provider>;
}