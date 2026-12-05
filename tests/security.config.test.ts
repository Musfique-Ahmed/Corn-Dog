import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * F2-T8 — a deployment cannot run in production with an unset or
 * undocumented secret.
 *
 * The session cookie is signed with `TRUSTCAL_COOKIE_SECRET`. When it
 * is unset the server generates one at startup and keeps it in memory.
 * That is a reasonable development convenience and a production
 * defect: every restart invalidates every session, and two instances
 * behind a load balancer sign with different secrets, so a cookie
 * issued by one is rejected by the other.
 *
 * The tests here cover four things:
 *
 *   1. The production guard — it refuses, and it names the variable.
 *   2. The cookie's `Secure` attribute — on by default in production.
 *   3. Development — it keeps working with no secret at all.
 *   4. The example environment file — it names every security
 *      variable, so a deployment can be configured from the file
 *      rather than from memory.
 */

import {
  assertProductionConfig,
  ProductionConfigError,
  REQUIRED_PRODUCTION_VARS,
  cookieSecureFromEnv,
  config,
} from '../server/config';
import { buildSetCookie, buildClearCookie } from '../server/auth/cookie';
import { log } from '../server/logger';

// ---------------------------------------------------------------------------
// The production guard
// ---------------------------------------------------------------------------

test('a production configuration with no cookie secret refuses to start', () => {
  const err = (() => {
    try {
      assertProductionConfig({ NODE_ENV: 'production' });
      return null;
    } catch (e) {
      return e;
    }
  })();

  assertStrict.ok(err, 'the guard accepted a production configuration with no secret');
  assertStrict.ok(
    err instanceof ProductionConfigError,
    `the guard threw ${err?.constructor?.name} rather than a ProductionConfigError`
  );
});

test('the refusal names the missing variable', () => {
  let err: unknown;
  try {
    assertProductionConfig({ NODE_ENV: 'production' });
  } catch (e) {
    err = e;
  }
  const message = err instanceof Error ? err.message : String(err);
  assertStrict.match(
    message,
    /TRUSTCAL_COOKIE_SECRET/,
    `the refusal did not name the variable: ${message}`
  );
});

test('the refusal explains why the variable is needed', () => {
  let err: unknown;
  try {
    assertProductionConfig({ NODE_ENV: 'production' });
  } catch (e) {
    err = e;
  }
  const message = err instanceof Error ? err.message : String(err);
  assertStrict.match(
    message,
    /session cookie/i,
    `the refusal did not explain what the variable is for: ${message}`
  );
});

test('every missing variable is reported at once', () => {
  // One restart per missing variable is one restart too many.
  const missing = REQUIRED_PRODUCTION_VARS.map((entry) => entry.name).filter(
    (name) => name !== 'TRUSTCAL_COOKIE_SECRET'
  );
  let err: unknown;
  try {
    assertProductionConfig({ NODE_ENV: 'production' });
  } catch (e) {
    err = e;
  }
  assertStrict.ok(err instanceof ProductionConfigError);
  assertStrict.deepEqual(
    (err as ProductionConfigError).missing,
    REQUIRED_PRODUCTION_VARS.map((entry) => entry.name),
    'the refusal did not report every missing variable'
  );
  assertStrict.ok(missing.length >= 0);
});

test('a production configuration with a cookie secret is accepted', () => {
  assertStrict.doesNotThrow(() => {
    assertProductionConfig({
      NODE_ENV: 'production',
      TRUSTCAL_COOKIE_SECRET: 'a'.repeat(64),
    });
  });
});

test('an empty cookie secret is treated as missing', () => {
  assertStrict.throws(
    () =>
      assertProductionConfig({
        NODE_ENV: 'production',
        TRUSTCAL_COOKIE_SECRET: '',
      }),
    ProductionConfigError
  );
});

test('a development configuration with no secret starts', () => {
  // The whole point of the in-memory fallback is that a developer can
  // run `npm run dev` with no `.env` at all.
  assertStrict.doesNotThrow(() => {
    assertProductionConfig({ NODE_ENV: 'development' });
  });
  assertStrict.doesNotThrow(() => {
    assertProductionConfig({});
  });
});

test('a test configuration is not treated as production', () => {
  assertStrict.doesNotThrow(() => {
    assertProductionConfig({ NODE_ENV: 'test' });
  });
});

// ---------------------------------------------------------------------------
// The secure attribute
// ---------------------------------------------------------------------------

/**
 * Runs `fn` with a temporary change to the configuration, and puts the
 * configuration back afterwards.
 *
 * The configuration object is read at call time by the cookie builder,
 * so a test can change the `cookieSecure` field and the next cookie
 * reflects it.
 */
async function withCookieSecure<T>(
  value: boolean,
  fn: () => T | Promise<T>
): Promise<T> {
  const holder = config as { cookieSecure?: boolean };
  const previous = holder.cookieSecure;
  holder.cookieSecure = value;
  try {
    return await fn();
  } finally {
    holder.cookieSecure = previous;
  }
}

test('a production cookie carries the secure attribute', async () => {
  await withCookieSecure(true, () => {
    const header = buildSetCookie('11111111-2222-3333-4444-555555555555');
    assertStrict.match(
      header,
      /(?:^|;\s*)Secure(?:;|$)/,
      `the production cookie did not carry the secure attribute: ${header}`
    );
  });
});

test('a development cookie does not carry the secure attribute', async () => {
  // A local development server speaks http, and a browser drops a
  // secure cookie on an http origin — so the development cookie must
  // not carry it, or every development session would vanish.
  await withCookieSecure(false, () => {
    const header = buildSetCookie('11111111-2222-3333-4444-555555555555');
    assertStrict.doesNotMatch(
      header,
      /(?:^|;\s*)Secure(?:;|$)/,
      `the development cookie carried the secure attribute: ${header}`
    );
  });
});

test('the cookie carries the other protective attributes', () => {
  const header = buildSetCookie('11111111-2222-3333-4444-555555555555');
  assertStrict.match(header, /(?:^|;\s*)HttpOnly(?:;|$)/);
  assertStrict.match(header, /SameSite=Lax/);
  assertStrict.match(header, /Path=\//);
});

test('the clearing cookie carries the secure attribute too', async () => {
  // A browser will not let a plain `Secure` cookie be overwritten by a
  // cookie without the attribute, so a clearing cookie that dropped it
  // would leave the session in place.
  await withCookieSecure(true, () => {
    const header = buildClearCookie();
    assertStrict.match(
      header,
      /(?:^|;\s*)Secure(?:;|$)/,
      `the clearing cookie did not carry the secure attribute: ${header}`
    );
    assertStrict.match(header, /Max-Age=0/);
  });
});

test('the secure attribute is on by default in production', () => {
  // The decisive case: a production deployment that does not set the
  // switch at all must still get a secure cookie.
  assertStrict.equal(
    cookieSecureFromEnv({ NODE_ENV: 'production' }),
    true,
    'a production deployment with no TRUSTCAL_COOKIE_SECURE would issue a cookie that can travel over plain HTTP'
  );
});

test('the secure attribute is off by default in development', () => {
  // A local development server speaks http, and a browser drops a
  // secure cookie on an http origin — so a development install must
  // not get one by default.
  assertStrict.equal(cookieSecureFromEnv({ NODE_ENV: 'development' }), false);
  assertStrict.equal(cookieSecureFromEnv({}), false);
});

test('the secure switch is honoured in both directions', () => {
  assertStrict.equal(
    cookieSecureFromEnv({ NODE_ENV: 'production', TRUSTCAL_COOKIE_SECURE: 'false' }),
    false,
    'the switch did not turn the secure attribute off in production'
  );
  assertStrict.equal(
    cookieSecureFromEnv({ NODE_ENV: 'development', TRUSTCAL_COOKIE_SECURE: 'true' }),
    true,
    'the switch did not turn the secure attribute on in development'
  );
});

test('the loaded configuration matches the environment it was loaded from', () => {
  // The configuration object is built once at import, from the real
  // environment. Whatever that environment is, the loaded value must
  // agree with the resolver's answer for it.
  const holder = config as { cookieSecure?: boolean };
  assertStrict.equal(
    holder.cookieSecure,
    cookieSecureFromEnv(process.env),
    'the loaded configuration disagrees with the resolver'
  );
});

// ---------------------------------------------------------------------------
// The example environment file
// ---------------------------------------------------------------------------

/** The example environment file, read from the project root. */
function readEnvExample(): string {
  const root = (config as { projectRoot?: string }).projectRoot;
  const file = path.join(root ?? process.cwd(), '.env.example');
  return fs.readFileSync(file, 'utf8');
}

test('the example environment names the cookie secret', () => {
  assertStrict.match(
    readEnvExample(),
    /^\s*TRUSTCAL_COOKIE_SECRET\s*=/m,
    'the example environment does not name TRUSTCAL_COOKIE_SECRET'
  );
});

test('the example environment names the cookie secure switch', () => {
  assertStrict.match(
    readEnvExample(),
    /^\s*TRUSTCAL_COOKIE_SECURE\s*=/m,
    'the example environment does not name TRUSTCAL_COOKIE_SECURE'
  );
});

test('the example environment names the permitted origins', () => {
  assertStrict.match(
    readEnvExample(),
    /^\s*TRUSTCAL_ALLOWED_ORIGINS\s*=/m,
    'the example environment does not name TRUSTCAL_ALLOWED_ORIGINS'
  );
});

test('the example environment names the body cap', () => {
  assertStrict.match(
    readEnvExample(),
    /^\s*REQUEST_BODY_LIMIT_MB\s*=/m,
    'the example environment does not name REQUEST_BODY_LIMIT_MB'
  );
});

test('the example environment names the pasted-text cap', () => {
  assertStrict.match(
    readEnvExample(),
    /^\s*MAX_TEXT_SIZE_MB\s*=/m,
    'the example environment does not name MAX_TEXT_SIZE_MB'
  );
});

test('the pasted-text cap is clamped to at least a megabyte', () => {
  // A cap below 1 MiB would refuse every legitimate paste, and a
  // misconfigured `MAX_TEXT_SIZE_MB=0` would refuse every paste at
  // all. The config clamps it.
  assertStrict.ok(
    config.storage.maxTextBytes >= 1024 * 1024,
    `the text cap was ${config.storage.maxTextBytes} bytes, below the 1 MiB floor`
  );
});

test('the pasted-text cap is a whole number of megabytes', () => {
  // The refusal message reports the limit in megabytes, so the value
  // has to divide evenly — otherwise the message says "0 MB" for a cap
  // that is not zero.
  assertStrict.equal(
    config.storage.maxTextBytes % (1024 * 1024),
    0,
    `the text cap was ${config.storage.maxTextBytes} bytes, which is not a whole number of megabytes`
  );
});

test('the example environment names the log level', () => {
  assertStrict.match(
    readEnvExample(),
    /^\s*LOG_LEVEL\s*=/m,
    'the example environment does not name LOG_LEVEL'
  );
});

test('the example environment names every rate-limit setting', () => {
  const example = readEnvExample();
  for (const tier of ['AUTH', 'GENERATION', 'INGESTION', 'GENERAL']) {
    assertStrict.match(
      example,
      new RegExp(`^\\s*RATE_LIMIT_${tier}_LIMIT\\s*=`, 'm'),
      `the example environment does not name RATE_LIMIT_${tier}_LIMIT`
    );
    assertStrict.match(
      example,
      new RegExp(`^\\s*RATE_LIMIT_${tier}_WINDOW_MS\\s*=`, 'm'),
      `the example environment does not name RATE_LIMIT_${tier}_WINDOW_MS`
    );
  }
});

test('every required production variable is documented in the example', () => {
  const example = readEnvExample();
  for (const entry of REQUIRED_PRODUCTION_VARS) {
    assertStrict.match(
      example,
      new RegExp(`^\\s*${entry.name}\\s*=`, 'm'),
      `the example environment does not name the required variable ${entry.name}`
    );
  }
});

// ---------------------------------------------------------------------------
// The log level
// ---------------------------------------------------------------------------

/**
 * Runs `fn` with the console captured, and returns what each level
 * wrote.
 */
async function captureLog(fn: () => void): Promise<{
  debug: string[];
  info: string[];
  warn: string[];
  error: string[];
}> {
  const captured = { debug: [] as string[], info: [] as string[], warn: [] as string[], error: [] as string[] };
  const originals = {
    debug: console.debug,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  console.debug = (...args: unknown[]) => captured.debug.push(args.join(' '));
  console.info = (...args: unknown[]) => captured.info.push(args.join(' '));
  console.warn = (...args: unknown[]) => captured.warn.push(args.join(' '));
  console.error = (...args: unknown[]) => captured.error.push(args.join(' '));
  try {
    fn();
  } finally {
    console.debug = originals.debug;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
  }
  return captured;
}

/**
 * Runs `fn` with the log level set to `level`.
 */
async function withLogLevel<T>(level: string, fn: () => T): Promise<T> {
  const holder = config as { logLevel?: string };
  const previous = holder.logLevel;
  holder.logLevel = level;
  try {
    return await fn();
  } finally {
    holder.logLevel = previous;
  }
}

test('the log level silences the levels below it', async () => {
  await withLogLevel('warn', async () => {
    const captured = await captureLog(() => {
      log.debug('a debug line');
      log.info('an info line');
      log.warn('a warning line');
      log.error('an error line');
    });
    assertStrict.equal(captured.debug.length, 0, 'a debug line was written at the warn level');
    assertStrict.equal(captured.info.length, 0, 'an info line was written at the warn level');
    assertStrict.equal(captured.warn.length, 1, 'the warning line was not written');
    assertStrict.equal(captured.error.length, 1, 'the error line was not written');
  });
});

test('the log level writes everything at the debug level', async () => {
  await withLogLevel('debug', async () => {
    const captured = await captureLog(() => {
      log.debug('a debug line');
      log.info('an info line');
    });
    assertStrict.equal(captured.debug.length, 1);
    assertStrict.equal(captured.info.length, 1);
  });
});

test('the log level writes only errors at the error level', async () => {
  await withLogLevel('error', async () => {
    const captured = await captureLog(() => {
      log.debug('a debug line');
      log.info('an info line');
      log.warn('a warning line');
      log.error('an error line');
    });
    assertStrict.equal(captured.debug.length, 0);
    assertStrict.equal(captured.info.length, 0);
    assertStrict.equal(captured.warn.length, 0);
    assertStrict.equal(captured.error.length, 1);
  });
});

// ---------------------------------------------------------------------------
// The server's own start
// ---------------------------------------------------------------------------

/**
 * The compiled server entry point.
 *
 * The guard is called by the bootstrap, so the only way to assert that
 * *the server* refuses to start is to start the server. The test
 * runs it as a child process with a controlled environment and reads
 * what it printed.
 */
function serverEntryPoint(): string {
  const root = (config as { projectRoot?: string }).projectRoot ?? process.cwd();
  const entry = path.join(root, 'dist', 'server', 'server', 'index.js');
  if (!fs.existsSync(entry)) {
    throw new Error(
      `the compiled server is not at ${entry}; run "npm run build" before the tests`
    );
  }
  return entry;
}

interface StartResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the server with the given environment and waits for it to
 * exit. The server is given a port and a database URL it cannot reach,
 * so the only thing that can stop it is the configuration check.
 */
async function startServer(env: Record<string, string>): Promise<StartResult> {
  const { spawn } = await import('node:child_process');
  const entry = serverEntryPoint();

  return new Promise<StartResult>((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        NODE_ENV: 'production',
        // A port nothing listens on, so the server cannot come up even
        // if the configuration check passes.
        SERVER_PORT: '1',
        SERVER_HOST: '127.0.0.1',
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:1/trustcal',
        // Keep the run short: no migrations are attempted because the
        // configuration check refuses first.
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`the server did not exit within 15 seconds:\n${stdout}\n${stderr}`));
    }, 15_000);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('the server refuses to start in production with no cookie secret', async () => {
  // The decisive test: not the guard in isolation, but the server.
  const result = await startServer({ TRUSTCAL_COOKIE_SECRET: '' });
  const output = `${result.stdout}\n${result.stderr}`;

  assertStrict.notEqual(
    result.code,
    0,
    `the server started in production with no cookie secret:\n${output}`
  );
  assertStrict.match(
    output,
    /TRUSTCAL_COOKIE_SECRET/,
    `the refusal did not name the variable:\n${output}`
  );
});

test('the refusal happens before the database is touched', async () => {
  // A misconfigured deployment must not run migrations against a
  // production database before it is refused.
  const result = await startServer({ TRUSTCAL_COOKIE_SECRET: '' });
  const output = `${result.stdout}\n${result.stderr}`;
  assertStrict.doesNotMatch(
    output,
    /ECONNREFUSED|connect|postgres/i,
    `the server reached the database before refusing:\n${output}`
  );
});

test('the server starts in production with a cookie secret', async () => {
  // The positive case: the guard must not refuse a complete
  // production configuration. The server then fails to reach the
  // database, which is a different failure and proves the guard let
  // the start proceed.
  const result = await startServer({
    TRUSTCAL_COOKIE_SECRET: 'a'.repeat(64),
  });
  const output = `${result.stdout}\n${result.stderr}`;
  assertStrict.doesNotMatch(
    output,
    /TRUSTCAL_COOKIE_SECRET/,
    `the guard refused a complete production configuration:\n${output}`
  );
});

test('the server starts in development with no cookie secret', async () => {
  const result = await startServer({
    NODE_ENV: 'development',
    TRUSTCAL_COOKIE_SECRET: '',
  });
  const output = `${result.stdout}\n${result.stderr}`;
  assertStrict.doesNotMatch(
    output,
    /TRUSTCAL_COOKIE_SECRET/,
    `the guard refused a development configuration:\n${output}`
  );
});
