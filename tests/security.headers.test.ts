import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * F2-T4 — the protective response headers and the origin allowlist.
 *
 * The tests drive the assembled application over HTTP, so the headers
 * under test are the ones the server actually sends. The policy is
 * asserted against `buildContentSecurityPolicy()` — the function the
 * server builds it from — rather than against a copy, so the test
 * cannot drift from the implementation.
 */

import { startHarness, type Harness } from './helpers/httpHarness';
import {
  buildContentSecurityPolicy,
  FONT_FILE_HOST,
  FONT_STYLE_HOST,
  VIDEO_FRAME_HOST,
} from '../server/middleware/securityHeaders';
import { config } from '../server/config';

/**
 * Sets the permitted origins for the duration of a test.
 */
async function withOrigins(
  origins: string[],
  fn: (h: Harness) => Promise<void>
): Promise<void> {
  const previous = config.allowedOrigins;
  config.allowedOrigins = origins;
  const h = await startHarness({ queries: [] });
  try {
    await fn(h);
  } finally {
    config.allowedOrigins = previous;
    await h.close();
  }
}

// ---------------------------------------------------------------------------
// The protective headers
// ---------------------------------------------------------------------------

test('a response carries a content security policy header', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    const csp = res.headers.get('content-security-policy');
    assertStrict.ok(csp, 'no content-security-policy header');
    assertStrict.ok(csp.length > 0);
  } finally {
    await h.close();
  }
});

test('the policy restricts script sources to the application’s own origin', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    const csp = res.headers.get('content-security-policy') ?? '';
    // The script source must be 'self' and must not admit inline
    // script or eval — the client never injects script as a string.
    assertStrict.match(csp, /script-src 'self'/);
    assertStrict.doesNotMatch(
      csp,
      /script-src[^;]*'unsafe-inline'/,
      'the policy admits inline script'
    );
    assertStrict.doesNotMatch(
      csp,
      /script-src[^;]*'unsafe-eval'/,
      'the policy admits eval'
    );
  } finally {
    await h.close();
  }
});

test('the default source is the application’s own origin', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    const csp = res.headers.get('content-security-policy') ?? '';
    assertStrict.match(csp, /default-src 'self'/);
  } finally {
    await h.close();
  }
});

test('a response carries a no-sniff header', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    assertStrict.equal(res.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await h.close();
  }
});

test('a response carries a framing refusal', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    // Two headers express the refusal: the policy's frame-ancestors
    // and the X-Frame-Options header for browsers that ignore CSP.
    // The policy refuses every ancestor; the header says DENY.
    const csp = res.headers.get('content-security-policy') ?? '';
    assertStrict.match(csp, /frame-ancestors 'none'/);
    assertStrict.equal(res.headers.get('x-frame-options'), 'DENY');
  } finally {
    await h.close();
  }
});

test('a response carries a referrer policy', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    assertStrict.ok(res.headers.get('referrer-policy'));
  } finally {
    await h.close();
  }
});

test('the server does not advertise its stack', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    assertStrict.equal(res.headers.get('x-powered-by'), null);
  } finally {
    await h.close();
  }
});

test('every response carries the protective headers, not only the api ones', async () => {
  const h = await startHarness({ queries: [] });
  try {
    // A path that no router handles — the static client is not served
    // in the test harness, so this falls through to the error handler.
    const res = await h.get('/not-an-api-path');
    assertStrict.notEqual(res.headers.get('content-security-policy'), null);
    assertStrict.equal(res.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The policy names the hosts the application loads from
// ---------------------------------------------------------------------------

test('the policy names the host the application loads its fonts from', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    const csp = res.headers.get('content-security-policy') ?? '';
    // The stylesheet host is in style-src; the font files themselves
    // are in font-src.
    assertStrict.ok(
      csp.includes(FONT_STYLE_HOST),
      `the policy does not name ${FONT_STYLE_HOST}: ${csp}`
    );
    assertStrict.ok(
      csp.includes(FONT_FILE_HOST),
      `the policy does not name ${FONT_FILE_HOST}: ${csp}`
    );
  } finally {
    await h.close();
  }
});

test('the policy names the host the application embeds its video from', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    const csp = res.headers.get('content-security-policy') ?? '';
    assertStrict.ok(
      csp.includes(VIDEO_FRAME_HOST),
      `the policy does not name ${VIDEO_FRAME_HOST}: ${csp}`
    );
    assertStrict.match(csp, /frame-src[^;]*www\.youtube\.com/);
  } finally {
    await h.close();
  }
});

test('the policy admits inline styles, which the client uses', async () => {
  // The client sets 260 inline `style={{...}}` attributes. A policy
  // without 'unsafe-inline' in style-src would strip every one of
  // them.
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    const csp = res.headers.get('content-security-policy') ?? '';
    assertStrict.match(csp, /style-src[^;]*'unsafe-inline'/);
  } finally {
    await h.close();
  }
});

test('the policy the server sends is the policy it builds', async () => {
  const h = await startHarness({ queries: [] });
  try {
    const res = await h.get('/api/health');
    const sent = res.headers.get('content-security-policy') ?? '';
    // helmet renders the directives in its own order and spacing, so
    // compare the directive set rather than the raw string.
    const sentDirectives = new Set(
      sent.split(';').map((d) => d.trim().split(/\s+/)[0])
    );
    const builtDirectives = buildContentSecurityPolicy()
      .split(';')
      .map((d) => d.trim().split(/\s+/)[0]);
    for (const directive of builtDirectives) {
      assertStrict.ok(
        sentDirectives.has(directive),
        `the sent policy is missing the ${directive} directive`
      );
    }
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// The origin allowlist
// ---------------------------------------------------------------------------

test('a request from an origin outside the allowlist receives no credentialed cross-origin grant', async () => {
  await withOrigins(['https://app.example.com'], async (h) => {
    const res = await h.get('/api/health', {
      headers: { Origin: 'https://evil.test' },
    });
    // The `cors` package omits the grant headers when the origin is
    // not approved.
    assertStrict.equal(res.headers.get('access-control-allow-origin'), null);
    assertStrict.equal(res.headers.get('access-control-allow-credentials'), null);
  });
});

test('a request from an origin on the allowlist receives the credentialed grant', async () => {
  await withOrigins(['https://app.example.com'], async (h) => {
    const res = await h.get('/api/health', {
      headers: { Origin: 'https://app.example.com' },
    });
    assertStrict.equal(
      res.headers.get('access-control-allow-origin'),
      'https://app.example.com'
    );
    assertStrict.equal(res.headers.get('access-control-allow-credentials'), 'true');
  });
});

test('a request with no origin receives no cross-origin grant', async () => {
  await withOrigins(['https://app.example.com'], async (h) => {
    const res = await h.get('/api/health');
    // There is no origin to grant to. The request itself still
    // succeeds — a same-origin request and a script both arrive
    // without an origin header.
    assertStrict.equal(res.status, 200);
    assertStrict.equal(res.headers.get('access-control-allow-origin'), null);
  });
});

test('the allowlist matches the origin exactly, not by prefix', async () => {
  await withOrigins(['https://app.example.com'], async (h) => {
    // A host that merely starts with the permitted one must not be
    // granted anything.
    const res = await h.get('/api/health', {
      headers: { Origin: 'https://app.example.com.evil.test' },
    });
    assertStrict.equal(res.headers.get('access-control-allow-origin'), null);
  });
});

test('the allowlist distinguishes the port', async () => {
  await withOrigins(['http://localhost:5173'], async (h) => {
    const wrongPort = await h.get('/api/health', {
      headers: { Origin: 'http://localhost:5174' },
    });
    assertStrict.equal(wrongPort.headers.get('access-control-allow-origin'), null);

    const rightPort = await h.get('/api/health', {
      headers: { Origin: 'http://localhost:5173' },
    });
    assertStrict.equal(
      rightPort.headers.get('access-control-allow-origin'),
      'http://localhost:5173'
    );
  });
});

test('an empty allowlist grants nothing', async () => {
  await withOrigins([], async (h) => {
    const res = await h.get('/api/health', {
      headers: { Origin: 'https://app.example.com' },
    });
    assertStrict.equal(res.headers.get('access-control-allow-origin'), null);
  });
});
