import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * F3-T9 — the compose stack.
 *
 * The compose file is the project's deployment. It is the one command
 * that brings up the database, the model runtime, and the application,
 * and it is what a second person follows when they are handed the
 * project.
 *
 * The file is asserted *by reading it*, not by running it. A run
 * needs a container runtime, which the test suite cannot assume
 * exists; a test that requires one fails on a developer's machine for
 * a reason that has nothing to do with the code. So the properties
 * that matter are pinned as statements about the definition.
 *
 *   1. The stack has all three services.
 *   2. The application waits for the database's health.
 *   3. The application does NOT wait for the model runtime's health.
 *   4. The storage root is on a named volume.
 *   5. The documentation names the port the compose file publishes.
 *
 * The reader below is deliberately narrow. It understands the subset
 * of YAML the compose file uses — nested mappings, sequences of
 * scalars, sequences of mappings, and inline flow sequences — because
 * a general YAML parser is a dependency the project does not need for
 * one file, and a hand-rolled parser that pretends to be general is
 * worse than one that is honestly narrow.
 */

/**
 * The project root.
 *
 * Found by walking up until `package.json` appears. The compiled test
 * lives at `dist/server/tests/`, so the root is three levels up — but
 * a fixed number of levels is a guess that breaks the moment the
 * output layout changes.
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

const composeSource = readProjectFile('docker-compose.yml');

// ---------------------------------------------------------------------------
// A narrow YAML reader
// ---------------------------------------------------------------------------

type YamlValue = string | number | boolean | null | YamlValue[] | YamlObject;
interface YamlObject {
  [key: string]: YamlValue;
}

/**
 * Strips a trailing comment from a value.
 *
 * Only a comment preceded by whitespace is stripped, so a URL
 * containing a `#` — a fragment identifier — is not truncated.
 */
function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) {
      // A `#` at the start of the value, or one preceded by a space,
      // begins a comment. `abc#def` is a value.
      if (i === 0 || /\s/.test(line[i - 1])) return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Parses a scalar. Quoted strings keep their contents verbatim;
 * everything else is trimmed, and the usual YAML literals are
 * recognised.
 */
function parseScalar(raw: string): YamlValue {
  const text = raw.trim();
  if (text === '') return null;
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    return text.slice(1, -1);
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  if (/^-?\d+$/.test(text)) return Number(text);
  return text;
}

/**
 * Parses an inline flow sequence — `["a", "b"]` — into an array.
 */
function parseFlowSequence(raw: string): YamlValue[] | null {
  const text = raw.trim();
  if (!text.startsWith('[') || !text.endsWith(']')) return null;
  const inner = text.slice(1, -1).trim();
  if (inner === '') return [];
  const parts: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    if (ch === ',' && !inSingle && !inDouble) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((p) => parseScalar(p));
}

/**
 * A line of the file, with its indentation measured.
 */
interface Line {
  indent: number;
  text: string;
  number: number;
}

function toLines(source: string): Line[] {
  const out: Line[] = [];
  source.split('\n').forEach((raw, index) => {
    const withoutComment = stripComment(raw);
    if (withoutComment.trim() === '') return;
    const indent = withoutComment.length - withoutComment.trimStart().length;
    out.push({ indent, text: withoutComment.trim(), number: index + 1 });
  });
  return out;
}

/**
 * Parses the mapping or sequence that begins at `start`, consuming
 * every following line indented at least as deep as `indent`.
 *
 * Returns the parsed value *and* the index of the first line that was
 * not consumed, so a caller can carry on from there. The two are
 * returned together because the two are not separable: a caller that
 * only got the value would have to re-scan the lines to find where to
 * resume, and a re-scan is how a parser ends up in a loop.
 */
function parseBlock(
  lines: Line[],
  start: number,
  indent: number
): [YamlValue, number] {
  const first = lines[start];
  if (!first) return [null, start];

  // A sequence: every line at this level begins with "- ".
  if (first.text.startsWith('- ') || first.text === '-') {
    const items: YamlValue[] = [];
    let i = start;
    while (i < lines.length && lines[i].indent === indent) {
      const line = lines[i];
      const rest = line.text === '-' ? '' : line.text.slice(2).trim();

      if (rest === '') {
        // The item's content is on the following, deeper lines.
        if (i + 1 < lines.length && lines[i + 1].indent > indent) {
          const [value, next] = parseBlock(lines, i + 1, lines[i + 1].indent);
          items.push(value);
          i = next;
        } else {
          items.push(null);
          i += 1;
        }
        continue;
      }

      if (isMappingStart(rest)) {
        // An inline mapping opening a sequence item: `- key: value`.
        // Its sibling keys are indented to align with `key` — two
        // columns past the dash, because the dash and the space after
        // it both occupy a column.
        const itemIndent = indent + 2;
        const synthetic: Line[] = [
          { indent: itemIndent, text: rest, number: line.number },
          ...lines.slice(i + 1),
        ];
        const [value, consumed] = parseBlock(synthetic, 0, itemIndent);
        items.push(value);
        i = i + consumed - 1;
        continue;
      }

      const flow = parseFlowSequence(rest);
      items.push(flow ?? parseScalar(rest));
      i += 1;
    }
    return [items, i];
  }

  // A mapping.
  const map: YamlObject = {};
  let i = start;
  while (i < lines.length && lines[i].indent === indent) {
    const line = lines[i];
    const colon = line.text.indexOf(':');
    if (colon < 0) {
      i += 1;
      continue;
    }
    const key = parseScalar(line.text.slice(0, colon));
    const rest = line.text.slice(colon + 1).trim();

    if (rest === '') {
      if (i + 1 < lines.length && lines[i + 1].indent > indent) {
        const [value, next] = parseBlock(lines, i + 1, lines[i + 1].indent);
        map[String(key)] = value;
        i = next;
      } else {
        map[String(key)] = null;
        i += 1;
      }
      continue;
    }

    const flow = parseFlowSequence(rest);
    map[String(key)] = flow ?? parseScalar(rest);
    i += 1;
  }
  return [map, i];
}

/**
 * Whether a sequence item's text opens a mapping.
 *
 * A `key: value` pair, not a scalar that merely contains a colon — a
 * URL like `http://ollama:11434` is a scalar, and treating it as a
 * mapping would split it at its colon.
 */
function isMappingStart(text: string): boolean {
  if (text.startsWith('"') || text.startsWith("'")) return false;
  const colon = text.indexOf(':');
  if (colon < 0) return false;
  // A colon that is not followed by a space or the end of the line is
  // part of the value, not a key separator.
  const after = text[colon + 1];
  return after === undefined || after === ' ';
}

/**
 * The compose file, parsed.
 */
function parseCompose(source: string): YamlObject {
  const lines = toLines(source);
  const [value] = parseBlock(lines, 0, lines[0]?.indent ?? 0);
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new Error('the compose file did not parse into a mapping');
  }
  return value;
}

const compose = parseCompose(composeSource);

function services(): YamlObject {
  const s = compose.services;
  if (!s || Array.isArray(s) || typeof s !== 'object') {
    throw new Error('the compose file declares no services');
  }
  return s;
}

function service(name: string): YamlObject {
  const s = services()[name];
  if (!s || Array.isArray(s) || typeof s !== 'object') {
    throw new Error(`the compose file declares no service named "${name}"`);
  }
  return s;
}

function volumes(): YamlObject {
  const v = compose.volumes;
  if (!v || Array.isArray(v) || typeof v !== 'object') return {};
  return v;
}

/**
 * A value as a string, or null when it is not a scalar.
 *
 * The parser can produce any YAML value; the assertions below care
 * about strings. Rather than casting, this narrows honestly: a value
 * that is not a string is simply absent for the assertion's purpose.
 */
function asString(value: YamlValue | undefined): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return null;
}

/**
 * The named volumes a service mounts.
 *
 * A mount is named when its source is a key of the file's top-level
 * `volumes` mapping — a bind mount names a path on the host and is
 * not persisted across a rebuild of the image.
 */
function namedVolumesOf(name: string): string[] {
  const mounts = service(name).volumes;
  if (!Array.isArray(mounts)) return [];
  const out: string[] = [];
  for (const mount of mounts) {
    if (typeof mount !== 'string') continue;
    const source = mount.split(':')[0]?.trim() ?? '';
    if (source && Object.prototype.hasOwnProperty.call(volumes(), source)) {
      out.push(source);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The stack has all three services
// ---------------------------------------------------------------------------

test('the compose file declares the database, the model runtime, and the application', () => {
  const names = Object.keys(services());
  assertStrict.ok(
    names.includes('postgres'),
    `the compose file has no "postgres" service; it has ${names.join(', ')}`
  );
  assertStrict.ok(
    names.includes('ollama'),
    `the compose file has no "ollama" service; it has ${names.join(', ')}`
  );
  assertStrict.ok(
    names.includes('app'),
    `the compose file has no "app" service; it has ${names.join(', ')}`
  );
});

test('the application service is built from the image definition', () => {
  const app = service('app');
  const build = app.build;
  assertStrict.ok(build, 'the application service does not declare a build');
  const context = typeof build === 'string' ? null : (build as YamlObject).context;
  assertStrict.ok(
    context === '.' || context === './',
    `the application is built from ${String(context)}, not the repository root`
  );
  const dockerfile =
    typeof build === 'string' ? null : (build as YamlObject).dockerfile;
  assertStrict.ok(
    dockerfile === 'Dockerfile',
    `the application is built from ${String(dockerfile)}, not the image definition`
  );
});

// ---------------------------------------------------------------------------
// The database is a startup dependency
// ---------------------------------------------------------------------------

test('the database has a health check', () => {
  const health = service('postgres').healthcheck;
  assertStrict.ok(health, 'the database service has no health check');
  const test = (health as YamlObject).test;
  assertStrict.ok(test, 'the database health check has no test');
  const rendered = Array.isArray(test)
    ? test.join(' ')
    : String(test);
  assertStrict.ok(
    /pg_isready/.test(rendered),
    `the database health check does not ask whether the server accepts a connection: ${rendered}`
  );
});

test('the application waits for the database to report healthy', () => {
  const depends = service('app').depends_on;
  assertStrict.ok(depends, 'the application service declares no dependencies');
  const postgres = (depends as YamlObject).postgres;
  assertStrict.ok(
    postgres,
    'the application service does not depend on the database'
  );
  const condition = (postgres as YamlObject).condition;
  assertStrict.equal(
    condition,
    'service_healthy',
    `the application waits for the database's "${String(condition)}", not its health`
  );
});

// ---------------------------------------------------------------------------
// The model runtime is not a startup dependency
// ---------------------------------------------------------------------------

test('the application does not wait for the model runtime to report healthy', () => {
  const depends = service('app').depends_on;
  assertStrict.ok(depends, 'the application service declares no dependencies');
  const ollama = (depends as YamlObject).ollama;

  // The application may name the model runtime at all — it may not
  // wait for it. The rule is about the *condition*, not the presence
  // of the dependency: a `service_healthy` condition on the model
  // runtime would stop the application from starting when the model
  // runtime is down, which is the defect.
  if (ollama) {
    const condition = (ollama as YamlObject).condition;
    assertStrict.notEqual(
      condition,
      'service_healthy',
      'the application waits for the model runtime to report healthy, so a degraded model runtime stops the application'
    );
  }
});

test('the application addresses the model runtime by service name', () => {
  const env = service('app').environment as YamlObject;
  assertStrict.ok(env, 'the application service declares no environment');
  const baseUrl = String(env.OLLAMA_BASE_URL ?? '');
  assertStrict.ok(
    /^https?:\/\/ollama(:\d+)?/.test(baseUrl),
    `the application's model runtime address is ${baseUrl}, not the "ollama" service`
  );
});

// ---------------------------------------------------------------------------
// The storage is persisted
// ---------------------------------------------------------------------------

test('the storage root is mounted on a named volume', () => {
  const named = namedVolumesOf('app');
  assertStrict.ok(
    named.length > 0,
    'the application mounts no named volume, so its uploaded files are lost on a rebuild'
  );

  const mounts = service('app').volumes;
  const mountsList = Array.isArray(mounts) ? mounts : [];
  const storageMount = mountsList
    .map((m) => asString(m))
    .find((m): m is string => m !== null && m.split(':')[1]?.trim() === '/app/data');
  assertStrict.ok(
    storageMount,
    `no volume is mounted at the storage root /app/data; the mounts are ${mountsList.join(', ')}`
  );
  const source = storageMount.split(':')[0]?.trim() ?? '';
  assertStrict.ok(
    Object.prototype.hasOwnProperty.call(volumes(), source),
    `the storage mount's source "${source}" is not a named volume`
  );
});

test('the storage root the application is configured with is the one that is mounted', () => {
  const env = service('app').environment as YamlObject;
  const configured = String(env.STORAGE_PATH ?? '');
  assertStrict.ok(
    configured === '/app/data',
    `the application is configured with the storage root "${configured}", not the mounted one`
  );
});

// ---------------------------------------------------------------------------
// The documentation names the port the compose file publishes
// ---------------------------------------------------------------------------

/**
 * The host port the compose file publishes for a service.
 *
 * A publish is a `"host:container"` pair. The host port is the one a
 * browser on the developer's machine reaches.
 */
function publishedHostPort(name: string): string | null {
  const ports = service(name).ports;
  if (!Array.isArray(ports)) return null;
  for (const entry of ports) {
    if (typeof entry !== 'string') continue;
    const parts = entry.split(':');
    if (parts.length >= 2) return parts[0]?.trim() ?? null;
  }
  return null;
}

test('the application publishes a host port', () => {
  const port = publishedHostPort('app');
  assertStrict.ok(port, 'the application service publishes no host port');
  assertStrict.ok(
    /^\d+$/.test(port),
    `the application's published host port is "${port}", which is not a number`
  );
});

test('the project guidance names the host port the compose file actually maps', () => {
  const port = publishedHostPort('app');
  assertStrict.ok(port, 'the application service publishes no host port');

  const puku = readProjectFile('PUKU.md');
  assertStrict.ok(
    puku.includes(port),
    `the project guidance does not name the host port ${port} that the compose file publishes`
  );
});

test('the application listens on the port it publishes', () => {
  const hostPort = publishedHostPort('app');
  assertStrict.ok(hostPort, 'the application service publishes no host port');

  const env = service('app').environment as YamlObject;
  const containerPort = String(env.SERVER_PORT ?? '');
  assertStrict.ok(
    containerPort === hostPort,
    `the application listens on ${containerPort} but publishes ${hostPort}`
  );
});

test('the application binds every interface, so the published port is reachable', () => {
  const env = service('app').environment as YamlObject;
  assertStrict.equal(
    String(env.SERVER_HOST ?? ''),
    '0.0.0.0',
    'the application binds only the loopback interface, so the published port is unreachable from outside the container'
  );
});
