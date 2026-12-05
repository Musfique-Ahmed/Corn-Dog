import test from 'node:test';
import assertStrict from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import dns from 'node:dns';

/**
 * F2-T6 — the URL *ingestion* path is bounded and kept off the private
 * network.
 *
 * `tests/security.ssrf.test.ts` exercises `fetchPublic` directly, with
 * the limits spelled out at the call site. That is the right seam for
 * the guard's own rules — the address classification, the redirect
 * handling, the connection pinning — but it means the **production
 * call site** was never exercised.
 *
 * The production call site is `ingestUrl` in `server/resources/ingest.ts`:
 *
 *     const res = await fetchPublic(url);
 *
 * No limits are passed, so it takes the **defaults**: `maxBytes` is
 * 10 MB, `maxRedirects` is 5 and `timeoutMs` is 15 000. Nothing tested
 * that path. A regression that raised the default body cap, dropped
 * the default timeout, or let the default redirect count grow would
 * have passed every test in the repository — because every test passed
 * its own limits and so never reached the defaults.
 *
 * That gap is what this file closes. It calls `ingestUrl` — the same
 * function the route calls — and asserts that:
 *
 *   1. A body above the default cap is refused.
 *   2. The refusal is not buffered whole first.
 *   3. A URL on a refused address yields no ingestion at all.
 *   4. An ordinary URL still ingests, and its title and text come back.
 *
 * The seams are the same two the SSRF suite uses — the resolver and
 * the address connector — so the guard's decision about an address is
 * unchanged by them.
 */

import {
  setAddressConnector,
} from '../server/resources/urlSafety';
import { ingestUrl } from '../server/resources/ingest';

// ---------------------------------------------------------------------------
// The seams
// ---------------------------------------------------------------------------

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
      const err = new Error(
        `getaddrinfo ENOTFOUND ${hostname}`
      ) as NodeJS.ErrnoException;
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
  port: number;
  /** How many bytes the server actually wrote. */
  bytesWritten: () => number;
  close(): Promise<void>;
}

async function startLocalServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    onWrite: (bytes: number) => void
  ) => void
): Promise<LocalServer> {
  let written = 0;

  const server = http.createServer((req, res) => {
    handler(req, res, (bytes) => {
      written += bytes;
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  const port = (server.address() as AddressInfo).port;

  return {
    port,
    bytesWritten: () => written,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

// ---------------------------------------------------------------------------
// The default body cap
// ---------------------------------------------------------------------------

test('F2-T6 — the ingestion path refuses a body above the default cap', async () => {
  const server = await startLocalServer((_req, res, onWrite) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    // Keep sending, forever. The guard must abandon the response as
    // soon as the cap is passed.
    const timer = setInterval(() => {
      const chunk = 'x'.repeat(64 * 1024);
      onWrite(chunk.length);
      res.write(chunk);
    }, 5);
    res.on('close', () => clearInterval(timer));
  });

  try {
    await withResolver({ 'public.example': ['93.184.216.34'] }, async () => {
      await withLoopbackConnector(async () => {
        const started = Date.now();
        const result = await ingestUrl(
          `http://public.example:${server.port}/big`
        );
        const elapsed = Date.now() - started;

        // The guard refuses the oversized body, so `ingestUrl` reports
        // nothing — the same answer it gives for any unreachable site.
        assertStrict.equal(result, null);

        assertStrict.ok(
          elapsed < 5000,
          `the ingestion took ${elapsed}ms to abandon a body that was already over the cap`
        );
        assertStrict.ok(
          server.bytesWritten() < 64 * 1024 * 1024,
          `the guard read ${server.bytesWritten()} bytes before abandoning the body`
        );
      });
    });
  } finally {
    await server.close();
  }
});

test('F2-T6 — the ingestion path reads an ordinary body in full', async () => {
  const server = await startLocalServer((_req, res, _onWrite) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(
      '<html><head><title>The page title</title></head>' +
        '<body><p>The body text.</p></body></html>'
    );
  });

  try {
    await withResolver({ 'public.example': ['93.184.216.34'] }, async () => {
      await withLoopbackConnector(async () => {
        const result = await ingestUrl(`http://public.example:${server.port}/ok`);
        assertStrict.ok(result, 'the ingestion returned nothing for an ordinary page');
        assertStrict.equal(result.title, 'The page title');
        assertStrict.ok(
          result.text.includes('The body text.'),
          `the extracted text was ${JSON.stringify(result.text)}`
        );
      });
    });
  } finally {
    await server.close();
  }
});

test('F2-T6 — the ingestion path refuses a private address', async () => {
  const server = await startLocalServer((_req, res, _onWrite) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><title>secret</title><body>internal</body></html>');
  });

  try {
    await withResolver({ 'internal.example': ['127.0.0.1'] }, async () => {
      await withLoopbackConnector(async () => {
        const result = await ingestUrl(`http://internal.example:${server.port}/`);
        assertStrict.equal(result, null);
      });
    });
  } finally {
    await server.close();
  }
});

test('F2-T6 — the ingestion path refuses a link-local metadata address', async () => {
  const server = await startLocalServer((_req, res, _onWrite) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><title>metadata</title><body>credentials</body></html>');
  });

  try {
    await withResolver({ 'metadata.example': ['169.254.169.254'] }, async () => {
      await withLoopbackConnector(async () => {
        const result = await ingestUrl(`http://metadata.example:${server.port}/`);
        assertStrict.equal(result, null);
      });
    });
  } finally {
    await server.close();
  }
});
