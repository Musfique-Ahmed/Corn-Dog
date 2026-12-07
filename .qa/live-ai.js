/**
 * Live AI e2e — the browser layer of the live suite.
 *
 * **What this asserts, and why it is not the same as `.qa/smoke.js`.**
 * The existing smoke harness sends a chat message and screenshots the
 * result. A screenshot proves the page was painted; it does not prove an
 * answer came back. A model runtime that is down, a key that was
 * revoked, an endpoint that answers `401` — every one of those produces
 * a screenshot that looks like a plausible chat screen, with the error
 * rendered inside it. So the smoke harness would pass against a
 * completely broken AI backend.
 *
 * This harness therefore *waits for the answer and checks it*. It sends
 * a message through the real UI, waits for the assistant's reply to
 * render with non-empty text, and fails if it never arrives.
 *
 * **It runs against a live server and a live model.** The server must
 * already be running (the harness does not start one), and the turn
 * costs a real request against the deployment's quota. That is why it
 * is a separate script from `npm run test:live` — the plan keeps the
 * in-process layers (L1 and L2) under one canonical entry point, and
 * runs the browser layer separately against a started server.
 *
 * Usage:
 *   node .qa/live-ai.js                 # against http://127.0.0.1:3060
 *   TRUSTCAL_BASE=http://host:port node .qa/live-ai.js
 *
 * Exits 0 when the answer rendered and the turn was clean; non-zero
 * otherwise. A harness that always exits 0 proves nothing.
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// The convention the other harnesses already use: `.qa/run.js`,
// `.qa/flowtest.js` and `.qa/verify-findings.js` all honour
// `TRUSTCAL_BASE` and default to the port the app actually listens on.
const BASE = (process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060').replace(/\/+$/, '');

const OUT_DIR = path.resolve(__dirname);
const SHOT_DIR = path.join(OUT_DIR, 'live-ai-shots');
const REPORT_PATH = path.join(OUT_DIR, 'live-ai-report.json');
const LOG_PATH = path.join(OUT_DIR, 'live-ai-console.log');

/**
 * How long to wait for the answer.
 *
 * A live turn is slow: retrieval, then a real model completion that
 * can take a minute on a long answer. The default here is generous on
 * purpose — a harness that gives up early reports a timeout and looks
 * like a broken backend.
 */
const ANSWER_TIMEOUT_MS = Number(process.env.TRUSTCAL_LIVE_AI_TIMEOUT_MS || 120000);

/** The prompt the harness sends. It is trivial on purpose. */
const PROMPT =
  'Reply with one short sentence confirming you are operational. Do not use sources.';

const findings = [];
let consoleEntries = [];
let networkFailures = [];

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args
    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ')}`;
  console.log(line);
  fs.appendFileSync(LOG_PATH, line + '\n');
}

function addFinding(severity, area, summary, detail) {
  findings.push({
    severity,
    area,
    summary,
    detail: detail === undefined ? '' : String(detail),
    ts: new Date().toISOString(),
  });
  log(`FINDING ${severity} [${area}] ${summary} :: ${detail === undefined ? '' : String(detail)}`);
}

/**
 * Records the browser's own diagnostics.
 *
 * The notification stream is excluded from the HTTP-error check: it is
 * a long-lived SSE connection that the browser aborts on navigation,
 * and every other harness in this directory excludes it for the same
 * reason.
 */
function attachLoggers(page, label) {
  page.on('console', (msg) => {
    const entry = { label, type: msg.type(), text: msg.text() };
    consoleEntries.push(entry);
    if (msg.type() === 'error') log(`CONSOLE.ERROR [${label}]`, msg.text());
  });
  page.on('pageerror', (err) => {
    consoleEntries.push({ label, type: 'pageerror', text: err.message });
    addFinding('high', `${label}:page`, 'Uncaught page error', err.message);
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (url.includes('/api/notifications/stream')) return;
    const f = {
      label,
      url,
      method: req.method(),
      failure: req.failure() ? req.failure().errorText : '',
    };
    networkFailures.push(f);
    addFinding('medium', `${label}:network`, `Request failed: ${req.method()} ${url}`, f.failure);
  });
  page.on('response', (resp) => {
    const status = resp.status();
    const url = resp.url();
    if (status >= 400 && !url.includes('/api/notifications/stream')) {
      const f = { label, url, status };
      networkFailures.push(f);
      addFinding('medium', `${label}:network`, `HTTP ${status} ${url}`, {
        method: resp.request().method(),
      });
    }
  });
}

async function shot(page, name) {
  const file = path.join(SHOT_DIR, `${name}.png`);
  try {
    await page.screenshot({ path: file, fullPage: true });
    log(`screenshot ${name}.png`);
  } catch (e) {
    log(`screenshot failed ${name}: ${e.message}`);
  }
  return file;
}

/**
 * Hash-routing aware navigation, matching `.qa/run.js`.
 *
 * The app is a hash-router SPA, so the only real network request is
 * the root document fetch; the route change happens in-page.
 */
async function navigateTo(page, route) {
  const isHash = route.startsWith('#');
  const url = isHash ? `${BASE}/` : BASE + route;
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  if (isHash) {
    await page.waitForTimeout(400);
    await page.evaluate((r) => {
      if (window.location.hash !== r) window.location.hash = r;
    }, route);
  }
  return resp;
}

/**
 * The text of the assistant's reply, or `''` when there is none.
 *
 * **Two render paths, one container.** While the answer streams, the
 * live block renders into `.assistant-stream`; once it is persisted, the
 * message list renders it into `.assistant-message__content`. Both sit
 * inside `.message.assistant`, so the container is stable across the
 * whole turn and the content class is not.
 *
 * The text is read from the content element rather than the container,
 * because the container also holds the role label ("TrustCal AI ·
 * Answer"), the action buttons and the confidence card — none of which
 * are the answer. Reading the container's whole text would let the
 * confidence card's own text satisfy the assertion.
 */
async function readAssistantText(page) {
  return page.evaluate(() => {
    const bubbles = document.querySelectorAll('.message.assistant');
    let last = '';
    for (const bubble of bubbles) {
      const content =
        bubble.querySelector('.assistant-stream') || bubble.querySelector('.assistant-message__content');
      if (content) {
        const text = (content.innerText || content.textContent || '').trim();
        if (text) last = text;
      }
    }
    return last;
  });
}

/** Whether the assistant's reply has finished streaming. */
async function isStreamComplete(page) {
  return page.evaluate(() => {
    const bubbles = document.querySelectorAll('.message.assistant');
    if (!bubbles.length) return false;
    const last = bubbles[bubbles.length - 1];
    // The live block carries the `streaming` modifier until it is done.
    return !last.classList.contains('streaming');
  });
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.writeFileSync(LOG_PATH, '');

  let exitCode = 0;

  try {
    // ---- The server must already be running -------------------------------
    log(`live AI e2e against ${BASE}`);
    let serverUp = true;
    try {
      const probe = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(8000) });
      const health = await probe.json();
      log(`health: ${JSON.stringify(health)}`);
      if (health && health.ai_runtime_reachable === false) {
        addFinding(
          'high',
          'server',
          'The AI runtime is reported unreachable by /api/health',
          `ai_backend=${health.ai_backend}`
        );
      }
    } catch (e) {
      serverUp = false;
      addFinding('high', 'server', `No server at ${BASE}`, e.message);
      log(`ERROR: start the server first (npm run start), then re-run this harness.`);
    }

    if (!serverUp) {
      fs.writeFileSync(
        REPORT_PATH,
        JSON.stringify(
          {
            base: BASE,
            ranAt: new Date().toISOString(),
            ok: false,
            findings,
            consoleEntries,
            networkFailures,
          },
          null,
          2
        )
      );
      process.exit(1);
    }

    const browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    attachLoggers(page, 'live-ai');

    // ---- Reach the chat page ----------------------------------------------
    await navigateTo(page, '#/chat');
    await page.waitForSelector('[data-testid="chat-send"]', { timeout: 15000 }).catch(() => {
      addFinding('high', 'chat', 'The chat composer never rendered');
    });
    await shot(page, '01-chat-initial');

    // ---- Send a real message ----------------------------------------------
    //
    // `answer` is declared here rather than inside the block below, so
    // the summary and the report can read it whether or not the
    // composer was found. A variable scoped to the branch would be
    // unreachable from the summary, and the run would crash on the way
    // out — reporting a suite-level error for a turn that actually
    // succeeded.
    let answer = '';
    const composer = page.locator('.composer textarea').first();
    if ((await composer.count()) === 0) {
      addFinding('high', 'chat', 'No composer textarea found');
    } else {
      await composer.fill(PROMPT);
      await shot(page, '02-typed');

      const send = page.locator('[data-testid="chat-send"]').first();
      if ((await send.count()) === 0) {
        addFinding('medium', 'chat', 'No send button — falling back to Enter');
        await composer.press('Enter');
      } else {
        await send.click().catch(async (e) => {
          addFinding('medium', 'chat', 'Send click failed, falling back to Enter', e.message);
          await composer.press('Enter');
        });
      }
      log('message sent; waiting for the answer...');

      // ---- Wait for the answer, and assert it ----------------------------
      //
      // The wait is on the *content*, not on a fixed sleep: a fixed
      // sleep would either be too short for a slow live model or waste
      // time on a fast one, and it would report success for an answer
      // that never arrived.
      const deadline = Date.now() + ANSWER_TIMEOUT_MS;
      let timedOut = false;

      while (Date.now() < deadline) {
        const text = await readAssistantText(page);
        if (text) {
          // The answer has text. Give the stream a moment to finish so
          // the final text is captured rather than a mid-stream prefix.
          const complete = await isStreamComplete(page);
          if (complete) {
            answer = text;
            break;
          }
          // Still streaming — keep the text we have and wait for it to
          // settle.
          answer = answer || text;
        }
        await page.waitForTimeout(1000);
      }

      if (!answer) {
        timedOut = true;
        addFinding(
          'high',
          'chat',
          'No assistant answer rendered within the timeout',
          `waited ${ANSWER_TIMEOUT_MS}ms`
        );
      } else if (timedOut) {
        addFinding(
          'high',
          'chat',
          'The answer was still streaming when the timeout expired',
          answer.slice(0, 200)
        );
      }

      if (answer) {
        log(`assistant answer (${answer.length} chars): ${answer.slice(0, 300)}`);
        if (answer.length < 2) {
          addFinding('high', 'chat', 'The assistant answer is empty', JSON.stringify(answer));
        }
      }

      await shot(page, '03-answer');
    }

    // ---- The turn must be clean -------------------------------------------
    const consoleErrors = consoleEntries.filter(
      (e) => e.type === 'error' || e.type === 'pageerror'
    );
    const httpErrors = networkFailures.filter((n) => typeof n.status === 'number');

    log('\n=== SUMMARY ===');
    log(
      JSON.stringify({
        answerRendered: !!answer,
        answerChars: answer.length,
        consoleErrors: consoleErrors.length,
        httpErrors: httpErrors.length,
        networkFailures: networkFailures.length,
        findings: findings.length,
      })
    );

    // A console error or a 4xx/5xx during the turn is a finding — the
    // plan asks for a clean turn, not merely an answer.
    if (consoleErrors.length > 0) {
      addFinding(
        'high',
        'chat',
        'The turn produced console errors',
        consoleErrors.map((e) => e.text).join(' | ').slice(0, 400)
      );
    }
    if (httpErrors.length > 0) {
      addFinding(
        'high',
        'chat',
        'The turn produced HTTP errors',
        httpErrors.map((n) => `${n.status} ${n.url}`).join(' | ').slice(0, 400)
      );
    }

    const highFindings = findings.filter((f) => f.severity === 'high');
    if (highFindings.length > 0) {
      exitCode = 1;
      log(`FAIL: ${highFindings.length} high-severity finding(s)`);
    } else {
      log('PASS: the answer rendered and the turn was clean');
    }

    fs.writeFileSync(
      REPORT_PATH,
      JSON.stringify(
        {
          base: BASE,
          ranAt: new Date().toISOString(),
          ok: exitCode === 0,
          answerChars: answer.length,
          answerPreview: answer.slice(0, 500),
          findings,
          consoleEntries,
          networkFailures,
        },
        null,
        2
      )
    );
    log(`report: ${REPORT_PATH}`);

    await browser.close();
  } catch (e) {
    log('SUITE-LEVEL ERROR', e.message, e.stack);
    exitCode = 1;
    try {
      fs.writeFileSync(
        REPORT_PATH,
        JSON.stringify(
          {
            base: BASE,
            ranAt: new Date().toISOString(),
            ok: false,
            error: e.message,
            findings,
            consoleEntries,
            networkFailures,
          },
          null,
          2
        )
      );
    } catch (_) {
      // The report is best-effort; the exit code is the real signal.
    }
  }

  process.exit(exitCode);
})();
