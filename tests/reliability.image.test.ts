import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * F3-T8 — the container image.
 *
 * The project had no image definition, so a deployment was a checkout
 * on a host with Node installed — which is not a deployment, it is a
 * machine that happens to be running the code.
 *
 * The image definition is asserted *by reading it*, not by building it.
 * A build needs a Docker daemon, which the test suite cannot assume
 * exists; a test that requires one is a test that fails on a
 * developer's machine for a reason that has nothing to do with the
 * code. So the properties that matter are pinned as statements about
 * the definition — the stage structure, the copies, the runtime
 * dependencies, the start command — and the definition is what the
 * CI job then builds.
 *
 * The properties pinned here are the ones a mistake would actually
 * cause:
 *
 *   1. The server is compiled and the client is built.
 *   2. The server is started from the compiled path.
 *   3. The final stage installs only the runtime dependencies.
 *   4. No environment file is copied into any stage.
 *   5. The process does not run as root.
 */

/**
 * The project root.
 *
 * Found by walking up until `package.json` appears, the same way the
 * configuration module finds it. The compiled test lives at
 * `dist/server/tests/`, so the root is three levels up — but a fixed
 * number of levels is a guess that breaks the moment the output
 * layout changes.
 */
function findProjectRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

const projectRoot = findProjectRoot(__dirname);

function readProjectFile(name: string): string {
  const p = path.join(projectRoot, name);
  if (!fs.existsSync(p)) {
    throw new Error(`the project has no ${name}`);
  }
  return fs.readFileSync(p, 'utf8');
}

const dockerfile = readProjectFile('Dockerfile');
const dockerignore = readProjectFile('.dockerignore');

/**
 * The stages of the image definition.
 *
 * A stage is a `FROM ... AS name` line. The definition is split at
 * those lines, so each stage's own instructions can be examined on
 * their own — a `COPY` in the builder says nothing about what the
 * runtime stage carries.
 */
function stages(): Record<string, string> {
  const lines = dockerfile.split('\n');
  const found: Array<{ name: string; body: string[] }> = [];
  let current: { name: string; body: string[] } | null = null;

  for (const line of lines) {
    const from = /^\s*FROM\s+\S+(?:\s+AS\s+(\S+))?\s*$/i.exec(line);
    if (from) {
      if (current) found.push(current);
      current = { name: (from[1] ?? '').toLowerCase(), body: [] };
      continue;
    }
    if (current) current.body.push(line);
  }
  if (current) found.push(current);

  const out: Record<string, string> = {};
  for (const s of found) out[s.name] = s.body.join('\n');
  return out;
}

const all = stages();

/**
 * The final stage — the one the image actually runs.
 *
 * It is the stage with no `FROM` after it, which is the stage the
 * `CMD` belongs to.
 */
function finalStageName(): string {
  const names = Object.keys(all);
  assertStrict.ok(names.length > 0, 'the image definition declares no stages');
  return names[names.length - 1];
}

// ---------------------------------------------------------------------------
// The definition builds the application
// ---------------------------------------------------------------------------

test('the image definition compiles the server and builds the client', () => {
  assertStrict.ok(
    /npm\s+run\s+build\b/.test(dockerfile),
    'the definition never runs the server build'
  );
  assertStrict.ok(
    /npm\s+run\s+build:client\b/.test(dockerfile),
    'the definition never runs the client build'
  );
});

test('the image definition has a builder stage and a separate final stage', () => {
  const names = Object.keys(all);
  assertStrict.ok(
    names.length >= 2,
    `the definition declares ${names.length} stage(s); a multi-stage build needs at least two`
  );
  assertStrict.ok(
    names.includes('builder'),
    `the definition has no stage named "builder"; it has ${names.join(', ')}`
  );
});

test('the final stage installs only the runtime dependencies', () => {
  const finalStage = all[finalStageName()];
  // The final stage must not install the development dependencies. It
  // copies the runtime tree from the builder instead.
  assertStrict.ok(
    !/npm\s+(ci|install)[^\n]*--include=dev/.test(finalStage),
    'the final stage installs the development dependencies'
  );
  assertStrict.ok(
    /npm\s+ci\s+--omit=dev/.test(dockerfile),
    'the definition never installs the production-only dependency tree'
  );
});

test('the final stage carries the compiled server and the built client', () => {
  const finalStage = all[finalStageName()];
  assertStrict.ok(
    /COPY\s+--from=builder\s+\/app\/dist\/server\s+\.\/dist\/server/.test(finalStage),
    'the final stage does not copy the compiled server'
  );
  assertStrict.ok(
    /COPY\s+--from=builder\s+\/app\/client\/dist\s+\.\/client\/dist/.test(finalStage),
    'the final stage does not copy the built client'
  );
});

// ---------------------------------------------------------------------------
// The image starts the application
// ---------------------------------------------------------------------------

test('the image starts the server from the compiled path', () => {
  // The start command in `package.json` is
  // `node dist/server/server/index.js` — the compiled output lands
  // under `dist/server/` because the emitted tree is rooted at the
  // project root while the source lives under `server/`.
  const pkg = JSON.parse(readProjectFile('package.json')) as {
    scripts?: Record<string, string>;
  };
  const start = pkg.scripts?.start ?? '';
  assertStrict.ok(start, 'the project has no start script');

  // The CMD is a JSON array: `["node", "dist/server/server/index.js"]`.
  // The whole array is read, because the *executable* and its argument
  // are two separate strings and either one alone proves nothing.
  //
  // The search is over the *final stage* only, and takes the **last**
  // CMD in it: the health check also carries a CMD — `CMD node -e
  // "fetch(...)"`, on a continuation line — and it comes first in the
  // file. The image's own start command is the last one, because a
  // Dockerfile's final CMD is the command the image runs.
  const finalStage = all[finalStageName()];
  const cmdMatches = [
    ...finalStage.matchAll(/^\s*CMD\s+(\[[^\]]*\]|"[^"]*"|\S+)/gim),
  ];
  assertStrict.ok(cmdMatches.length > 0, 'the final stage has no CMD');
  const cmdMatch = cmdMatches[cmdMatches.length - 1];
  const raw = cmdMatch[1].trim();

  let parts: string[];
  if (raw.startsWith('[')) {
    parts = (JSON.parse(raw) as string[]);
  } else {
    parts = [raw];
  }

  assertStrict.ok(
    parts.includes('dist/server/server/index.js'),
    `the image starts ${parts.join(' ')}, which is not the compiled server`
  );
  assertStrict.ok(
    parts[0] === 'node',
    `the image starts ${parts[0]}, which is not node`
  );

  // The image's start command must be the project's own start script,
  // so the two cannot drift apart.
  const expected = start.trim().split(/\s+/);
  assertStrict.deepEqual(
    parts,
    expected,
    `the image's start command (${parts.join(' ')}) differs from the project's start script (${start})`
  );
});

// ---------------------------------------------------------------------------
// The image carries no secret
// ---------------------------------------------------------------------------

test('no environment file is copied into any stage', () => {
  // The check is on the *copy instructions*, not on the whole file: a
  // mention of `.env` in a comment is harmless, a `COPY` of one is
  // not.
  //
  // The pattern matches `.env` anywhere in a path, not only where it
  // is the whole path — `COPY --from=builder /app/.env ./.env` copies
  // the environment file just as surely as `COPY .env ./.env` does,
  // and a check that only matched the second form would miss the
  // first.
  const copyLines = dockerfile
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^(COPY|ADD)\s/i.test(l) && !/^\s*#/.test(l));

  for (const line of copyLines) {
    // Every path-shaped token in the instruction.
    const tokens = line.split(/\s+/).slice(1);
    for (const token of tokens) {
      const name = token.split('/').pop() ?? '';
      assertStrict.ok(
        name !== '.env',
        `the image copies an environment file: ${line}`
      );
      assertStrict.ok(
        !/^\.env\./.test(name),
        `the image copies an environment file by wildcard: ${line}`
      );
    }
  }
});

test('the ignore file excludes the environment file', () => {
  const patterns = dockerignore
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const ignoresEnv = patterns.some((p) => {
    // `.env` exactly, or `.env*` — but not `!.env.example`, which
    // re-includes the example, and the example carries no secret.
    if (p.startsWith('!')) return false;
    if (p === '.env') return true;
    if (p === '.env.*') return true;
    return false;
  });

  assertStrict.ok(
    ignoresEnv,
    `the ignore file does not exclude the environment file; its patterns are ${patterns.join(', ')}`
  );
});

test('the ignore file excludes the local data directory', () => {
  const patterns = dockerignore
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  assertStrict.ok(
    patterns.includes('data'),
    `the ignore file does not exclude the local data directory; its patterns are ${patterns.join(', ')}`
  );
});

test('the ignore file excludes the version-control directory', () => {
  const patterns = dockerignore
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  assertStrict.ok(
    patterns.includes('.git'),
    'the ignore file does not exclude the version-control directory'
  );
});

test('the ignore file excludes the build output', () => {
  const patterns = dockerignore
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  assertStrict.ok(
    patterns.includes('dist'),
    'the ignore file does not exclude the server build output'
  );
  assertStrict.ok(
    patterns.includes('client/dist'),
    'the ignore file does not exclude the client build output'
  );
});

test('the ignore file excludes the installed dependencies', () => {
  const patterns = dockerignore
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  assertStrict.ok(
    patterns.includes('node_modules'),
    'the ignore file does not exclude the installed dependencies; the image would carry the host\'s'
  );
});

// ---------------------------------------------------------------------------
// The process is not root
// ---------------------------------------------------------------------------

test('the image does not run the application as root', () => {
  const finalStage = all[finalStageName()];
  const userMatch = /^\s*USER\s+(\S+)/im.exec(finalStage);
  assertStrict.ok(userMatch, 'the final stage does not set a user');
  const user = userMatch[1];
  assertStrict.notEqual(user, 'root', 'the final stage runs as root');
});

test('the final stage sets the production environment', () => {
  const finalStage = all[finalStageName()];
  assertStrict.ok(
    /NODE_ENV=production/.test(finalStage),
    'the final stage does not set NODE_ENV=production'
  );
});
