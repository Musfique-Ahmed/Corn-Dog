import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';

import { SessionProvider, useSession } from '@/context/SessionContext';
import { CohortProvider, useCohort } from '@/context/CohortContext';
import { ToastProvider } from '@/components/common/Toaster';
import { AssignmentsPage } from '@/pages/teacher/AssignmentsPage';
import { AnnouncementsPage } from '@/pages/teacher/AnnouncementsPage';
import { CohortPicker } from '@/components/layout/CohortPicker';

/**
 * F4-T1 — the cohort context is mounted.
 *
 * The defect: `<CohortProvider>` existed and was correct, and it was
 * **never mounted**. `useCohort()` therefore returned the context's
 * default — `{ cohortId: null }` — in every component that read it.
 *
 * The consequences on the two teacher pages were not subtle:
 *
 *   - `AssignmentsPage` began its load with `if (!cohortId) return;`,
 *     so it never fetched the assignments at all;
 *   - `AnnouncementsPage` filtered its list by `cohortId`, so it
 *     showed nothing;
 *   - the "New assignment" button was `disabled={!cohortId}`, so it
 *     could never be pressed.
 *
 * A teacher with a cohort saw empty pages and a dead button.
 *
 * The properties pinned here:
 *
 *   1. The assignments page shows a cohort's assignments.
 *   2. The assignments page names the cohort.
 *   3. The announcements page shows a cohort's announcements.
 *   4. The two primary actions are enabled once a cohort is selected.
 *   5. Selecting a second cohort reloads the content for that cohort.
 *   6. The cohort picker shows the selected cohort as the current one.
 */

/**
 * A route handler.
 */
type RouteHandler = (init?: RequestInit) => { status: number; body?: unknown };

/**
 * Installs a fetch double that answers by path.
 */
function stubFetchByPath(routes: Record<string, RouteHandler>) {
  const calls: string[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    const path = url.replace('/api', '');
    calls.push(path);
    const handler = routes[path];
    const result = handler
      ? handler(init)
      : { status: 404, body: { ok: false, error: 'not found' } };
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => result.body ?? {},
    } as unknown as Response;
  });
  vi.stubGlobal('fetch', impl);
  return { calls, impl };
}

/**
 * Two cohorts for the teacher to choose between.
 */
const COHORTS = [
  { id: 'cohort-a', name: 'Cohort Alpha', member_role: 'teacher' as const },
  { id: 'cohort-b', name: 'Cohort Beta', member_role: 'teacher' as const },
];

/**
 * A signed-in teacher.
 */
const TEACHER_SESSION = {
  user: {
    id: 'u-1',
    email: 'teacher@example.test',
    name: 'Dr Teacher',
    role: 'teacher' as const,
  },
  role: 'teacher' as const,
  cohorts: COHORTS,
};

/**
 * An assignment in cohort A.
 */
const ASSIGNMENT_A = {
  id: 'a-1',
  cohort_id: 'cohort-a',
  teacher_id: 'u-1',
  title: 'Cardiology Review',
  description: 'Review the cardiac cycle',
  topic: 'cardiology',
  difficulty: 'medium',
  question_type: 'sba',
  status: 'active',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

/**
 * An assignment in cohort B.
 */
const ASSIGNMENT_B = {
  ...ASSIGNMENT_A,
  id: 'a-2',
  cohort_id: 'cohort-b',
  title: 'Neuroanatomy Review',
  topic: 'neuroanatomy',
};

/**
 * An announcement in cohort A.
 */
const ANNOUNCEMENT_A = {
  id: 'n-1',
  cohort_id: 'cohort-a',
  teacher_id: 'u-1',
  title: 'Exam week schedule',
  body: 'The mock exam is on Friday.',
  created_at: '2026-01-01T00:00:00.000Z',
};

/**
 * An announcement in cohort B.
 */
const ANNOUNCEMENT_B = {
  ...ANNOUNCEMENT_A,
  id: 'n-2',
  cohort_id: 'cohort-b',
  title: 'Reading week schedule',
  body: 'Submit your essays by Tuesday.',
};

/**
 * The routes the teacher pages use.
 */
function teacherRoutes(): Record<string, RouteHandler> {
  return {
    '/auth/bootstrap': () => ({ status: 200, body: TEACHER_SESSION }),
    '/auth/dev-enabled': () => ({ status: 200, body: { dev_enabled: false } }),
    '/assignments/cohort/cohort-a': () => ({ status: 200, body: [ASSIGNMENT_A] }),
    '/assignments/cohort/cohort-b': () => ({ status: 200, body: [ASSIGNMENT_B] }),
    '/announcements': () => ({
      status: 200,
      body: [ANNOUNCEMENT_A, ANNOUNCEMENT_B],
    }),
  };
}

/**
 * Renders the teacher pages inside the real session provider and the
 * real cohort provider.
 *
 * **The cohort provider is part of the tree under test.** A test that
 * rendered the pages without it would be testing the defect, not the
 * fix — the pages would show nothing and the test would have to
 * assert that nothing is shown, which is not what the application
 * should do.
 */
function renderTeacherPage(node: React.ReactNode) {
  return render(
    <SessionProvider>
      <CohortProvider>
        <ToastProvider>{node}</ToastProvider>
      </CohortProvider>
    </SessionProvider>
  );
}

/**
 * A component that reports the cohort selection as text.
 */
function CohortProbe() {
  const { cohortId } = useCohort();
  return <span data-testid="cohort-id">{cohortId ?? 'none'}</span>;
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// The application root mounts the provider
// ---------------------------------------------------------------------------

describe('the application root', () => {
  /**
   * The application root's own source, read as text.
   *
   * The defect was **where** the provider was mounted, not how it
   * behaved: the provider was correct and simply absent from the tree.
   * A test that mounted the provider itself — as the tests above do —
   * would keep passing with the provider removed from the root, because
   * the test supplied the thing the root failed to supply.
   *
   * So the root's source is read and checked directly. This is the
   * test that fails when the provider is unmounted again.
   */
  function appSource(): string {
    // The compiled client is not needed; the source is read from the
    // repository. The path is resolved upward so the test works from
    // `dist/server/tests` and from `tests/client` alike.
    let dir = __dirname;
    for (let i = 0; i < 6; i += 1) {
      const candidate = path.join(dir, 'client', 'src', 'App.tsx');
      if (fs.existsSync(candidate)) return fs.readFileSync(candidate, 'utf-8');
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    throw new Error('client/src/App.tsx was not found');
  }

  it('mounts the cohort provider', () => {
    const source = appSource();
    expect(source).toMatch(/import\s+\{[^}]*CohortProvider[^}]*\}\s+from\s+['"].*CohortContext['"]/);
    expect(source).toMatch(/<CohortProvider>/);
  });

  it('mounts the cohort provider inside the session provider', () => {
    // The provider reads the session's cohorts through `useSession()`,
    // so it has to sit inside the session provider. A tree with the
    // order reversed would throw on mount.
    const source = appSource();
    const sessionIndex = source.indexOf('<SessionProvider>');
    const cohortIndex = source.indexOf('<CohortProvider>');
    const sessionCloseIndex = source.indexOf('</SessionProvider>');
    expect(sessionIndex).toBeGreaterThanOrEqual(0);
    expect(cohortIndex).toBeGreaterThan(sessionIndex);
    expect(sessionCloseIndex).toBeGreaterThan(cohortIndex);
  });
});

// ---------------------------------------------------------------------------
// AC-1.1 — the assignments page shows the cohort's assignments
// ---------------------------------------------------------------------------

describe('the assignments page', () => {
  it('shows a cohort\'s assignments', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AssignmentsPage />);

    await waitFor(() => {
      expect(screen.getByText('Cardiology Review')).toBeInTheDocument();
    });
  });

  it('names the cohort', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AssignmentsPage />);

    await waitFor(() => {
      expect(screen.getByText('Cohort Alpha')).toBeInTheDocument();
    });
  });

  it('does not show the other cohort\'s assignments', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AssignmentsPage />);

    await waitFor(() => {
      expect(screen.getByText('Cardiology Review')).toBeInTheDocument();
    });
    expect(screen.queryByText('Neuroanatomy Review')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// AC-1.3 — the announcements page shows the cohort's announcements
// ---------------------------------------------------------------------------

describe('the announcements page', () => {
  it('shows a cohort\'s announcements', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AnnouncementsPage />);

    await waitFor(() => {
      expect(screen.getByText('Exam week schedule')).toBeInTheDocument();
    });
  });

  it('does not show the other cohort\'s announcements', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AnnouncementsPage />);

    await waitFor(() => {
      expect(screen.getByText('Exam week schedule')).toBeInTheDocument();
    });
    expect(screen.queryByText('Reading week schedule')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// AC-1.2 — the primary actions are enabled
// ---------------------------------------------------------------------------

describe('the primary actions', () => {
  it('enables the new-assignment action once a cohort is selected', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AssignmentsPage />);

    await waitFor(() => {
      expect(screen.getByText('Cardiology Review')).toBeInTheDocument();
    });

    const newAssignment = screen.getAllByRole('button', { name: /new assignment/i })[0];
    expect(newAssignment).toBeEnabled();
  });

  it('enables the new-announcement action once a cohort is selected', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AnnouncementsPage />);

    await waitFor(() => {
      expect(screen.getByText('Exam week schedule')).toBeInTheDocument();
    });

    const newAnnouncement = screen.getAllByRole('button', { name: /new announcement/i })[0];
    expect(newAnnouncement).toBeEnabled();
  });
});

// ---------------------------------------------------------------------------
// AC-1.4 — selecting a second cohort reloads the content
// ---------------------------------------------------------------------------

describe('selecting a second cohort', () => {
  it('reloads the assignments for that cohort', async () => {
    const user = userEvent.setup();
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AssignmentsPage />);

    await waitFor(() => {
      expect(screen.getByText('Cardiology Review')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /switch to cohort beta/i }));

    await waitFor(() => {
      expect(screen.getByText('Neuroanatomy Review')).toBeInTheDocument();
    });
    expect(screen.queryByText('Cardiology Review')).not.toBeInTheDocument();
  });

  it('reloads the announcements for that cohort', async () => {
    const user = userEvent.setup();
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<AnnouncementsPage />);

    await waitFor(() => {
      expect(screen.getByText('Exam week schedule')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /switch to cohort beta/i }));

    await waitFor(() => {
      expect(screen.getByText('Reading week schedule')).toBeInTheDocument();
    });
    expect(screen.queryByText('Exam week schedule')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// AC-1.5 — the picker shows the current cohort
// ---------------------------------------------------------------------------

describe('the cohort picker', () => {
  it('shows the selected cohort as the current one', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(
      <>
        <CohortPicker />
        <CohortProbe />
      </>
    );

    await waitFor(() => {
      expect(screen.getByTestId('cohort-id')).toHaveTextContent('cohort-a');
    });

    // The current cohort is the active chip.
    const current = screen.getByRole('button', { name: /switch to cohort alpha/i });
    expect(current).toHaveAttribute('aria-pressed', 'true');
  });

  it('selects the first cohort when none is stored', async () => {
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<CohortProbe />);

    await waitFor(() => {
      expect(screen.getByTestId('cohort-id')).toHaveTextContent('cohort-a');
    });
  });

  it('restores the stored cohort', async () => {
    window.localStorage.setItem('tc.cohort', 'cohort-b');
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<CohortProbe />);

    await waitFor(() => {
      expect(screen.getByTestId('cohort-id')).toHaveTextContent('cohort-b');
    });
  });

  it('ignores a stored cohort the user is no longer in', async () => {
    window.localStorage.setItem('tc.cohort', 'cohort-gone');
    stubFetchByPath(teacherRoutes());
    renderTeacherPage(<CohortProbe />);

    await waitFor(() => {
      expect(screen.getByTestId('cohort-id')).toHaveTextContent('cohort-a');
    });
  });
});
