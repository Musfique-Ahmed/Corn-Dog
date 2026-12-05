/**
 * F3-T2 — the errors the model runtime raises, and the deadline helper
 * that bounds every call to it.
 *
 * The TTS client already had this shape — a typed error whose `code`
 * distinguishes a timeout from an unreachable endpoint. The model client
 * had neither: a stalled `qwen3:8b` held the request open until the
 * browser gave up, and the resulting failure reached the fault handler
 * as an anonymous `AbortError`, indistinguishable from a connection
 * refusal.
 */

/**
 * The failure codes the model runtime reports.
 *
 *   timeout — the call exceeded its deadline.
 *   unreachable — the runtime could not be reached at all.
 *   http_error — the runtime answered with a non-2xx status.
 *   aborted — the caller cancelled the call.
 */
export type AiErrorCode = 'timeout' | 'unreachable' | 'http_error' | 'aborted';

/**
 * A typed failure from the model runtime.
 *
 * The `code` is what the fault handling switches on: a timeout is a
 * different operational fact from a refused connection, and the two
 * need different responses.
 */
export class AiError extends Error {
  readonly code: AiErrorCode;
  /** The HTTP status, when the failure came from one. */
  readonly status?: number;
  /** The call that failed — `generate`, `generateStream`, `embedText`, … */
  readonly operation?: string;

  constructor(
    code: AiErrorCode,
    message: string,
    opts: { status?: number; operation?: string; cause?: unknown } = {}
  ) {
    super(message);
    this.name = 'AiError';
    this.code = code;
    this.status = opts.status;
    this.operation = opts.operation;
    if (opts.cause !== undefined) {
      // `cause` is writable but not enumerable when set through the
      // constructor on older runtimes, so it is assigned explicitly.
      (this as { cause?: unknown }).cause = opts.cause;
    }
  }

  /** Whether this failure is a timeout. */
  get isTimeout(): boolean {
    return this.code === 'timeout';
  }
}

/**
 * A model call that exceeded its deadline.
 *
 * A named subclass rather than a `code` value alone, so a caller that
 * cares specifically about the timeout can test `instanceof` — and so
 * the two cannot drift apart.
 */
export class AiTimeoutError extends AiError {
  /** The deadline that was exceeded, in milliseconds. */
  readonly timeoutMs: number;
  /** How long the call actually ran, in milliseconds. */
  readonly elapsedMs: number;

  constructor(opts: {
    timeoutMs: number;
    elapsedMs?: number;
    operation?: string;
    cause?: unknown;
  }) {
    super(
      'timeout',
      `the model call${opts.operation ? ` (${opts.operation})` : ''} exceeded its ` +
        `${opts.timeoutMs}ms deadline`,
      { operation: opts.operation, cause: opts.cause }
    );
    this.name = 'AiTimeoutError';
    this.timeoutMs = opts.timeoutMs;
    this.elapsedMs = opts.elapsedMs ?? opts.timeoutMs;
  }
}

/**
 * Combines the caller's own cancellation with a deadline into one
 * signal.
 *
 * Two things can end a model call: the caller cancels it (the browser
 * disconnected, the request was aborted), or the call takes too long.
 * The two must both cancel the upstream request, and the caller must be
 * able to tell which one happened — so the deadline is tracked
 * separately from the caller's signal.
 *
 * @param signal the caller's own signal, if any.
 * @param ms the deadline in milliseconds.
 * @returns the combined signal, and a `timedOut` flag that reads true
 *   once the deadline — and not the caller's cancellation — is what
 *   ended the call.
 */
export interface Deadline {
  signal: AbortSignal;
  /** Whether the deadline has passed. */
  readonly timedOut: () => boolean;
  /** Releases the deadline's resources. */
  readonly dispose: () => void;
}

/**
 * Produces a signal that aborts at the deadline, and which also aborts
 * when the caller's own signal aborts.
 */
export function withDeadline(
  signal: AbortSignal | undefined,
  ms: number
): Deadline {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);

  // A timer that is still pending keeps the process alive. `unref` is
  // available on Node's timers and is a no-op elsewhere.
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref();
  }

  const onCallerAbort = () => {
    controller.abort();
  };

  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/**
 * Maps a raw fetch failure into a typed AI error.
 *
 * The distinction that matters: a `TimeoutError` (or an abort caused
 * by the deadline) is a timeout; an abort caused by the caller is the
 * caller's own cancellation; anything else is an unreachable runtime.
 */
export function classifyFetchFailure(
  err: unknown,
  deadline: Deadline,
  operation: string,
  timeoutMs: number,
  elapsedMs: number
): AiError {
  const name = (err as { name?: string })?.name;
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (deadline.timedOut() || name === 'TimeoutError') {
    return new AiTimeoutError({ timeoutMs, elapsedMs, operation, cause: err });
  }
  if (name === 'AbortError') {
    return new AiError('aborted', `the model call (${operation}) was cancelled`, {
      operation,
      cause: err,
    });
  }
  return new AiError(
    'unreachable',
    `the model runtime could not be reached for ${operation}: ${rawMessage}`,
    { operation, cause: err }
  );
}
