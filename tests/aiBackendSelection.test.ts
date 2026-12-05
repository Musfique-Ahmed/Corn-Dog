import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseAiBackend, config } from '../server/config';

/**
 * Which local model runtime answers — and what happens when the
 * configuration names one that does not exist.
 *
 * TrustCal talks to two runtimes: Ollama (its own `/api/chat` shape)
 * and LM Studio (the OpenAI-compatible `/v1` shape). The choice is a
 * property of the deployment, made once from `AI_BACKEND`.
 *
 * The properties pinned here:
 *
 *   1. An unset `AI_BACKEND` means Ollama — the runtime the project
 *      shipped with and the one the Docker Compose stack runs.
 *   2. `ollama` and `lmstudio` are accepted, in any case.
 *   3. **An unrecognised value is a startup failure, not a silent
 *      fallback.** A typo that quietly changed the backend would be
 *      discovered only from the model the user chose not being used,
 *      with nothing in the output to explain why.
 *   4. The resolved model names follow the active backend — a
 *      deployment on LM Studio must not report an Ollama model.
 *   5. The example environment documents both runtimes.
 */

// ---------------------------------------------------------------------------
// The parser
// ---------------------------------------------------------------------------

test('an unset backend means Ollama', () => {
  assertStrict.equal(parseAiBackend(undefined), 'ollama');
  assertStrict.equal(parseAiBackend(''), 'ollama');
  assertStrict.equal(parseAiBackend('   '), 'ollama');
});

test('both runtimes are accepted', () => {
  assertStrict.equal(parseAiBackend('ollama'), 'ollama');
  assertStrict.equal(parseAiBackend('lmstudio'), 'lmstudio');
});

test('the backend name is case-insensitive', () => {
  assertStrict.equal(parseAiBackend('LMStudio'), 'lmstudio');
  assertStrict.equal(parseAiBackend('LMSTUDIO'), 'lmstudio');
  assertStrict.equal(parseAiBackend('Ollama'), 'ollama');
});

test('surrounding whitespace is ignored', () => {
  assertStrict.equal(parseAiBackend('  lmstudio  '), 'lmstudio');
});

test('an unrecognised backend is refused rather than defaulted', () => {
  // The decisive behaviour. A silent fallback to Ollama would hide the
  // typo until the user noticed their LM Studio model was not being
  // used — and there would be nothing in the output to say why.
  let err: unknown;
  try {
    parseAiBackend('lm-studio');
  } catch (e) {
    err = e;
  }
  assertStrict.ok(err, 'an unrecognised backend was accepted');
  const message = err instanceof Error ? err.message : String(err);
  assertStrict.match(
    message,
    /lm-studio/,
    `the refusal did not name the value it refused: ${message}`
  );
});

test('the refusal names both supported backends', () => {
  let err: unknown;
  try {
    parseAiBackend('nonsense');
  } catch (e) {
    err = e;
  }
  const message = err instanceof Error ? err.message : String(err);
  assertStrict.match(message, /ollama/);
  assertStrict.match(message, /lmstudio/);
});

test('a common typo is refused', () => {
  // "lm-studio" is the spelling a person reaches for; the config uses
  // "lmstudio" because that is the product's own name.
  assertStrict.throws(() => parseAiBackend('lm-studio'));
  assertStrict.throws(() => parseAiBackend('lm studio'));
  assertStrict.throws(() => parseAiBackend('openai'));
  assertStrict.throws(() => parseAiBackend('none'));
});

// ---------------------------------------------------------------------------
// The resolved model names
// ---------------------------------------------------------------------------

/**
 * Runs `fn` with the configuration's backend temporarily set to
 * `backend`, and puts it back afterwards.
 *
 * The getters read `config.ai.backend` at call time, so a test can
 * change it and the next read reflects the change.
 */
async function withBackend<T>(
  backend: 'ollama' | 'lmstudio',
  fn: () => T | Promise<T>
): Promise<T> {
  const holder = config.ai as { backend: 'ollama' | 'lmstudio' };
  const previous = holder.backend;
  holder.backend = backend;
  try {
    return await fn();
  } finally {
    holder.backend = previous;
  }
}

test('the chat model follows the active backend', async () => {
  await withBackend('ollama', () => {
    assertStrict.equal(config.chatModel, config.ollama.chatModel);
  });
  await withBackend('lmstudio', () => {
    assertStrict.equal(config.chatModel, config.lmstudio.chatModel);
  });
});

test('the vision model follows the active backend', async () => {
  await withBackend('ollama', () => {
    assertStrict.equal(config.visionModel, config.ollama.visionModel);
  });
  await withBackend('lmstudio', () => {
    assertStrict.equal(config.visionModel, config.lmstudio.visionModel);
  });
});

test('the embedding model follows the active backend', async () => {
  await withBackend('ollama', () => {
    assertStrict.equal(config.embedModel, config.ollama.embedModel);
  });
  await withBackend('lmstudio', () => {
    assertStrict.equal(config.embedModel, config.lmstudio.embedModel);
  });
});

test('the runtime base URL follows the active backend', async () => {
  await withBackend('ollama', () => {
    assertStrict.equal(config.runtimeBaseUrl, config.ollama.baseUrl);
  });
  await withBackend('lmstudio', () => {
    assertStrict.equal(config.runtimeBaseUrl, config.lmstudio.baseUrl);
  });
});

test('the runtime label names the active runtime', async () => {
  await withBackend('ollama', () => {
    assertStrict.equal(config.runtimeLabel, 'Ollama');
  });
  await withBackend('lmstudio', () => {
    assertStrict.equal(config.runtimeLabel, 'LM Studio');
  });
});

test('the LM Studio base URL ends in /v1', () => {
  // LM Studio's OpenAI-compatible endpoints live under `/v1`, and the
  // client appends `/chat/completions` to the configured base. A base
  // without the `/v1` would address a path LM Studio does not serve.
  assertStrict.match(
    config.lmstudio.baseUrl,
    /\/v1$/,
    `the LM Studio base URL was ${config.lmstudio.baseUrl}`
  );
});

// ---------------------------------------------------------------------------
// The example environment
// ---------------------------------------------------------------------------

/** The example environment file, read from the project root. */
function readEnvExample(): string {
  const root = (config as { projectRoot?: string }).projectRoot;
  return fs.readFileSync(path.join(root ?? process.cwd(), '.env.example'), 'utf8');
}

test('the example environment names the backend switch', () => {
  assertStrict.match(
    readEnvExample(),
    /^\s*AI_BACKEND\s*=/m,
    'the example environment does not name AI_BACKEND'
  );
});

test('the example environment names every LM Studio setting', () => {
  const example = readEnvExample();
  for (const name of [
    'LMSTUDIO_BASE_URL',
    'LMSTUDIO_CHAT_MODEL',
    'LMSTUDIO_VISION_MODEL',
    'LMSTUDIO_EMBED_MODEL',
    'LMSTUDIO_API_KEY',
    'LMSTUDIO_TIMEOUT_MS',
  ]) {
    assertStrict.match(
      example,
      new RegExp(`^\\s*${name}\\s*=`, 'm'),
      `the example environment does not name ${name}`
    );
  }
});

test('the example environment still names every Ollama setting', () => {
  // Switching the backend must not cost the Ollama settings: a
  // deployment that changes its mind should find the settings waiting.
  const example = readEnvExample();
  for (const name of [
    'OLLAMA_BASE_URL',
    'OLLAMA_CHAT_MODEL',
    'OLLAMA_VISION_MODEL',
    'OLLAMA_EMBED_MODEL',
    'OLLAMA_TIMEOUT_MS',
  ]) {
    assertStrict.match(
      example,
      new RegExp(`^\\s*${name}\\s*=`, 'm'),
      `the example environment does not name ${name}`
    );
  }
});
