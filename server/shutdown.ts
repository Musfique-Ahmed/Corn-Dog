import type { Server } from 'node:http';
import { config } from './config';
import { log } from './logger';

/**
 * F3-T3 — the process stops when it is asked.
 *
 * The server had no signal handling at all. `SIGTERM` — the signal
 * every orchestrator sends before it stops a container — killed the
 * process outright: the listening socket closed, but the notification
 * subscribers' responses were left hanging, an in-flight completion
 * kept running against a model runtime that was about to be shut down,
 * and the database pool was never released, so Postgres saw the
 * connections die mid-query.
 *
 * The shutdown lives in its own module so it can be exercised without
 * importing the bootstrap — importing `server/index.ts` would *run*
 * the bootstrap, which starts a server and installs the very signal
 * handlers under test.
 */

/**
 * The grace period within which the process must exit.
 *
 * A drain that is not bounded is a drain that never finishes: a
 * long-lived notification stream would keep the process alive
 * indefinitely, and the orchestrator would eventually kill it anyway —
 * so the bound is what makes the shutdown deterministic rather than
 * merely attempted.
 *
 * F3-T3 — the value comes from the configuration, so a deployment can
 * set it to match the orchestrator's own kill timer. The constant is
 * kept as the fallback for the callers that do not read the
 * configuration.
 */
export const DEFAULT_GRACE_PERIOD_MS = 10_000;

/**
 * The dependencies of the shutdown.
 *
 * Every step is injected so the sequence can be exercised without a
 * database, a model runtime, or a real socket.
 */
export interface ShutdownDeps {
  /** The listening server, whose acceptance of new connections stops. */
  server?: Server | null;
  /** Ends every notification subscriber's response. */
  endStreams?: () => void | Promise<void>;
  /** Aborts every in-flight completion. */
  abortInFlight?: () => void;
  /** Releases the database pool. */
  releasePool?: () => Promise<void>;
  /** How long the drain may take before the process exits regardless. */
  gracePeriodMs?: number;
  /** Ends the process. Defaults to `process.exit`. */
  exit?: (code: number) => void;
}

/**
 * The in-flight completions the server is currently producing.
 *
 * A completion is a long-running answer: the model runtime is producing
 * tokens, and the route is writing them to a response. When the process
 * is asked to stop, those must be abandoned — otherwise the drain waits
 * for a model that may be gone.
 */
class InFlightRegistry {
  private controllers = new Set<AbortController>();
  /**
   * F3-T3 — how each in-flight completion is told that its stream ended.
   *
   * Aborting the controller stops the upstream call, but the client is
   * still holding a response that will never receive another event. The
   * browser's reader would wait for a `done` event that never comes,
   * so the client has to be *told* — the abort alone is invisible to it.
   */
  private notifiers = new Map<AbortController, () => void>();

  /**
   * Registers a controller and returns a function that removes it.
   *
   * @param controller the completion's controller.
   * @param notify called when the completion is abandoned, so the route
   *   can tell the client the stream ended. It is called at most once.
   */
  add(controller: AbortController, notify?: () => void): () => void {
    this.controllers.add(controller);
    if (notify) this.notifiers.set(controller, notify);
    return () => {
      this.controllers.delete(controller);
      this.notifiers.delete(controller);
    };
  }

  /** How many completions are in flight. */
  size(): number {
    return this.controllers.size;
  }

  /**
   * Aborts every registered completion and tells each client its stream
   * ended.
   *
   * @returns how many completions were abandoned.
   */
  abortAll(): number {
    const count = this.controllers.size;
    for (const controller of this.controllers) {
      try {
        controller.abort();
      } catch {
        // A controller that has already been aborted is not a failure.
      }
      const notify = this.notifiers.get(controller);
      if (notify) {
        try {
          notify();
        } catch {
          // A client that has already gone away is not a failure.
        }
      }
    }
    this.controllers.clear();
    this.notifiers.clear();
    return count;
  }
}

/**
 * The process-wide registry of in-flight completions.
 */
export const inFlight = new InFlightRegistry();

/**
 * The drain that is currently in progress, if any.
 *
 * A second termination signal must not start a second drain — the
 * orchestrator sends `SIGTERM` and then `SIGKILL`, and two overlapping
 * drains would race to close the pool. The guard is on *concurrency*,
 * not on the lifetime of the process: once a drain has finished, the
 * guard is released.
 */
let currentDrain: Promise<void> | null = null;

/**
 * Whether a shutdown is in progress.
 */
export function isShuttingDown(): boolean {
  return currentDrain !== null;
}

/**
 * Performs the drain and ends the process.
 *
 * The sequence, in order:
 *
 *   1. Abort the in-flight completions, so the client is told the
 *      stream ended rather than being left waiting.
 *   2. End the long-lived streams (the notification subscribers).
 *   3. Stop accepting new connections and wait for the requests that
 *      are already running.
 *   4. Release the database pool.
 *
 * The first two come before the third deliberately: the completions
 * and the streams are exactly the requests that would otherwise hold
 * the server open, so waiting for them before ending them would make
 * the drain wait for what it is meant to end.
 *
 * The whole sequence is bounded by the grace period. When the bound
 * passes, the process exits with a failure status regardless — a
 * shutdown that can hang is not a shutdown.
 *
 * @returns a promise that resolves once the process has been asked to
 *   exit. It never rejects: a failure in one step is recorded and the
 *   remaining steps still run.
 */
export function shutdown(
  signal: string,
  deps: ShutdownDeps = {}
): Promise<void> {
  if (currentDrain) {
    log.warn('shutdown already in progress', { signal });
    return currentDrain;
  }
  const drain = runDrain(signal, deps).finally(() => {
    currentDrain = null;
  });
  currentDrain = drain;
  return drain;
}

/**
 * The drain itself.
 */
async function runDrain(
  signal: string,
  deps: ShutdownDeps
): Promise<void> {
  // F3-T3 — the bound comes from the configuration, so a deployment can
  // set it to match the orchestrator's own kill timer. The constant is
  // the fallback for a caller that does not read the configuration.
  const gracePeriodMs =
    deps.gracePeriodMs ??
    (config as { server?: { shutdownGracePeriodMs?: number } }).server
      ?.shutdownGracePeriodMs ??
    DEFAULT_GRACE_PERIOD_MS;
  const exit = deps.exit ?? ((code: number) => process.exit(code));

  log.info('shutdown started', { signal, grace_period_ms: gracePeriodMs });

  // The bound. The whole sequence races against it: when the bound
  // passes, the drain gives up on whatever it is waiting for, reports
  // a failure, and the process exits.
  let forced = false;
  let release: () => void = () => {};
  const deadline = new Promise<void>((resolve) => {
    release = resolve;
  });
  const forceTimer = setTimeout(() => {
    forced = true;
    log.error('shutdown grace period expired — exiting anyway', {
      grace_period_ms: gracePeriodMs,
    });
    release();
  }, gracePeriodMs);
  if (typeof (forceTimer as { unref?: () => void }).unref === 'function') {
    (forceTimer as { unref: () => void }).unref();
  }

  try {
    // The sequence. Each step is attempted, and a step that cannot
    // finish does not prevent the remaining steps from running — the
    // deadline is what stops the drain, not a hung step.
    await Promise.race([
      (async () => {
        // 1 — abandon the in-flight completions. This comes first: the
        // completions are the requests that would otherwise hold the
        // server open, so waiting for them before ending them would
        // make the drain wait for exactly what it is meant to end.
        if (deps.abortInFlight) {
          try {
            deps.abortInFlight();
          } catch (err) {
            log.error('shutdown could not abort the in-flight completions', {
              err: err instanceof Error ? err.message : String(err),
            });
          }
        }

        // 2 — end the long-lived streams, for the same reason.
        if (deps.endStreams) {
          try {
            await deps.endStreams();
          } catch (err) {
            log.error('shutdown could not end the long-lived streams', {
              err: err instanceof Error ? err.message : String(err),
            });
          }
        }

        // 3 — stop accepting new connections and wait for the requests
        // that are already running.
        if (deps.server) {
          await closeServer(deps.server);
        }

        // 4 — release the database pool.
        if (deps.releasePool) {
          try {
            await deps.releasePool();
          } catch (err) {
            log.error('shutdown could not release the database pool', {
              err: err instanceof Error ? err.message : String(err),
            });
          }
        }
      })(),
      deadline,
    ]);
  } finally {
    clearTimeout(forceTimer);
  }

  if (forced) {
    exit(1);
    return;
  }

  log.info('shutdown complete', { signal });
  exit(0);
}

/**
 * Stops the server accepting new connections and waits for the requests
 * that are already running.
 */
async function closeServer(server: Server): Promise<void> {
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
      // open, so a long-lived stream cannot hold the drain open.
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      // A server that was never listening reports an error rather than
      // closing; that is not a shutdown failure.
      server.on('error', done);
    } catch (err) {
      log.error('shutdown could not close the server', {
        err: err instanceof Error ? err.message : String(err),
      });
      done();
    }
  });
}

/**
 * Installs the termination-signal handlers.
 *
 * `SIGTERM` is what an orchestrator sends; `SIGINT` is what a person
 * presses. Both are handled the same way.
 *
 * @returns a function that removes the handlers, so a test can install
 *   and remove them without leaking listeners.
 */
export function installSignalHandlers(
  deps: ShutdownDeps = {},
  signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT']
): () => void {
  const handlers: Array<[NodeJS.Signals, () => void]> = [];
  for (const signal of signals) {
    const handler = () => {
      void shutdown(signal, deps);
    };
    process.on(signal, handler);
    handlers.push([signal, handler]);
  }
  return () => {
    for (const [signal, handler] of handlers) {
      process.removeListener(signal, handler);
    }
  };
}

/**
 * F3-T12 — the name the drain reports when it was triggered by an
 * unhandled rejection rather than by a signal.
 */
export const UNHANDLED_REJECTION = 'unhandledRejection';

/**
 * F3-T12 — installs the unhandled-rejection handler.
 *
 * **Why this matters.** A rejected promise that nothing handles is a
 * fault the server cannot recover from, and Node's default behaviour
 * for it is to **terminate the process** — but abruptly. The process
 * dies where it stands: the notification subscribers' responses are
 * left hanging, an in-flight completion keeps running against a model
 * runtime that is about to be shut down, and the database pool is
 * never released, so Postgres sees the connections die mid-query.
 *
 * That is the same damage `SIGTERM` used to do, and F3-T3 already
 * built the orderly answer. This handler routes the rejection into
 * that same drain.
 *
 * **Why the process still exits.** The drain's final step is the
 * exit, so the process does not stay up — it exits *in order*. The
 * rejection is not swallowed: it is recorded with its message and its
 * stack, and the process exits with a **failure** status, because a
 * server that ended because of an unhandled rejection did not end
 * well.
 *
 * The exit status is the one thing the drain cannot decide by
 * itself, so this handler overrides it: the drain's `exit` is wrapped
 * so that a rejection-triggered drain exits with 1 and a
 * signal-triggered drain keeps its own status.
 *
 * @param deps the shutdown dependencies, as for `installSignalHandlers`.
 * @returns a function that removes the handler.
 */
export function installRejectionHandler(deps: ShutdownDeps = {}): () => void {
  const handler = (reason: unknown) => {
    handleUnhandledRejection(reason, deps);
  };
  process.on('unhandledRejection', handler);
  return () => {
    process.removeListener('unhandledRejection', handler);
  };
}

/**
 * F3-T12 — the work the rejection handler does.
 *
 * Split out from `installRejectionHandler` so it can be exercised
 * directly. The reason is that the `node:test` runner installs its own
 * `unhandledRejection` listener and fails the *test* the moment the
 * event fires — so a test that raises a real unhandled promise measures
 * the test runner's reaction rather than the server's behaviour. A
 * direct call observes the behaviour, which is what is under test; the
 * wiring is asserted separately.
 *
 * @param reason the rejection's reason.
 * @param deps the shutdown dependencies.
 */
export function handleUnhandledRejection(
  reason: unknown,
  deps: ShutdownDeps = {}
): void {
  const message = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  log.error('unhandled rejection', { err: message, stack });

  // The drain is told this is a failure, so the process exits with a
  // failure status rather than a success one.
  void shutdown(UNHANDLED_REJECTION, {
    ...deps,
    exit: (code) => {
      (deps.exit ?? ((c: number) => process.exit(c)))(code === 0 ? 1 : code);
    },
  });
}
