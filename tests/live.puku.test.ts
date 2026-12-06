import test from 'node:test';
import assertStrict from 'node:assert/strict';

import { PukuProvider } from '../server/ai/puku';
import { config } from '../server/config';
import { pool } from '../server/db/pool';
import {
  describeLiveDeployment,
  liveSkipReason,
  requireLivePreconditions,
} from './helpers/liveGate';

/**
 * L1 — the provider contract, against the **real** hosted API.
 *
 * **Why this file exists separately from the hermetic Puku suite.**
 * `tests/reliability.puku.test.ts` pins the wire shapes against a local
 * HTTP server that speaks Puku's shape. That proves the *client* is
 * correct — the headers, the body, the sentinel handling — but it
 * proves nothing about the *service*. A fake server that answers `200`
 * to everything would pass that suite while the real deployment answered
 * `401` to every request.
 *
 * So this file makes the assertions the fake cannot make:
 *
 *   1. `ping()` is `true`. **This is the single most valuable
 *      assertion in the suite.** Puku's `/models` endpoint does not
 *      validate the key, so a model list cannot tell a working
 *      deployment from a broken one. `ping()` sends a one-token
 *      completion to `/v1/messages`, which *does* answer `401` for a bad
 *      key. A green `ping()` therefore means: the endpoint is
 *      reachable, the key is accepted, and the model answers.
 *   2. `listModels()` is non-empty and names the configured chat model.
 *   3. `generate()` returns real text.
 *   4. `generateStream()` yields deltas **and** ends on `message_stop`.
 *      A stream without the sentinel is a failure, not a truncated
 *      success — the client already enforces that, and this proves the
 *      real service actually sends the sentinel the client waits for.
 *   5. A JSON-mode call returns **parseable** JSON, which proves
 *      fence-stripping works against the real model and not only
 *      against a synthetic fenced reply.
 *
 * **The gate.** Without `TRUSTCAL_LIVE_AI=1` every test here is
 * *skipped*, not failed: the file makes real billed requests, and a
 * developer without a key or a network must still be able to run the
 * suite. With the gate on but the environment not ready, the file
 * **fails loudly** — see `tests/helpers/liveGate.ts` for why.
 */

/**
 * The deadline for a live call.
 *
 * Generous on purpose. A hosted completion over a slow link is not a
 * defect, and the point of the suite is to catch real defects, not to
 * impose a latency budget. There are no retries: a retry would hide a
 * transient fault behind a lucky second attempt, and the failure has
 * to be distinguishable from a real defect.
 */
const LIVE_TIMEOUT_MS = 90_000;

/**
 * The provider under test.
 *
 * It is built from the **server-side config path** rather than from
 * raw environment variables, so the test cannot drift from the
 * deployment it is checking: the same `config.puku.*` values the
 * server itself uses decide the base URL, the model and the key.
 */
function liveProvider(): PukuProvider {
  return new PukuProvider(
    config.puku.baseUrl,
    config.puku.apiKey,
    LIVE_TIMEOUT_MS
  );
}

/**
 * What the hosted API says when it refuses a completion.
 *
 * `ping()` reports only a boolean, so a failure here would otherwise
 * say nothing about *why*. The upstream body is the difference between
 * "your key is wrong" (401), "you are being rate limited" (429), "you
 * asked for more than the ceiling" (400) and "the service is unwell"
 * (5xx) — and between those and a network fault that never reached
 * the service at all.
 *
 * The key is **not** part of the request this makes: it is the same
 * header the provider sends, and it is never echoed into the output.
 */
async function describeUpstreamRefusal(): Promise<string> {
  try {
    const res = await fetch(`${config.puku.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.puku.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.puku.chatModel,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      }),
      signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
    });
    const body = await res.text();
    return `HTTP ${res.status} ${body.slice(0, 400)}`;
  } catch (err) {
    return `the request never reached the service: ${
      err instanceof Error ? err.message : String(err)
    }`;
  }
}

test('L1 live: the Puku deployment answers a real completion', async (t) => {
  const skip = liveSkipReason();
  if (skip) {
    t.skip(skip);
    return;
  }
  requireLivePreconditions();

  t.diagnostic(`live deployment: ${describeLiveDeployment()}`);

  const provider = liveProvider();

  // 1. The ping. A real one-token completion — the only request that
  //    proves the key works.
  //
  //    The upstream body is printed alongside the failure, because
  //    `ping()` reports only a boolean: without the body, a refused key
  //    and a rate limit are indistinguishable, and a transient fault
  //    cannot be told from a real defect.
  const reachable = await provider.ping();
  if (!reachable) {
    const upstream = await describeUpstreamRefusal();
    assertStrict.fail(
      'ping() was false: the hosted API did not answer a one-token completion ' +
        'with 2xx. Either the key is wrong, the endpoint is unreachable, or the ' +
        'model is not available to this key. (Puku’s /models endpoint does NOT ' +
        'validate the key, so this probe is the one that does.)\n' +
        `upstream said: ${upstream}`
    );
  }

  // 2. The model list. Non-empty, and it names the configured model.
  const models = await provider.listModels();
  assertStrict.ok(
    models.length > 0,
    'listModels() returned no models from the hosted API'
  );
  assertStrict.ok(
    models.includes(config.puku.chatModel),
    `listModels() did not name the configured chat model "${config.puku.chatModel}". ` +
      `The hosted API answered: ${models.join(', ')}`
  );

  // 3. A completion returns real text.
  const text = await provider.generate(
    [{ role: 'user', content: 'Reply with the single word: ready' }],
    { max_tokens: 64 }
  );
  assertStrict.equal(typeof text, 'string', 'generate() did not return a string');
  assertStrict.ok(
    text.trim().length > 0,
    'generate() returned an empty answer for a trivial prompt'
  );

  // 4. A stream yields deltas and ends on the sentinel. The client
  //    raises when the sentinel is missing, so reaching the end of the
  //    generator at all is the assertion that the real service sent
  //    `message_stop`.
  const providerForStream = liveProvider();
  let deltas = 0;
  let streamed = '';
  let endedOnDone = false;
  for await (const chunk of providerForStream.generateStream(
    [{ role: 'user', content: 'Count from one to five, one number per line.' }],
    { max_tokens: 128 }
  )) {
    if (chunk.done) {
      endedOnDone = true;
      continue;
    }
    if (chunk.text) {
      deltas += 1;
      streamed += chunk.text;
    }
  }
  assertStrict.equal(
    endedOnDone,
    true,
    'the stream ended without a done chunk — the message_stop sentinel never arrived'
  );
  assertStrict.ok(
    deltas > 0,
    'the stream produced no deltas — the real service sent no text'
  );
  assertStrict.ok(
    streamed.trim().length > 0,
    'the stream produced deltas but no text'
  );

  // 5. JSON mode returns parseable JSON. The provider strips a markdown
  //    fence when `format` is set; this proves the strip works against
  //    the real model, which does fence its answers from time to time.
  const jsonText = await provider.generate(
    [
      {
        role: 'user',
        content: 'Reply with a JSON object with the key "status" set to the string "ok".',
      },
    ],
    { format: 'json', max_tokens: 256 }
  );
  assertStrict.ok(
    jsonText.trim().length > 0,
    'the JSON-mode call returned nothing'
  );
  assertStrict.doesNotThrow(
    () => JSON.parse(jsonText),
    `the JSON-mode answer was not parseable JSON after fence-stripping: ${jsonText.slice(0, 300)}`
  );

  // The pool is released so the test process exits. The `pg` pool keeps
  // its idle clients alive, and `node --test` waits for the event loop to
  // drain -- without this the run hangs at the end instead of reporting.
  await pool.end();
});
