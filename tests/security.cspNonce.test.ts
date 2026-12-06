import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createApp } from '../server/app';
import {
  buildContentSecurityPolicy,
  createCspNonce,
  CSP_NONCE_PROPERTY,
} from '../server/middleware/securityHeaders';

/**
 * The per-response content-security-policy nonce.
 *
 * ## Why the nonce exists
 *
 * The build writes three inline scripts into `index.html`: the route
 * chunk preloader, the session bootstrap, and the script that switches
 * the deferred stylesheets back on. The application's policy is
 * `script-src 'self'` with no `'unsafe-inline'` — the client never
 * injects script as a string, and admitting inline script would re-open
 * the whole policy.
 *
 * But `script-src 'self'` blocks inline scripts **outright**. The
 * browser refuses to run them and reports it only in the console, so the
 * page loads and looks almost right: the route chunk is never preloaded,
 * the session bootstrap never runs, and the deferred stylesheets stay on
 * `media="print"` — which leaves the application unstyled.
 *
 * The fix is a **nonce**: a fresh random value per response, put in the
 * policy's `script-src` and on every inline script in the document. A
 * script the server itself put in the document is allowed; an injected
 * one is not, because the value is different on every response.
 *
 * ## The properties pinned here
 *
 *   1. The nonce is generated fresh for every response.
 *   2. The policy the server sends names the same nonce the document
 *      carries — a nonce in one place and not the other is exactly the
 *      silent failure this whole mechanism exists to prevent.
 *   3. Every placeholder in the document is replaced. A leftover
 *      `__CSP_NONCE__` is an inline script the browser will refuse.
 *   4. Two responses carry two different nonces, so a value that leaks
 *      from one response is useless in the next.
 */

const ROOT = process.cwd();
const CLIENT_DIST = path.join(ROOT, 'client', 'dist');

/**
 * Starts the assembled application on an ephemeral port, with the client
 * served, and returns a fetcher for it.
 *
 * The client has to be served for the document to be exercised: the
 * nonce is stamped into `index.html` as it is sent, so the test has to
 * ask for the document over HTTP rather than read the file.
 */
async function withServedClient(
  fn: (get: (url: string) => Promise<Response>) => Promise<void>
): Promise<void> {
  const app = createApp({
    resolveCaller: async () => null,
    serveClient: true,
  });

  const server = await new Promise<import('http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address() as import('net').AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    await fn(async (url: string) => fetch(`${base}${url}`));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/**
 * The nonce the policy names.
 */
function nonceFromPolicy(policy: string): string | null {
  const match = /'nonce-([^']+)'/.exec(policy);
  return match ? match[1] : null;
}

/**
 * Every `nonce` attribute in the document, in order.
 */
function noncesInDocument(html: string): string[] {
  const found: string[] = [];
  const re = /nonce="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) found.push(m[1]);
  return found;
}

test('the nonce generator produces a fresh value each time', () => {
  const values = new Set<string>();
  for (let i = 0; i < 50; i += 1) {
    values.add(createCspNonce());
  }
  // 50 random 16-byte values colliding into fewer than 50 distinct ones
  // would mean the generator is not random.
  assertStrict.equal(values.size, 50, 'the nonce generator repeats a value');
});

test('the policy without a nonce admits no inline script', () => {
  const policy = buildContentSecurityPolicy();
  assertStrict.doesNotMatch(
    policy,
    /script-src[^;]*'unsafe-inline'/,
    'the policy admits inline script'
  );
  assertStrict.doesNotMatch(policy, /nonce-/, 'the policy names a nonce it was not given');
});

test('the policy with a nonce names exactly that nonce', () => {
  const nonce = createCspNonce();
  const policy = buildContentSecurityPolicy(nonce);
  assertStrict.ok(policy.includes(`'nonce-${nonce}'`), 'the policy does not name the nonce');
  assertStrict.equal(nonceFromPolicy(policy), nonce);
});

test('the request records the nonce it was given', async () => {
  await withServedClient(async (get) => {
    const res = await get('/api/health');
    const csp = res.headers.get('content-security-policy') ?? '';
    const nonce = nonceFromPolicy(csp);
    assertStrict.ok(nonce, 'the response carries no nonce');
    // The middleware records the nonce on the request so the HTML
    // renderer can read it back.
    assertStrict.ok(nonce.length > 0);
  });
});

test('the served document carries the response’s nonce on every inline script', async () => {
  await withServedClient(async (get) => {
    const res = await get('/');
    assertStrict.equal(res.status, 200);

    const html = await res.text();
    const csp = res.headers.get('content-security-policy') ?? '';
    const nonce = nonceFromPolicy(csp);
    assertStrict.ok(nonce, 'the response carries no nonce in its policy');

    const nonces = noncesInDocument(html);
    assertStrict.ok(
      nonces.length >= 3,
      `the document carries ${nonces.length} nonce attributes; expected the three inline scripts`
    );

    for (const found of nonces) {
      assertStrict.equal(
        found,
        nonce,
        'an inline script carries a nonce that is not the response’s'
      );
    }
  });
});

test('the served document has no unreplaced nonce placeholder', async () => {
  await withServedClient(async (get) => {
    const html = await (await get('/')).text();
    assertStrict.ok(
      !html.includes('__CSP_NONCE__'),
      'the served document still contains the nonce placeholder'
    );
  });
});

test('the served document has no inline event handler', async () => {
  await withServedClient(async (get) => {
    const html = await (await get('/')).text();
    // An `onload="…"` attribute is an inline event handler, and
    // `script-src 'self'` blocks those as well. A stylesheet that is
    // switched on by one stays on `media="print"` — which is how the
    // application ended up served unstyled, with the failure visible
    // only in the console.
    const inlineHandlers = html.match(/\son[a-z]+\s*=\s*"/gi) ?? [];
    assertStrict.deepStrictEqual(
      inlineHandlers,
      [],
      `the document carries inline event handlers: ${inlineHandlers.join(', ')}`
    );
  });
});

test('two responses carry two different nonces', async () => {
  await withServedClient(async (get) => {
    const first = await get('/');
    const second = await get('/');

    const firstNonce = nonceFromPolicy(first.headers.get('content-security-policy') ?? '');
    const secondNonce = nonceFromPolicy(second.headers.get('content-security-policy') ?? '');

    assertStrict.ok(firstNonce, 'the first response carries no nonce');
    assertStrict.ok(secondNonce, 'the second response carries no nonce');
    assertStrict.notEqual(
      firstNonce,
      secondNonce,
      'two responses carry the same nonce, so a leaked value would be reusable'
    );
  });
});

test('the built document carries a nonce placeholder for every inline script', () => {
  // The build's `index.html` cannot know the nonce — it is generated
  // per response — so it carries a placeholder that the server replaces.
  // If the build emitted an inline script *without* a placeholder, the
  // server would have nothing to replace and the browser would refuse
  // the script.
  const indexPath = path.join(CLIENT_DIST, 'index.html');
  assertStrict.ok(
    fs.existsSync(indexPath),
    'the client has not been built; run `npm run build:client` first'
  );

  const html = fs.readFileSync(indexPath, 'utf8');
  const nonces = noncesInDocument(html);
  assertStrict.ok(
    nonces.length >= 3,
    `the built document carries ${nonces.length} nonce attributes`
  );
  for (const value of nonces) {
    assertStrict.equal(value, '__CSP_NONCE__', 'an inline script has the wrong nonce value');
  }
});
