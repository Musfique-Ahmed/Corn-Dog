/**
 * The opt-in gate for the live end-to-end suite.
 *
 * **Why a gate at all.** The live suite talks to the *real* hosted AI
 * API and to the *real* database. Two consequences follow:
 *
 *   1. It spends real quota. Every `ping()` is a completion, and every
 *      completion is billed against the deployment's monthly allowance.
 *   2. It fails for reasons that have nothing to do with the code under
 *      test — no key, no network, no quota, a service that is down.
 *
 * A developer without a key must still be able to run `npm test` and
 * have it pass. So the live files are *skipped* unless the developer
 * asks for them by setting `TRUSTCAL_LIVE_AI=1`.
 *
 * **The gate is a precondition, not an assertion.** Skipping is only
 * correct for "the developer did not ask for this". The moment the
 * developer *does* ask for it — the gate is on — the environment must
 * actually be ready, and if it is not, the suite must **fail loudly**
 * rather than skip. A skip in that state would hide the exact
 * misconfiguration the live suite exists to catch: a deployment whose
 * key is missing, or whose `AI_BACKEND` points somewhere other than
 * Puku, would report "all green, nothing to see here" while every
 * real chat request fails with a 401.
 *
 * **The key is never printed.** It is read through the server-side
 * config path (`config.puku.apiKey`), exactly as the server reads it,
 * so the test cannot accidentally diverge from the deployment it is
 * checking. If any identity has to be shown, only the masked form
 * (first 6 and last 4 characters) is shown.
 */

/**
 * Whether the live suite has been asked for.
 *
 * Read from `process.env` at call time rather than captured at import
 * time, so a runner that sets the variable after this module is loaded
 * still sees it.
 */
export function liveEnabled(): boolean {
  const raw = process.env.TRUSTCAL_LIVE_AI;
  return typeof raw === 'string' && raw.trim() === '1';
}

/**
 * A masked form of a secret: the first 6 and the last 4 characters.
 *
 * Enough to tell two keys apart in a log line; not enough to use one.
 * A short secret is masked away entirely rather than half-revealed.
 */
export function maskSecret(secret: string): string {
  if (!secret) return '(empty)';
  if (secret.length <= 12) return '*'.repeat(secret.length);
  return `${secret.slice(0, 6)}…${secret.slice(-4)}`;
}

/**
 * Why the live suite cannot run, or `null` when it can.
 *
 * Kept separate from the throwing helper so a caller can report the
 * reason without a try/catch, and so the reasons are named once.
 */
export type LivePrecondition = string;

/**
 * The environment the live suite needs.
 *
 * **The key must be present.** Without it the provider cannot even be
 * constructed — `PukuProvider`'s constructor refuses — and every call
 * would fail with an authentication error that says nothing about the
 * deployment.
 *
 * **The backend must be Puku.** The live suite asserts against the
 * hosted API's wire shapes: the `x-api-key` header, the Anthropic-style
 * `/v1/messages` body, the `message_stop` sentinel. Running it against
 * Ollama would fail for a reason that has nothing to do with Puku.
 */
export function livePreconditionFailure(): LivePrecondition | null {
  if (!liveEnabled()) {
    return 'TRUSTCAL_LIVE_AI is not set to 1, so the live suite was not asked for';
  }

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { config } = require('../../server/config') as typeof import('../../server/config');

  if (!config.puku.apiKey) {
    return (
      'TRUSTCAL_LIVE_AI=1 was set but PUKU_AI_API_KEY is empty. ' +
      'The live suite needs a real key: it makes a real completion, and a ' +
      'completion is the only request that proves the key works.'
    );
  }

  if (config.ai.backend !== 'puku') {
    return (
      `TRUSTCAL_LIVE_AI=1 was set but AI_BACKEND is "${config.ai.backend}", not "puku". ` +
      'The live suite asserts against the hosted API’s wire shapes, so it cannot ' +
      'run against another runtime.'
    );
  }

  return null;
}

/**
 * Asserts the live suite may run, or throws with the reason.
 *
 * Called from inside the test body rather than at import time, so the
 * failure is reported *as a failed test* — with the file, the test
 * name, and the reason — instead of as a crash that takes the whole
 * `node --test` run down and hides which check failed.
 */
export function requireLivePreconditions(): void {
  const failure = livePreconditionFailure();
  if (failure) throw new Error(failure);
}

/**
 * The reason the live suite is being skipped, or `null` when it runs.
 *
 * `node:test` has no "skip this file" primitive that reads well from a
 * helper, so the live files call `t.skip(reason)` with this message.
 */
export function liveSkipReason(): string | null {
  if (liveEnabled()) return null;
  return (
    'the live suite is opt-in: set TRUSTCAL_LIVE_AI=1 to run it ' +
    '(npm run test:live). It makes real requests against the hosted AI API ' +
    'and spends real quota.'
  );
}

/**
 * The description of the deployment under test, with the key masked.
 *
 * Printed once by the live files so the output says *which* deployment
 * answered — without ever printing the key itself.
 */
export function describeLiveDeployment(): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { config } = require('../../server/config') as typeof import('../../server/config');
  return [
    `backend=${config.ai.backend}`,
    `baseUrl=${config.puku.baseUrl}`,
    `model=${config.puku.chatModel}`,
    `key=${maskSecret(config.puku.apiKey)}`,
  ].join(' ');
}
