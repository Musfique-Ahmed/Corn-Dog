/**
 * The live test runner.
 *
 * **Why a script and not an npm inline command.** Setting an
 * environment variable for a child process has to be done in the
 * child's own environment, and the syntax for that differs per shell:
 * `TRUSTCAL_LIVE_AI=1 cmd` is bash, and it does not work in PowerShell
 * or in `cmd.exe`. This repository is developed on Windows, so a bash
 * one-liner would be broken exactly where it is used.
 *
 * `cross-env` would solve it, but that is a new dependency, and a
 * dependency is a heavier answer than the problem deserves: setting
 * `process.env` in Node and spawning a child inherits the variable
 * portably, on every platform, with nothing added to the tree.
 *
 * **What it does.**
 *
 *   1. Builds the server (`tsc -p tsconfig.server.json`), because the
 *      test files are TypeScript and the runner executes the compiled
 *      JavaScript — the same way `npm test` does.
 *   2. Sets `TRUSTCAL_LIVE_AI=1` in the child's environment. That is
 *      the gate the live files check; without it they skip.
 *   3. Runs only the live test files.
 *
 * **It does not touch the hermetic suite.** `npm test` is unchanged:
 * the live files are excluded from its glob so that `npm test` never
 * reaches the network, and so the live files are never run
 * accidentally.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const root = path.resolve(__dirname, '..');

/**
 * The local TypeScript compiler.
 *
 * `npx tsc` is *not* used: `npx` tries to fetch `tsc` from the registry
 * when it cannot resolve the local one, and on this repository Windows host
 * that produced an interactive "Need to install the following packages:
 * tsc@2.0.4 / Ok to proceed? (y)" prompt -- a hang, in a script that is
 * supposed to be non-interactive. `typescript` is a declared devDependency,
 * so the compiler is resolved from `node_modules` directly.
 */
const TSC = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');

/**
 * The variables the live deployment is configured by.
 *
 * These are the keys the server reads out of the environment, and they are
 * the ones a stale shell export can shadow. They are listed explicitly
 * rather than merged wholesale, because the merge below is an *override*
 * and an override of everything would let an unrelated exported variable
 * in the machine environment replace the project's own configuration.
 */
const DEPLOYMENT_KEYS = [
  'AI_BACKEND',
  'AI_TIMEOUT_MS',
  'PUKU_AI_API_KEY',
  'PUKU_BASE_URL',
  'PUKU_CHAT_MODEL',
  'PUKU_VISION_MODEL',
  'PUKU_TIMEOUT_MS',
  'EMBED_BACKEND',
  'VISION_BACKEND',
  'OLLAMA_BASE_URL',
  'OLLAMA_CHAT_MODEL',
  'OLLAMA_VISION_MODEL',
  'OLLAMA_EMBED_MODEL',
  'LMSTUDIO_BASE_URL',
  'LMSTUDIO_CHAT_MODEL',
  'LMSTUDIO_VISION_MODEL',
  'LMSTUDIO_EMBED_MODEL',
  'LMSTUDIO_API_KEY',
  'DATABASE_URL',
  'DATABASE_HOST',
  'DATABASE_PORT',
  'DATABASE_USER',
  'DATABASE_PASSWORD',
  'DATABASE_NAME',
  'TRUSTCAL_DEFAULT_USER_EMAIL',
  'TRUSTCAL_DEFAULT_USER_NAME',
  'TRUSTCAL_DEFAULT_USER_REGION',
  'TRUSTCAL_ENABLE_DEV_AUTH',
  'TRUSTCAL_ALLOWED_ORIGINS',
  'TRUSTCAL_COOKIE_SECRET',
  'TRUSTCAL_COOKIE_SECURE',
  'NODE_ENV',
];

/**
 * The project environment file, if there is one.
 *
 * The live suite must check the deployment the project describes, not
 * whatever happens to be exported in the shell that launched it. A stale
 * `AI_BACKEND=ollama` or a placeholder key left in the machine
 * environment would otherwise silently replace the project's own
 * configuration, and the suite would then report on a deployment that
 * is not the one being developed.
 *
 * The file is optional: a deployment that configures the server entirely
 * through the process environment has no `.env` and must still run.
 *
 * The values are read *fresh* rather than through `dotenv/config`,
 * because that loader does not override a variable that is already
 * present in the process environment, and the stale value is exactly
 * what has to be replaced.
 */
function readProjectEnv() {
  const envPath = path.join(root, '.env');
  if (!fs.existsSync(envPath)) return {};
  try {
    return dotenv.parse(fs.readFileSync(envPath));
  } catch (err) {
    console.warn(
      `[test:live] could not read .env: ${err instanceof Error ? err.message : String(err)}`
    );
    return {};
  }
}

/**
 * The child's environment.
 *
 * **The rule, in one sentence: a variable named in
 * `TRUSTCAL_LIVE_ENV_OVERRIDE` is taken from the runner's own
 * environment; every other deployment variable is taken from the
 * project's `.env` when the file mentions it, and from the inherited
 * environment when the file does not.**
 *
 * **Why the `.env` has to win by default.** The server loads its
 * configuration with `import 'dotenv/config'`, and dotenv does **not**
 * override a variable that is already present in the process
 * environment. So a stale export left in the machine environment --
 * `AI_BACKEND=ollama`, or a placeholder key -- silently replaces the
 * project's own configuration, and the live suite then reports on a
 * deployment that is not the one being developed. It fails for a reason
 * that has nothing to do with the code under test, and the failure names
 * the wrong thing.
 *
 * So the merge here is an *override* in the project's favour: the values
 * in `.env` are applied over the inherited environment. When the `.env`
 * does not mention a variable, the inherited one is left alone -- the
 * machine's `PATH` and `TEMP` are not the project's business.
 *
 * **Why the explicit override still wins.** The merge above exists to
 * stop a *stale* export from shadowing the deployment. It must not also
 * stop a *deliberate* one, because the negative control -- proving that
 * the suite really detects a misconfigured deployment -- has to be able
 * to inject a bogus key and watch the suite fail. So an override is
 * never inferred from "the variable happens to be set": it has to be
 * *named*, through `TRUSTCAL_LIVE_ENV_OVERRIDE`. That is what makes
 * the difference between a stale value and an intended one observable
 * rather than a guess.
 *
 * The result is passed to the child as its complete environment, so the
 * compiled server sees exactly the deployment the project describes.
 */
function buildChildEnv(projectEnv) {
  const env = { ...process.env };

  // The deployment variables come from the project file, replacing the
  // inherited ones, so a stale value cannot win.
  //
  // A variable the project file does not mention keeps the inherited
  // value. A variable the file does mention always wins, because the
  // file is the deployment.
  for (const key of DEPLOYMENT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(projectEnv, key)) {
      env[key] = projectEnv[key];
    }
  }

  // **The one exception: an explicit override.**
  //
  // The merge above exists to stop a *stale* export from shadowing the
  // deployment. It must not also stop a *deliberate* one, because the
  // negative control -- proving that the suite really detects a
  // misconfigured deployment -- has to be able to inject a bogus key and
  // watch the suite fail. `TRUSTCAL_LIVE_ENV_OVERRIDE` names the
  // variables that are taken from the runner's own environment instead of
  // the project file, comma separated:
  //
  //     TRUSTCAL_LIVE_ENV_OVERRIDE=PUKU_AI_API_KEY npm run test:live
  //
  // Nothing else is affected, and the override is reported on the
  // console so a run that used one is never mistaken for a run that did
  // not.
  const overrideSpec = process.env.TRUSTCAL_LIVE_ENV_OVERRIDE;
  if (overrideSpec) {
    for (const raw of overrideSpec.split(',')) {
      const key = raw.trim();
      if (!key) continue;
      const value = process.env[key];
      if (value === undefined) {
        console.warn(
          `[test:live] TRUSTCAL_LIVE_ENV_OVERRIDE names "${key}", but it is not set in the environment`
        );
        continue;
      }
      env[key] = value;
      console.log(`[test:live] override: ${key} is taken from the environment, not from .env`);
    }
  }

  // The identity the child will actually use, reported so a human can
  // see whether the right configuration took effect. Only the masked
  // form of the key is shown -- first 6 and last 4 characters -- never
  // the key itself.
  reportEffectiveConfig(env);

  return env;
}

/**
 * A masked form of a secret: the first 6 and the last 4 characters.
 *
 * Enough to tell two keys apart in a log line; not enough to use one.
 * A short secret is masked away entirely rather than half-revealed.
 */
function maskSecret(secret) {
  if (!secret) return '(empty)';
  if (secret.length <= 12) return '*'.repeat(secret.length);
  return `${secret.slice(0, 6)}…${secret.slice(-4)}`;
}

/**
 * Report the configuration the child will run with.
 *
 * The live suite is only meaningful if it ran against the deployment the
 * project describes, so the runner says out loud which backend it
 * resolved and which key identity it is about to use. A run that silently
 * used a stale `AI_BACKEND=ollama` is exactly the failure this reporting
 * exists to make visible.
 *
 * The key is only ever printed masked.
 */
function reportEffectiveConfig(env) {
  const backend = env.AI_BACKEND || '(unset)';
  const key = env.PUKU_AI_API_KEY || '';
  console.log(`[test:live] backend: ${backend}`);
  console.log(`[test:live] key: ${maskSecret(key)}`);
  if (backend !== 'puku') {
    console.warn(
      `[test:live] warning: AI_BACKEND is not "puku" — the live suite expects the hosted Puku backend`
    );
  }
  if (!key) {
    console.warn('[test:live] warning: PUKU_AI_API_KEY is empty — the live suite will fail');
  }
}

/**
 * Whether the live suite was asked for.
 *
 * The gate is `TRUSTCAL_LIVE_AI=1`. The runner *sets* it for the child --
 * setting it is the runner's whole reason for existing -- but it also
 * honours a gate that is already off, so `TRUSTCAL_LIVE_AI=0` is a way to
 * run the live files and watch them skip themselves.
 */
function liveGateEnabled() {
  const raw = process.env.TRUSTCAL_LIVE_AI;
  if (raw === undefined) return true;
  return raw.trim() !== '0';
}

/** The compiled live test files. */
const LIVE_TEST_FILES = [
  'dist/server/tests/live.puku.test.js',
  'dist/server/tests/live.chatPath.test.js',
];

function run(cmd, args, env) {
  return new Promise((resolve) => {
    // `shell: false` throughout. The commands are invoked through the
    // current Node binary (`process.execPath`), so there is no `.cmd`
    // shim to resolve and no shell to quote for -- and a shell would
    // split a path like `C:\Program Files\nodejs\node.exe` on the space.
    const child = spawn(cmd, args, {
      cwd: root,
      stdio: 'inherit',
      shell: false,
      env,
    });
    child.on('exit', (code) => resolve(code ?? 1));
    child.on('error', (err) => {
      console.error(`[test:live] ${cmd} could not be started: ${err.message}`);
      resolve(1);
    });
  });
}

(async () => {
  console.log('[test:live] building the server...');
  // The *local* compiler, resolved from `node_modules` -- never `npx`,
  // which would try to fetch `tsc` from the registry and prompt on a
  // host with no network.
  const buildCode = await run(process.execPath, [TSC, '-p', 'tsconfig.server.json'], process.env);
  if (buildCode !== 0) {
    console.error('[test:live] the build failed — the live suite cannot run');
    process.exit(buildCode);
  }

  if (!liveGateEnabled()) {
    console.log('[test:live] TRUSTCAL_LIVE_AI=0 — the live suite was not asked for.');
    console.log('[test:live] nothing was sent to the network and no quota was spent.');
    process.exit(0);
  }

  console.log('[test:live] running the live suite against the real API (TRUSTCAL_LIVE_AI=1)');
  console.log('[test:live] this spends real quota on the hosted AI API');

  // The project's own configuration, applied *over* the inherited
  // environment, so the deployment under test is the one the project
  // describes rather than whatever a stale shell variable happens to say.
  const env = buildChildEnv(readProjectEnv());

  // The gate. The child inherits it, so the live files run instead of
  // skipping.
  env.TRUSTCAL_LIVE_AI = '1';

  const code = await run(process.execPath, ['--test', ...LIVE_TEST_FILES], env);
  process.exit(code);
})();
