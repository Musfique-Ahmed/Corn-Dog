import test from 'node:test';
import assertStrict from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import dns from 'node:dns';

/**
 * F2-T6 — the URL ingestion is kept off the private network.
 *
 * The server fetches whatever URL a user hands it. Without a check, a
 * user can name `http://127.0.0.1:5432/` and the server makes the
 * request from inside the network — reaching the database, a metadata
 * service, or an internal admin page that trusts the request because it
 * came from inside.
 *
 * The guard works on the **resolved address**, not on the hostname, and
 * it checks **every redirect hop**, because a permitted first hop can
 * redirect to a refused one.
 *
 * The tests here cover three layers:
 *
 *   1. The address classification itself, as a unit. This is where the
 *      range table lives, so it is exercised directly.
 *   2. The fetch, against a real local HTTP server. The server records
 *      every request it receives, so "nothing was fetched" is asserted
 *      against the server rather than against a stub.
 *   3. The route, over HTTP. A refused URL must leave no row in the
 *      database — the assertions are on the queries that reached the
 *      database, not on the status code alone.
 *
 * Two seams are stubbed, and neither can make a refused address
 * acceptable:
 *
 *   - **The resolver.** `dns.promises.lookup` is replaced so a name
 *     can be given a chosen address without touching the network. The
 *     guard's decision about that address is unchanged.
 *   - **The address connector.** The socket destination is remapped so
 *     a public address can reach a local server. A public address that
 *     is genuinely reachable cannot be arranged portably, and the suite
 *     must not depend on the network. The refusal happens before the
 *     address reaches this seam, so a refused address never arrives
 *     here at all.
 */

import {
  startHarness,
  harnessUser,
  type Harness,
  type QueryAnswer,
} from './helpers/httpHarness';
import {
  isRefusedAddress,
  isRefusedIPv4,
  isRefusedIPv6,
  resolveAndAssertPublic,
  fetchPublic,
  setAddressConnector,
  UnsafeUrlError,
  BodyTooLargeError,
} from '../server/resources/urlSafety';

/**
 * Replaces `dns.promises.lookup` for the duration of `fn`.
 *
 * The guard asks for every address at once, so the stub answers with
 * the whole list.
 */
function withResolver(
  table: Record<string, string[]>,
  fn: () => Promise<void>
): Promise<void> {
  const original = dns.promises.lookup;
  const stub = async (hostname: string, options?: unknown): Promise<unknown> => {
    const addresses = table[hostname];
    if (!addresses) {
      const err = new Error(`getaddrinfo ENOTFOUND ${hostname}`) as NodeJS.ErrnoException;
      err.code = 'ENOTFOUND';
      throw err;
    }
    const rows = addresses.map((address) => ({ address, family: 4 }));
    if (options && typeof options === 'object' && (options as { all?: boolean }).all) {
      return rows;
    }
    return rows[0];
  };
  dns.promises.lookup = stub as unknown as typeof dns.promises.lookup;
  return fn().finally(() => {
    dns.promises.lookup = original;
  });
}

/**
 * Points every pinned address at the loopback, so a public address can
 * reach a local test server.
 */
function withLoopbackConnector(fn: () => Promise<void>): Promise<void> {
  const restore = setAddressConnector(() => '127.0.0.1');
  return fn().finally(restore);
}

// ---------------------------------------------------------------------------
// A local server the tests can point the guard at
// ---------------------------------------------------------------------------

interface LocalServer {
  url: string;
  /** The port the server listens on. */
  port: number;
  /** How many requests the server actually received. */
  hits: number;
  close(): Promise<void>;
}

/**
 * Starts a local HTTP server that records every request it receives.
 */
async function startLocalServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<LocalServer> {
  const state = { hits: 0 };
  const server = http.createServer((req, res) => {
    state.hits += 1;
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    get hits() {
      return state.hits;
    },
    close: () =>
      new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * Builds a URL on a test host that resolves publicly, carrying the
 * port of the local server that will answer it.
 *
 * The port matters: the guard connects to the port in the URL, and the
 * local server listens on an ephemeral one.
 */
function publicUrl(host: string, port: number, path = '/'): string {
  return `http://${host}:${port}${path}`;
}

/**
 * Waits for a condition to hold, polling briefly.
 *
 * The ingestion route creates the resource row and *then* fetches, in
 * the background. A test that asserts the fetch happened has to wait
 * for it rather than assume it has already landed.
 */
async function waitFor(
  condition: () => boolean,
  timeoutMs: number,
  label = 'condition'
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// ---------------------------------------------------------------------------
// The address classification
// ---------------------------------------------------------------------------

test('loopback addresses are refused', () => {
  for (const address of ['127.0.0.1', '127.1.2.3', '127.255.255.255']) {
    assertStrict.equal(isRefusedIPv4(address), true, `${address} was not refused`);
  }
});

test('the private IPv4 ranges are refused', () => {
  for (const address of [
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.0.1',
    '192.168.255.255',
  ]) {
    assertStrict.equal(isRefusedIPv4(address), true, `${address} was not refused`);
  }
});

test('the link-local range is refused, including the metadata address', () => {
  assertStrict.equal(isRefusedIPv4('169.254.0.1'), true);
  assertStrict.equal(isRefusedIPv4('169.254.169.254'), true);
});

test('the IPv6 private ranges are refused', () => {
  assertStrict.equal(isRefusedIPv6('::1'), true);
  assertStrict.equal(isRefusedIPv6('::'), true);
  assertStrict.equal(isRefusedIPv6('fe80::1'), true);
  assertStrict.equal(isRefusedIPv6('febf::1'), true);
  assertStrict.equal(isRefusedIPv6('fc00::1'), true);
  assertStrict.equal(isRefusedIPv6('fd00::1'), true);
  assertStrict.equal(isRefusedIPv6('ff02::1'), true);
});

test('an IPv4-mapped IPv6 address is judged by the address it carries', () => {
  assertStrict.equal(isRefusedIPv6('::ffff:127.0.0.1'), true);
  assertStrict.equal(isRefusedIPv6('::ffff:10.0.0.1'), true);
  assertStrict.equal(isRefusedIPv6('::ffff:8.8.8.8'), false);
});

test('a public address is not refused', () => {
  for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '11.0.0.1']) {
    assertStrict.equal(isRefusedIPv4(address), false, `${address} was refused`);
  }
});

test('an address the guard cannot classify is refused', () => {
  // An address it cannot vouch for is an address it cannot allow.
  assertStrict.equal(isRefusedAddress(''), true);
  assertStrict.equal(isRefusedAddress('not-an-address'), true);
  assertStrict.equal(isRefusedAddress('999.1.1.1'), true);
});

test('a URL naming a refused address is refused', async () => {
  await assertStrict.rejects(
    () => resolveAndAssertPublic('http://127.0.0.1:5432/'),
    (err: unknown) => {
      assertStrict.ok(err instanceof UnsafeUrlError);
      assertStrict.equal(err.address, '127.0.0.1');
      assertStrict.match(err.reason, /loopback/);
      return true;
    }
  );
});

test('a URL naming a private range is refused', async () => {
  await assertStrict.rejects(
    () => resolveAndAssertPublic('http://10.0.0.5/admin'),
    (err: unknown) => {
      assertStrict.ok(err instanceof UnsafeUrlError);
      assertStrict.equal(err.address, '10.0.0.5');
      return true;
    }
  );
});

test('a URL naming the metadata address is refused', async () => {
  await assertStrict.rejects(
    () => resolveAndAssertPublic('http://169.254.169.254/latest/meta-data/'),
    (err: unknown) => {
      assertStrict.ok(err instanceof UnsafeUrlError);
      assertStrict.equal(err.reason, 'cloud metadata address');
      return true;
    }
  );
});

test('a non-http protocol is refused', async () => {
  await assertStrict.rejects(
    () => resolveAndAssertPublic('file:///etc/passwd'),
    (err: unknown) => {
      assertStrict.ok(err instanceof UnsafeUrlError);
      assertStrict.match(err.reason, /protocol/);
      return true;
    }
  );
});

test('a host that resolves to both a public and a private address is refused', async () => {
  // The resolver may pick either address, so a host with one of each
  // cannot be vouched for.
  await withResolver({ 'mixed.example': ['93.184.216.34', '10.0.0.5'] }, async () => {
    await assertStrict.rejects(
      () => resolveAndAssertPublic('https://mixed.example/'),
      (err: unknown) => {
        assertStrict.ok(err instanceof UnsafeUrlError);
        assertStrict.equal(err.address, '10.0.0.5');
        return true;
      }
    );
  });
});

// ---------------------------------------------------------------------------
// The connection is pinned to the address that was checked
// ---------------------------------------------------------------------------

test('the connection goes to the address that was checked', async () => {
  // The name resolves to a public address. The socket must open to that
  // address, not to whatever the name would resolve to a second time.
  const server = await startLocalServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body><title>Pinned</title>ok</body></html>');
  });

  try {
    await withResolver({ 'public.example': ['93.184.216.34'] }, async () => {
      // The connector records the address it was asked to open to.
      const opened: string[] = [];
      const restore = setAddressConnector((address) => {
        opened.push(address);
        return '127.0.0.1';
      });
      try {
        await fetchPublic(publicUrl('public.example', server.port, '/page'), {
          maxRedirects: 5,
          maxBytes: 1024 * 1024,
          timeoutMs: 5000,
        });
      } finally {
        restore();
      }
      assertStrict.deepEqual(
        opened,
        ['93.184.216.34'],
        'the socket was not opened to the checked address'
      );
    });
    assertStrict.equal(server.hits, 1, 'the server did not receive the request');
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------------------
// Redirects
// ---------------------------------------------------------------------------

test('a redirect to a private address is refused and the target is not fetched', async () => {
  // The first hop is a host that resolves to a public address; it
  // redirects to the loopback. The guard must refuse the second hop
  // *before* the request to the loopback is made.
  const target = await startLocalServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body><title>secret</title>internal</body></html>');
  });

  const redirector = await startLocalServer((_req, res) => {
    res.writeHead(302, { Location: `${target.url}/admin` });
    res.end();
  });

  try {
    // The redirector is reached under a name that resolves to a public
    // address; the connector points the socket at the local server.
    await withResolver({ 'public.example': ['93.184.216.34'] }, async () => {
      await withLoopbackConnector(async () => {
        await assertStrict.rejects(
          () => fetchPublic(publicUrl('public.example', redirector.port, '/start')),
          (err: unknown) => {
            assertStrict.ok(err instanceof UnsafeUrlError);
            assertStrict.equal(err.address, '127.0.0.1');
            return true;
          }
        );
      });
    });
    assertStrict.equal(target.hits, 0, 'the private target was fetched');
    assertStrict.equal(redirector.hits, 1, 'the first hop was not made');
  } finally {
    await redirector.close();
    await target.close();
  }
});

test('a redirect to a name that resolves publicly is followed', async () => {
  const target = await startLocalServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body><title>Final</title>arrived</body></html>');
  });
  const redirector = await startLocalServer((_req, res) => {
    // The location is a *name*, not an address, so the guard resolves
    // it and finds a public address.
    res.writeHead(302, { Location: publicUrl('other.example', target.port, '/final') });
    res.end();
  });

  try {
    await withResolver(
      { 'public.example': ['93.184.216.34'], 'other.example': ['93.184.216.35'] },
      async () => {
        await withLoopbackConnector(async () => {
          const res = await fetchPublic(publicUrl('public.example', redirector.port, '/start'), {
            maxRedirects: 5,
            maxBytes: 1024 * 1024,
            timeoutMs: 5000,
          });
          assertStrict.equal(res.status, 200);
          assertStrict.match(res.url, /^http:\/\/other\.example:/);
          assertStrict.match(res.body, /arrived/);
        });
      }
    );
    assertStrict.equal(redirector.hits, 1);
    assertStrict.equal(target.hits, 1, 'the redirect target was not fetched');
  } finally {
    await redirector.close();
    await target.close();
  }
});

test('too many redirects are refused', async () => {
  let redirector: LocalServer;
  const server = http.createServer((_req, res) => {
    res.writeHead(302, { Location: publicUrl('public.example', redirector.port, '/again') });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  redirector = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    port: (server.address() as AddressInfo).port,
    hits: 0,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };

  try {
    await withResolver({ 'public.example': ['93.184.216.34'] }, async () => {
      await withLoopbackConnector(async () => {
        await assertStrict.rejects(
          () =>
            fetchPublic(publicUrl('public.example', redirector.port, '/start'), {
              maxRedirects: 2,
              maxBytes: 1024 * 1024,
              timeoutMs: 5000,
            }),
          (err: unknown) => {
            assertStrict.ok(err instanceof UnsafeUrlError);
            assertStrict.match(err.reason, /too many redirects/);
            return true;
          }
        );
      });
    });
  } finally {
    await redirector.close();
  }
});

// ---------------------------------------------------------------------------
// The body cap
// ---------------------------------------------------------------------------

test('a response body above the cap is refused without being fully buffered', async () => {
  // A server that keeps sending, forever. The reader must abandon the
  // response as soon as the cap is passed — not read the whole thing
  // and then complain.
  //
  // The server counts the bytes it wrote. The assertion is on that
  // count: if the guard read the whole stream, the count would be
  // enormous. Asserting only that *an* error came back would not
  // distinguish "the cap fired" from "the cap fired a hundred
  // thousand times too late" — which is still a guard that let the
  // process fill its memory.
  let bytesWritten = 0;
  const server = await startLocalServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    const timer = setInterval(() => {
      bytesWritten += 64 * 1024;
      res.write('x'.repeat(64 * 1024));
    }, 5);
    res.on('close', () => clearInterval(timer));
  });

  try {
    await withResolver({ 'public.example': ['93.184.216.34'] }, async () => {
      await withLoopbackConnector(async () => {
        const started = Date.now();
        await assertStrict.rejects(
          () =>
            fetchPublic(publicUrl('public.example', server.port, '/big'), {
              maxRedirects: 5,
              maxBytes: 4096,
              timeoutMs: 5000,
            }),
          (err: unknown) => {
            assertStrict.ok(err instanceof BodyTooLargeError);
            return true;
          }
        );
        const elapsed = Date.now() - started;
        assertStrict.ok(
          elapsed < 2000,
          `the guard took ${elapsed}ms to abandon a body that was already over the cap`
        );
        assertStrict.ok(
          bytesWritten < 4 * 1024 * 1024,
          `the guard read ${bytesWritten} bytes before abandoning the body`
        );
      });
    });
  } finally {
    await server.close();
  }
});

test('a response body within the cap is read in full', async () => {
  const body = 'y'.repeat(4096);
  const server = await startLocalServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(body);
  });

  try {
    await withResolver({ 'public.example': ['93.184.216.34'] }, async () => {
      await withLoopbackConnector(async () => {
        const res = await fetchPublic(publicUrl('public.example', server.port, '/small'), {
          maxRedirects: 5,
          maxBytes: 1024 * 1024,
          timeoutMs: 5000,
        });
        assertStrict.equal(res.body.length, body.length);
      });
    });
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

/**
 * The queries the route issues.
 *
 * `INSERT INTO resources` is the one that matters: a refused URL must
 * not create a row.
 */
const QUERIES: QueryAnswer[] = [
  {
    match: /INSERT INTO resources/i,
    rows: [
      {
        id: '00000000-0000-4000-b000-000000000001',
        user_id: '00000000-0000-4000-c000-000000000001',
        name: 'example.com',
        type: 'url',
        subject: null,
        file_path: null,
        source_url: 'https://example.com/',
        mime_type: null,
        size: null,
        status: 'processing',
        guideline_region: null,
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    // The background ingestion reads the resource back, updates it, and
    // then processes it. Those queries are answered here so the
    // background chain settles inside the harness's lifetime instead of
    // reaching the real pool.
    match: /FROM resources WHERE id = \$1 AND user_id = \$2/i,
    rows: [
      {
        id: '00000000-0000-4000-b000-000000000001',
        user_id: '00000000-0000-4000-c000-000000000001',
        name: 'Public Page',
        type: 'url',
        subject: null,
        file_path: null,
        source_url: 'https://public.example/',
        mime_type: null,
        size: null,
        status: 'processing',
        metadata: {},
        guideline_region: null,
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    match: /UPDATE resources/i,
    rows: [],
  },
  {
    match: /INSERT INTO resource_chunks/i,
    rows: [],
  },
  {
    match: /INSERT INTO embeddings/i,
    rows: [],
  },
  {
    match: /FROM users WHERE id = \$1/i,
    rows: [
      {
        id: '00000000-0000-4000-c000-000000000001',
        email: 'user-1@trustcal.local',
        name: 'User One',
        role: 'student',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    // F4-T11 — the session route's cohort lookup *joins* cohort_members;
    // a rule matching "FROM cohort_members" never caught it.
    match: /FROM\s+cohorts\s+c\s+JOIN\s+cohort_members\s+m\s+ON\s+m\.cohort_id\s*=\s*c\.id/i,
    rows: [],
  },
  {
    match: /FROM cohort_members/i,
    rows: [],
  },
];

/** The queries that inserted something. */
function inserts(h: Harness): string[] {
  return h.queries
    .filter((q) => /^INSERT/i.test(q.text.trim()))
    .map((q) => q.text);
}

async function withHarness(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startHarness({ queries: QUERIES });
  h.setCaller(harnessUser('00000000-0000-4000-c000-000000000001', 'student'));
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

test('a loopback URL is refused and nothing is fetched', async () => {
  const target = await startLocalServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>internal</body></html>');
  });
  try {
    await withHarness(async (h) => {
      const res = await h.post('/api/resources/url', { url: `${target.url}/secret` });
      assertStrict.equal(res.status, 400);
      assertStrict.deepEqual(inserts(h), [], 'a refused URL still created a resource');
    });
    assertStrict.equal(target.hits, 0, 'the loopback target was fetched');
  } finally {
    await target.close();
  }
});

test('a URL in a private network range is refused and nothing is fetched', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/url', { url: 'http://10.0.0.5/admin' });
    assertStrict.equal(res.status, 400);
    assertStrict.deepEqual(inserts(h), []);
  });
});

test('the cloud metadata address is refused and nothing is fetched', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/url', {
      url: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
    });
    assertStrict.equal(res.status, 400);
    assertStrict.deepEqual(inserts(h), []);
  });
});

test('a refused URL does not disclose whether the host resolved', async () => {
  await withHarness(async (h) => {
    const res = await h.post('/api/resources/url', { url: 'http://127.0.0.1:5432/' });
    const body = res.body as { ok?: boolean; error?: string };
    assertStrict.equal(body.ok, false);
    assertStrict.equal(
      body.error,
      'That URL is not allowed',
      'the refusal disclosed something about the host'
    );
  });
});

test('a public URL is fetched, stored, and made available', async () => {
  const target = await startLocalServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head><title>Public Page</title></head><body>public text</body></html>');
  });
  try {
    await withResolver({ 'public.example': ['93.184.216.34'] }, async () => {
      await withLoopbackConnector(async () => {
        await withHarness(async (h) => {
          const res = await h.post('/api/resources/url', {
            url: publicUrl('public.example', target.port, '/page'),
          });
          assertStrict.equal(res.status, 200);
          assertStrict.ok(inserts(h).length > 0, 'the public URL created no resource');

          // The route creates the row and then fetches in the
          // background. The fetch and the write that follows it must
          // both land before the harness closes, or the background
          // task reaches the real pool.
          await waitFor(
            () =>
              target.hits > 0 &&
              h.queries.some((q) => /UPDATE resources SET file_path/i.test(q.text)),
            10000,
            'the public URL to be fetched and stored'
          );
          assertStrict.equal(target.hits, 1, 'the public URL was not fetched');
        });
      });
    });
  } finally {
    await target.close();
  }
});
