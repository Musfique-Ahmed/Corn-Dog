import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { adminApi } from '@/lib/apiGroups';
import { AdminPage } from '@/pages/admin/AdminPage';

/**
 * F4-T13 — the admin console reads the envelope's payload.
 *
 * The defect: the admin page called `fetch('/api/admin/health')` and
 * read `await r.json()`. Every JSON route on this server answers with
 * the envelope `{ ok: true, data: ... }`, so the page was reading the
 * ENVELOPE and calling it the payload:
 *
 *     setHealth(await r.json())   //  →  { ok: true, data: {...} }
 *
 * `health.ollama_models` was then `undefined`, and the render read
 *
 *     {health.ollama_models.length > 0 && ( ... )}
 *
 * — so the console threw a `TypeError` and rendered a **blank page**.
 * The error was visible only in the browser console; the page itself
 * showed nothing at all. The Users and Cohorts tabs were the same
 * bug: `users.length` on an object is `undefined`, so the tables
 * rendered empty.
 *
 * The properties pinned here:
 *
 *   1. `adminApi.health()` returns the PAYLOAD — `ollama_models` is
 *      an array — not the envelope.
 *   2. The same for users and cohorts: the payload, not the envelope.
 *   3. The console renders the health table and the models line.
 *   4. The console renders the users table with one row per user.
 *   5. The console renders the cohorts table with one row per cohort.
 *   6. A failed load shows the error card instead of a blank page.
 */

// ---------------------------------------------------------------------------
// The fetch double
// ---------------------------------------------------------------------------

/**
 * A route table: path → the payload the route answers with.
 *
 * The double answers with the server's real envelope — `{ ok: true,
 * data: … }` — because that envelope is the whole point of the defect.
 * A double that answered with the bare payload would make the old code
 * pass, and the test would prove nothing.
 */
type RouteTable = Record<string, unknown>;

/**
 * Installs a fetch double that answers the admin routes from `routes`,
 * each wrapped in the server's `{ ok: true, data }` envelope.
 */
function stubAdminFetch(routes: RouteTable, failing?: string) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({
      url,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];

    if (failing && path === failing) {
      return {
        ok: false,
        status: 500,
        json: async () => ({ ok: false, error: 'admin route exploded' }),
      } as unknown as Response;
    }

    const payload = routes[path];
    if (payload === undefined) {
      return {
        ok: false,
        status: 404,
        json: async () => ({ ok: false, error: `no stub for ${path}` }),
      } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, data: payload }),
    } as unknown as Response;
  });
  vi.stubGlobal('fetch', impl);
  return { calls, impl };
}

const HEALTH = {
  db: true,
  ollama: true,
  chat_model: 'lmstudio-community/Qwen3-8B-GGUF',
  vision_model: '',
  embed_model: 'lmstudio-community/nomic-embed-text-v1.5-GGUF',
  ollama_models: ['lmstudio-community/Qwen3-8B-GGUF', 'lmstudio-community/nomic-embed-text-v1.5-GGUF'],
  ai_backend: 'lmstudio',
  ai_runtime: 'LM Studio',
  ts: '2026-11-01T00:00:00.000Z',
};

const USERS = [
  {
    id: 'u-1',
    email: 'admin@trustcal.local',
    name: 'TrustCal Admin',
    role: 'admin',
    created_at: '2026-10-31T21:06:01.414Z',
    cohort_count: '0',
  },
  {
    id: 'u-2',
    email: 'teacher.alice@trustcal.local',
    name: 'Alice (Teacher)',
    role: 'teacher',
    created_at: '2026-10-31T21:06:02.414Z',
    cohort_count: '1',
  },
];

const COHORTS = [
  {
    id: 'c-1',
    name: 'Year 4 — Cohort A',
    institution: 'TrustCal Medical',
    academic_year: '2026',
    created_at: '2026-10-31T21:06:01.423Z',
    member_count: '3',
    teacher_count: '1',
  },
];

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// The API client unwraps the envelope
// ---------------------------------------------------------------------------

describe('the admin API client', () => {
  it('returns the health PAYLOAD, not the envelope', async () => {
    stubAdminFetch({ '/api/admin/health': HEALTH });

    const health = await adminApi.health();

    // The envelope's `data` is the payload. If the client handed the
    // envelope back, `ollama_models` would be `undefined` — which is
    // exactly what made the console throw.
    expect(health.ollama_models).toEqual(HEALTH.ollama_models);
    expect(Array.isArray(health.ollama_models)).toBe(true);
    expect(health.db).toBe(true);
    expect(health.chat_model).toBe(HEALTH.chat_model);
  });

  it('returns the users PAYLOAD, not the envelope', async () => {
    stubAdminFetch({ '/api/admin/users': USERS });

    const users = await adminApi.users();

    expect(users).toHaveLength(2);
    expect(users[0].email).toBe('admin@trustcal.local');
  });

  it('returns the cohorts PAYLOAD, not the envelope', async () => {
    stubAdminFetch({ '/api/admin/cohorts': COHORTS });

    const cohorts = await adminApi.cohorts();

    expect(cohorts).toHaveLength(1);
    expect(cohorts[0].name).toBe('Year 4 — Cohort A');
  });

  it('PATCHes the role through the envelope too', async () => {
    const { calls } = stubAdminFetch({
      '/api/admin/users/u-2/role': { id: 'u-2', role: 'admin' },
    });

    const updated = await adminApi.setRole('u-2', 'admin');

    expect(updated).toEqual({ id: 'u-2', role: 'admin' });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].body).toEqual({ role: 'admin' });
  });

  it('raises a failure carrying the status when the route refuses', async () => {
    stubAdminFetch({ '/api/admin/health': HEALTH }, '/api/admin/health');

    await expect(adminApi.health()).rejects.toSatisfy((err: unknown) => {
      expect((err as { status?: number }).status).toBe(500);
      return true;
    });
  });
});

// ---------------------------------------------------------------------------
// The console renders
// ---------------------------------------------------------------------------

describe('the admin console', () => {
  it('renders the health table instead of a blank page', async () => {
    stubAdminFetch({ '/api/admin/health': HEALTH });
    render(<AdminPage />);

    await waitFor(() => {
      expect(screen.getByTestId('admin-health')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText('System health')).toBeInTheDocument();
    });
    expect(screen.getByText('Database')).toBeInTheDocument();
    // Two rows read "OK": the database and the model runtime.
    expect(screen.getAllByText('OK')).toHaveLength(2);
  });

  it('lists the available models', async () => {
    stubAdminFetch({ '/api/admin/health': HEALTH });
    render(<AdminPage />);

    await waitFor(() => {
      expect(
        screen.getByText(/Available models: lmstudio-community\/Qwen3-8B-GGUF/)
      ).toBeInTheDocument();
    });
  });

  it('renders one row per user', async () => {
    stubAdminFetch({ '/api/admin/users': USERS });
    const user = userEvent.setup();
    render(<AdminPage />);

    await user.click(screen.getByRole('tab', { name: /users/i }));

    await waitFor(() => {
      expect(screen.getByTestId('admin-users')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText('admin@trustcal.local')).toBeInTheDocument();
    });
    expect(screen.getByText('teacher.alice@trustcal.local')).toBeInTheDocument();
    // The header counts the payload's length. With the envelope it read
    // `undefined` and showed 0.
    expect(screen.getByText('Users (2)')).toBeInTheDocument();
  });

  it('renders one row per cohort', async () => {
    stubAdminFetch({ '/api/admin/cohorts': COHORTS });
    const user = userEvent.setup();
    render(<AdminPage />);

    await user.click(screen.getByRole('tab', { name: /cohorts/i }));

    await waitFor(() => {
      expect(screen.getByText('Cohorts (1)')).toBeInTheDocument();
    });
    expect(screen.getByText('Year 4 — Cohort A')).toBeInTheDocument();
  });

  it('shows the error card when the route fails, not a blank page', async () => {
    stubAdminFetch({ '/api/admin/health': HEALTH }, '/api/admin/health');
    render(<AdminPage />);

    await waitFor(() => {
      expect(screen.getByText("Couldn't load admin data")).toBeInTheDocument();
    });
  });
});
