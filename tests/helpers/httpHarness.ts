import type { AddressInfo } from 'net';
import net from 'net';
import type { Server } from 'http';
import type { Express, Request } from 'express';
import { createApp } from '../../server/app';
import type { User } from '../../shared/types';

/**
 * The HTTP-level authorization harness.
 *
 * The authorization tests used to re-implement the role and ownership
 * predicates inside the test file. A copy that passes against a permissive
 * implementation of the shipped middleware cannot detect the defect class
 * this suite exists to catch — so the tests now drive the real Express
 * application over in-process HTTP requests.
 *
 * Two things are stubbed, and only two:
 *
 *   1. The session resolution. `currentUserMiddleware` reads the signed
 *      `tc_uid` cookie and looks the user up in the database. The harness
 *      replaces that step with a caller supplied by the test, so the
 *      suite needs no live Postgres to establish *who* is calling.
 *
 *   2. The SQL. The repository functions issue real SQL against the real
 *      pool. The harness answers those queries from in-memory rows, so the
 *      shipped SQL — including every WHERE clause that carries an
 *      ownership predicate — is still what runs. A missing owner
 *      predicate therefore still admits the wrong row.
 *
 * Everything else is the shipped code: the routers, the middleware, the
 * error handler, the status codes.
 */

/** A user as the session layer sees it. */
export interface HarnessUser {
  id: string;
  email: string;
  name: string;
  role: 'student' | 'teacher' | 'admin';
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

/** One canned answer to a query. */
export interface QueryAnswer {
  /** Matched against the query text. The first rule whose pattern matches wins. */
  match: RegExp;
  /** The rows the query returns. */
  rows?: Record<string, unknown>[];
  /**
   * Answers the query from its parameters. `userId` is the last parameter,
   * which the user-scoped queries carry; `params` is every parameter; and
   * `text` is the statement itself, so a rule can read the SET clause or
   * the WHERE clause the shipped code produced.
   *
   * The answer may be a promise, so a rule can stand in for a slow
   * database without the suite needing a slow one.
   */
  rowsByUser?: (
    userId: string,
    params: unknown[],
    text: string
  ) => Record<string, unknown>[] | Promise<Record<string, unknown>[]>;
}

export interface HarnessOptions {
  /** The caller for every request. `null` means an anonymous request. */
  caller?: HarnessUser | null;
  /**
   * Answers for the SQL the route issues. Rules are tried in order; the
   * first match wins. A query that matches nothing throws, so an
   * unexpected query fails the test rather than silently returning empty.
   */
  queries?: QueryAnswer[];
  /**
   * Whether the database is reachable.
   *
   * The harness answers `true` by default. A test that needs the
   * database to be *down* — the readiness probe's whole job — sets
   * this to `false`.
   */
  databaseReachable?: boolean;
  /**
   * Whether the model runtime is reachable.
   *
   * The harness answers `true` by default. A test that needs the
   * model runtime to be down sets this to `false`.
   */
  modelReachable?: boolean;
}

export interface HarnessResponse<T = unknown> {
  status: number;
  body: T;
  headers: Headers;
}

export interface Harness {
  /** Issues a request against the app. */
  request<T = unknown>(
    method: string,
    path: string,
    opts?: { body?: unknown; headers?: Record<string, string> }
  ): Promise<HarnessResponse<T>>;
  get<T = unknown>(path: string, opts?: { headers?: Record<string, string> }): Promise<HarnessResponse<T>>;
  patch<T = unknown>(
    path: string,
    body: unknown,
    opts?: { headers?: Record<string, string> }
  ): Promise<HarnessResponse<T>>;
  post<T = unknown>(
    path: string,
    body: unknown,
    opts?: { headers?: Record<string, string> }
  ): Promise<HarnessResponse<T>>;
  put<T = unknown>(
    path: string,
    body: unknown,
    opts?: { headers?: Record<string, string> }
  ): Promise<HarnessResponse<T>>;
  delete<T = unknown>(path: string, opts?: { headers?: Record<string, string> }): Promise<HarnessResponse<T>>;
  /** The queries the app issued, in order. */
  readonly queries: { text: string; params: unknown[] }[];
  /**
   * Issues a request over a raw socket, with the header lines written
   * verbatim.
   *
   * `fetch` refuses to send a header whose value contains a newline or a
   * carriage return, and refuses to send one at all when the value
   * contains a character the URL standard forbids. A test that needs the
   * server to *receive* a hostile header — one that could forge a log
   * line — cannot use the ordinary client, because the client never puts
   * it on the wire. This writes the bytes itself, so the server sees
   * exactly what the test intends.
   *
   * The response is returned as the raw text, because a raw socket
   * response has no typed body to hand back.
   */
  rawRequest(
    method: string,
    path: string,
    opts?: { body?: string; headerLines?: string[] }
  ): Promise<{ status: number; raw: string; headers: Headers }>;
  /**
   * The base URL the harness listens on, e.g.
   * `http://127.0.0.1:38271`.
   *
   * A test that needs to send a *same-origin* `Origin` or `Referer`
   * header needs the exact host the server sees, which includes the
   * ephemeral port.
   */
  readonly baseUrl: string;
  /** Changes the caller for subsequent requests. */
  setCaller(user: HarnessUser | null): void;
  /** Stops the server and restores the pool's exports. */
  close(): Promise<void>;
}

/**
 * Patches the compiled `db/pool` module's exports so every repository call
 * is answered from `rules` instead of from Postgres.
 *
 * The compiled server code reads `pool_1.query(...)` at call time, so
 * replacing the export intercepts every call site without the production
 * code knowing anything about it.
 */
export function installQueryStub(rules: QueryAnswer[], opts: { databaseReachable?: boolean } = {}): {
  calls: { text: string; params: unknown[] }[];
  restore(): void;
  /** The exports the stub replaced, for a caller that needs them back. */
  original: {
    query: (text: string, params?: unknown[]) => Promise<unknown[]>;
    withTransaction: <T>(fn: (c: unknown) => Promise<T>) => Promise<T>;
    pingDatabase: () => Promise<boolean>;
  };
} {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const poolModule = require('../../server/db/pool') as {
    query: (text: string, params?: unknown[]) => Promise<unknown[]>;
    withTransaction: <T>(fn: (c: unknown) => Promise<T>) => Promise<T>;
    pingDatabase: () => Promise<boolean>;
  };

  const original = {
    query: poolModule.query,
    withTransaction: poolModule.withTransaction,
    pingDatabase: poolModule.pingDatabase,
  };

  const calls: { text: string; params: unknown[] }[] = [];

  poolModule.query = async (text: string, params: unknown[] = []) => {
    calls.push({ text, params });
    for (const rule of rules) {
      if (!rule.match.test(text)) continue;
      if (rule.rowsByUser) {
        const userId = String(params[params.length - 1] ?? '');
        return await rule.rowsByUser(userId, params, text);
      }
      return rule.rows ?? [];
    }
    throw new Error(
      `No query rule matched: ${text.slice(0, 160)}\n` +
        `Rules: ${rules.map((r) => String(r.match)).join(', ')}`
    );
  };

  // withTransaction is used by the resource and chat repositories; give the
  // callback a client that answers the same way.
  poolModule.withTransaction = async <T>(fn: (c: unknown) => Promise<T>): Promise<T> => {
    const client = {
      query: async (text: string, params: unknown[] = []) => {
        const rows = await poolModule.query(text, params);
        return { rows, rowCount: rows.length };
      },
    };
    return fn(client);
  };

  poolModule.pingDatabase = async () => opts.databaseReachable ?? true;

  return {
    calls,
    /**
     * Closes the harness.
     *
     * The stub stays installed, but refuses every query from here on.
     * A route may kick off work that outlives the response — the
     * resource ingestion creates the row and then fetches in the
     * background — and that work must not reach the real pool, where
     * it would fail for a reason that has nothing to do with what the
     * test is testing. Failing loudly names the cause.
     *
     * The original exports are kept so a caller that *must* have the
     * real pool back can ask for them; the suite never does, because
     * the suite must not depend on a database.
     */
    restore() {
      poolModule.query = async (text: string) => {
        throw new Error(
          `the harness was closed while a background task was still querying: ` +
            `${text.slice(0, 120)}`
        );
      };
      poolModule.withTransaction = async () => {
        throw new Error(
          'the harness was closed while a background task was still querying'
        );
      };
      poolModule.pingDatabase = async () => false;
    },
    original,
  };
}

/**
 * Starts the assembled application on an ephemeral port and returns a
 * client that speaks HTTP to it.
 */
export async function startHarness(opts: HarnessOptions = {}): Promise<Harness> {
  let caller: HarnessUser | null = opts.caller ?? null;

  const app: Express = createApp({
    resolveCaller: async (_req: Request) => caller,
    serveClient: false,
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  // Nobody has saved an AI key unless a test says so.
  const noAiKey: QueryAnswer = { match: /FROM user_ai_keys/, rows: [] };
  const stub = installQueryStub([...(opts.queries ?? []), noAiKey], {
    databaseReachable: opts.databaseReachable,
  });

  /**
   * The model runtime's reachability.
   *
   * `ai` is a module-level instance, and the compiled route reads
   * `ollama_1.ai.ping()` at call time — so replacing the method on the
   * instance intercepts the call without the production code knowing
   * anything about it.
   */
  const aiModule = require('../../server/ai/ollama') as {
    ai: { ping: () => Promise<boolean> };
  };
  const originalAiPing = aiModule.ai.ping;
  aiModule.ai.ping = async () => opts.modelReachable ?? true;

  async function request<T>(
    method: string,
    path: string,
    reqOpts: { body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<HarnessResponse<T>> {
    const headers: Record<string, string> = { ...(reqOpts.headers ?? {}) };
    let body: string | undefined;
    if (reqOpts.body !== undefined) {
      // A string body is sent verbatim — the caller may be sending
      // multipart or form-encoded content, and re-encoding it as JSON
      // would change what the server receives. Anything else is
      // JSON-encoded.
      if (typeof reqOpts.body === 'string') {
        body = reqOpts.body;
      } else {
        body = JSON.stringify(reqOpts.body);
      }
      // An explicit content type wins; otherwise the body is JSON.
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    }

    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body,
    });

    const text = await res.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { status: res.status, body: parsed as T, headers: res.headers };
  }

  /**
   * Writes a request onto a raw socket.
   *
   * The bytes are assembled by hand, so a header value may contain
   * anything at all. `Connection: close` is sent so the server answers
   * and ends the exchange rather than keeping the socket open, which
   * would leave the promise waiting for an end that never comes.
   */
  async function rawRequest(
    method: string,
    path: string,
    rawOpts: { body?: string; headerLines?: string[] } = {}
  ): Promise<{ status: number; raw: string; headers: Headers }> {
    const body = rawOpts.body ?? '';
    const lines = [
      `${method} ${path} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      ...(rawOpts.headerLines ?? []),
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Connection: close',
      '',
      body,
    ];
    const payload = lines.join('\r\n');

    const raw = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(payload);
      });
      const chunks: Buffer[] = [];
      socket.on('data', (chunk) => chunks.push(chunk as Buffer));
      socket.on('error', reject);
      socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.setTimeout(10_000, () => {
        socket.destroy(new Error('the raw request timed out'));
      });
    });

    // The status line is the first line: `HTTP/1.1 200 OK`.
    const statusLine = raw.split('\r\n', 1)[0] ?? '';
    const statusMatch = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine);
    const status = statusMatch ? Number(statusMatch[1]) : 0;

    // The headers are between the status line and the blank line.
    const headerBlock = raw.split('\r\n\r\n', 1)[0] ?? '';
    const headers = new Headers();
    for (const line of headerBlock.split('\r\n').slice(1)) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }

    return { status, raw, headers };
  }

  return {
    request,
    rawRequest,
    get: (path, o) => request('GET', path, o),
    patch: (path, body, o) => request('PATCH', path, { ...o, body }),
    post: (path, body, o) => request('POST', path, { ...o, body }),
    put: (path, body, o) => request('PUT', path, { ...o, body }),
    delete: (path, o) => request('DELETE', path, o),
    get queries() {
      return stub.calls;
    },
    get baseUrl() {
      return base;
    },
    setCaller(user: HarnessUser | null) {
      caller = user;
    },
    async close() {
      // The stub is not taken away here — it is turned into a guard
      // that refuses every query. A route may kick off work that
      // outlives the response, and that work must not reach the real
      // pool.
      stub.restore();
      // The model runtime's reachability goes back to the real one, so
      // a later harness does not inherit this one's answer.
      aiModule.ai.ping = originalAiPing;
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          // `close` stops the listener and waits for the existing
          // connections to end.
          server.close(() => done());
          // `closeAllConnections` tears down the sockets that are still
          // open. Without it a long-lived response — the SSE
          // notification stream, whose whole purpose is to never end —
          // holds the close open forever and the test file hangs
          // instead of finishing. The production shutdown path does
          // the same thing (`server/shutdown.ts`).
          (server as { closeAllConnections?: () => void }).closeAllConnections?.();
          // A server that was never listening reports an error rather
          // than closing; that is not a shutdown failure.
          server.on('error', done);
        } catch {
          done();
        }
      });
    },
  };
}

/** Builds a session-shaped user row for the harness. */
export function harnessUser(
  id: string,
  role: 'student' | 'teacher' | 'admin',
  name = id
): HarnessUser {
  return {
    id,
    email: `${name}@trustcal.local`,
    name,
    role,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

/** The shape the API returns on success: `{ok: true, data}`. */
export function okData<T>(body: unknown): T {
  return (body as { data: T }).data;
}

/**
 * The answer for the session route's cohort lookup.
 *
 * The statement joins `cohorts` to `cohort_members` and selects the
 * caller's cohorts. F4-T11 changed what it *projects*: it now also
 * selects `m.role`, so the route no longer needs a second query per
 * cohort. The matcher accepts either projection — the cohort columns
 * alone, or the cohort columns plus the membership role — so a stub
 * written against one still answers the other.
 *
 * Without this rule the session route's cohort lookup matches nothing
 * and the stub throws. The route then answers 500, and any assertion
 * that only checks the request was *not* refused (rather than that it
 * succeeded) passes anyway. That is how a broken session route stayed
 * invisible: the failure was real, but no assertion looked at it.
 *
 * The returned row carries a `role`, so the role the route reports is
 * the membership's role and not a constant.
 */
export function sessionCohortQuery(
  cohorts: {
    id: string;
    name: string;
    institution?: string | null;
    academic_year?: string | null;
    description?: string | null;
  }[],
  members: { cohort_id: string; user_id: string; role: string }[]
): QueryAnswer {
  return {
    match: /FROM\s+cohorts\s+c\s+JOIN\s+cohort_members\s+m\s+ON\s+m\.cohort_id\s*=\s*c\.id/i,
    rowsByUser: (userId) =>
      cohorts
        .filter((c) =>
          members.some((m) => m.cohort_id === c.id && m.user_id === userId)
        )
        .map((c) => {
          const membership = members.find(
            (m) => m.cohort_id === c.id && m.user_id === userId
          )!;
          return {
            id: c.id,
            name: c.name,
            institution: c.institution ?? null,
            academic_year: c.academic_year ?? null,
            description: c.description ?? null,
            settings: {},
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            role: membership.role,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * The rows the two-user fixture holds, shaped for the SQL stub.
 *
 * The cohort-scoped authorization tests need the shipped
 * `requireCohortMember` and `requireStudentVisibleToTeacher` to see a real
 * membership graph. Rather than re-implement those predicates inside each
 * test file, this builds the query answers that make the fixture look like
 * a database to the shipped repository functions.
 */
export function cohortFixtureQueries(fx: {
  users: { id: string; email: string; name: string; role: string }[];
  cohorts: {
    id: string;
    name: string;
    institution: string | null;
    academic_year: string | null;
    description: string | null;
  }[];
  members: { cohort_id: string; user_id: string; role: string }[];
}): QueryAnswer[] {
  const cohortRows = (id: string) =>
    fx.cohorts
      .filter((c) => c.id === id)
      .map((c) => ({
        id: c.id,
        name: c.name,
        institution: c.institution,
        academic_year: c.academic_year,
        description: c.description,
        settings: {},
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      }));

  return [
    {
      match: /FROM cohorts WHERE id = \$1/i,
      rowsByUser: (_u, params) => cohortRows(String(params[0])),
    },
    {
      // The session route's cohort lookup. It has to be here, ahead of
      // the other membership rules: the statement *joins* cohort_members,
      // so a rule that matches "FROM cohort_members" never catches it.
      match: /FROM\s+cohorts\s+c\s+JOIN\s+cohort_members\s+m\s+ON\s+m\.cohort_id\s*=\s*c\.id/i,
      rowsByUser: (userId) =>
        fx.cohorts
          .filter((c) =>
            fx.members.some((m) => m.cohort_id === c.id && m.user_id === userId)
          )
          .map((c) => {
            const membership = fx.members.find(
              (m) => m.cohort_id === c.id && m.user_id === userId
            )!;
            return {
              id: c.id,
              name: c.name,
              institution: c.institution,
              academic_year: c.academic_year,
              description: c.description,
              settings: {},
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
              role: membership.role,
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
    },
    {
      match: /FROM cohort_members WHERE cohort_id = \$1 AND user_id = \$2/i,
      rowsByUser: (_u, params) =>
        fx.members
          .filter(
            (m) => m.cohort_id === String(params[0]) && m.user_id === String(params[1])
          )
          .map((m) => ({
            cohort_id: m.cohort_id,
            user_id: m.user_id,
            role: m.role,
            joined_at: '2026-01-01T00:00:00Z',
          })),
    },
    {
      // The full roster of a cohort, ordered by join time.
      match: /FROM cohort_members\s+WHERE cohort_id = \$1\s+ORDER BY/i,
      rowsByUser: (_u, params) =>
        fx.members
          .filter((m) => m.cohort_id === String(params[0]))
          .map((m) => ({
            cohort_id: m.cohort_id,
            user_id: m.user_id,
            role: m.role,
            joined_at: '2026-01-01T00:00:00Z',
          })),
    },
    {
      match: /SELECT \* FROM users WHERE id = \$1/i,
      rowsByUser: (_u, params) =>
        fx.users
          .filter((u) => u.id === String(params[0]))
          .map((u) => ({
            id: u.id,
            email: u.email,
            name: u.name,
            role: u.role,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          })),
    },
    {
      // The shared-student lookup. The shipped statement joins a teacher's
      // memberships to the other members of the same cohorts.
      match: /FROM cohort_members cm1/i,
      rowsByUser: (_u, params) => {
        const teacherId = String(params[0]);
        const teacherCohorts = new Set(
          fx.members
            .filter((m) => m.user_id === teacherId && (m.role === 'teacher' || m.role === 'ta'))
            .map((m) => m.cohort_id)
        );
        const ids = new Set<string>();
        for (const m of fx.members) {
          if (!teacherCohorts.has(m.cohort_id)) continue;
          if (m.user_id === teacherId) continue;
          ids.add(m.user_id);
        }
        return Array.from(ids).map((user_id) => ({ user_id }));
      },
    },
  ];
}
