/**
 * The request machinery every API group is built on.
 *
 * ## Why this is its own module
 *
 * The API client was one file with one exported object. Every group —
 * admin, cohorts, students, assignments, notes, announcements, reports —
 * was a property of it, so **all of them were in the entry chunk** even
 * though only the teacher and admin pages ever call them.
 *
 * The entry chunk is the critical path of every route: the browser cannot
 * paint the shell, or make a single request, until it has downloaded and
 * executed it. Its cost is paid twice over — once as bytes over the
 * network, and once as parse and compile work, which a throttled device
 * multiplies.
 *
 * So the groups that only the lazily-loaded teacher and admin pages need
 * now live in `apiGroups.ts`, and those pages import them from there. The
 * shell's own groups stay here.
 *
 * The machinery has to be shared, and it is shared *here* rather than
 * duplicated: one `ApiError`, one `NetworkError`, one `req`. A second
 * copy would mean two error types for the same failure, and the
 * `instanceof` checks across the application would depend on which
 * module a caller happened to import.
 */

const BASE = '/api';

/**
 * F4-T3 — the failure a request raises.
 *
 * The request helper used to throw a plain `Error` whose message was
 * the server's `error` string. The status code was thrown away, and
 * two branches in the sign-in page read it:
 *
 *     const status: number | undefined = err?.status;
 *     status === 401 ? 'Invalid email or password.' : (err?.message ?? …)
 *
 * A plain `Error` has no `status` property, so `err?.status` was
 * always `undefined` and **both branches were dead**. The page showed
 * the server's raw string instead of the messages it was written for:
 *
 *   - a wrong password showed whatever the server said, rather than
 *     "Invalid email or password."
 *   - a duplicate email showed whatever the server said, rather than
 *     "An account with that email already exists."
 *
 * The second of those is the worse one. The server's raw string for a
 * duplicate registration names the row that already exists, and the
 * page's own message is the one that tells the user what to *do* about
 * it.
 *
 * This type carries the status alongside the message, so the branches
 * become reachable. The status and the message are **separate
 * fields** on purpose: a message that happens to mention a number is
 * not a status, and a branch that parses the message would break the
 * moment the wording changed.
 */
export class ApiError extends Error {
  /** The response's status code. */
  readonly status: number;
  /** The parsed response body, when there was one. */
  readonly body: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body ?? null;
  }

  /**
   * Whether the failure carries a given status.
   *
   * A convenience over `status === code` that reads well at a call
   * site and that a future change to the status's type would not
   * break.
   */
  hasStatus(code: number): boolean {
    return this.status === code;
  }
}

/**
 * The message a failure carries when there was no response to read.
 *
 * A failure with no server response — the network is down, the
 * request was aborted, the browser refused it — has no status and no
 * body. The message says so plainly and names no internal detail: the
 * user sees "the server could not be reached", not a stack, a URL, or
 * an internal hostname.
 */
export const NO_RESPONSE_MESSAGE = 'The server could not be reached.';

/**
 * F4-T3 — the failure a request raises when there is no response.
 *
 * A separate type, because "the server said no" and "the server was
 * not reached" are different facts and the interface treats them
 * differently: the first is a status the code can branch on, the
 * second is not. A caller that checks `status` must be able to tell
 * that there was no status.
 */
export class NetworkError extends Error {
  /** The underlying fault, when there was one. */
  readonly cause?: unknown;

  constructor(message: string = NO_RESPONSE_MESSAGE, cause?: unknown) {
    super(message);
    this.name = 'NetworkError';
    this.cause = cause;
  }
}

/**
 * F4-T3 — reads the message out of a failure body.
 *
 * The server's error bodies are `{ ok: false, error: '…' }`. A body
 * that is not shaped like that — a plain string, a number, an empty
 * body — has no message to read, and the caller's fallback is used
 * instead.
 */
function messageFromBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const candidate = (body as { error?: unknown }).error;
  if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  return null;
}

/**
 * Makes a request and unwraps the server's envelope.
 *
 * The server answers every JSON route with `{ ok: true, data: … }`, so
 * the payload is unwrapped here rather than at each call site.
 */
export async function req<T>(path: string, opts: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      headers: {
        'Content-Type': 'application/json',
        ...(opts.headers ?? {}),
      },
      ...opts,
    });
  } catch (cause) {
    // F4-T3 — the request never produced a response. There is no
    // status to carry, so the failure says so rather than pretending
    // to be a server answer.
    throw new NetworkError(NO_RESPONSE_MESSAGE, cause);
  }
  if (!res.ok) {
    let body: any = null;
    try { body = await res.json(); } catch { /* noop */ }
    const message = messageFromBody(body) ?? `Request failed (${res.status})`;
    throw new ApiError(message, res.status, body);
  }
  const j = await res.json();
  return j.data ?? j;
}

/**
 * The base URL every request is made against.
 *
 * Exported so that the groups which build URLs rather than calling
 * `req` — the report links, which the browser follows directly — use
 * the same base.
 */
export const API_BASE = BASE;
