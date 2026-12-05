// TrustCal end-to-end QA harness (Playwright).
// Runs the frontend at http://127.0.0.1:3060 against a real Chromium.
// Captures console errors, network failures, screenshots, and a structured
// report of bugs found.

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060';
const OUT_DIR = path.resolve(__dirname);
const SHOT_DIR = path.join(OUT_DIR, 'screenshots');
const REPORT_PATH = path.join(OUT_DIR, 'report.json');
const LOG_PATH = path.join(OUT_DIR, 'console.log');

fs.mkdirSync(SHOT_DIR, { recursive: true });

const findings = [];
let consoleEntries = [];
let networkFailures = [];

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`;
  console.log(line);
  fs.appendFileSync(LOG_PATH, line + '\n');
}

function addFinding(severity, area, summary, detail) {
  findings.push({ severity, area, summary, detail, ts: new Date().toISOString() });
  log(`FINDING ${severity} [${area}] ${summary} :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
}

async function attachLoggers(page, label) {
  page.on('console', (msg) => {
    const entry = { label, type: msg.type(), text: msg.text() };
    consoleEntries.push(entry);
    if (msg.type() === 'error') log(`CONSOLE.ERROR [${label}]`, msg.text());
    if (msg.type() === 'warning') log(`CONSOLE.WARN  [${label}]`, msg.text());
  });
  page.on('pageerror', (err) => {
    consoleEntries.push({ label, type: 'pageerror', text: err.message });
    addFinding('high', `${label}:page`, 'Uncaught page error', err.message);
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    // SSE is expected to abort on navigation; don't flag.
    if (url.includes('/api/notifications/stream')) return;
    const f = { label, url, method: req.method(), failure: req.failure()?.errorText };
    networkFailures.push(f);
    addFinding('medium', `${label}:network`, `Request failed: ${req.method()} ${url}`, f.failure);
  });
  page.on('response', async (resp) => {
    const status = resp.status();
    const url = resp.url();
    if (status >= 400 && !url.includes('/api/notifications/stream')) {
      const f = { label, url, status };
      networkFailures.push(f);
      addFinding('medium', `${label}:network`, `HTTP ${status} ${url}`, { method: resp.request().method() });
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
 * Hash-routing aware navigation. Loads the root URL, then mutates
 * `window.location.hash` to the target route. Returns the response of
 * the root document fetch (which is the only real network request —
 * hash navigation is in-page only). Subsequent waits use the page's
 * DOM state to confirm the route has actually rendered.
 */
async function navigateTo(page, route) {
  const isHash = route.startsWith('#');
  const url = isHash ? BASE + '/' : BASE + route;
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
  if (isHash) {
    await page.waitForTimeout(400);
    await page.evaluate((r) => {
      if (window.location.hash !== r) {
        window.location.hash = r;
      }
    }, route);
  }
  return resp;
}

/**
 * Wait until the route's primary content has actually rendered.
 * Uses either a testid (preferred) or a unique selector per route.
 */
async function waitForRoute(page, route) {
  const waiters = {
    '#/chat': '[data-testid="chat-send"]',
    '#/practice': '[data-testid="practice-config-card"]',
    '#/resources': '.resources, [data-testid="resources-list"], input[placeholder*="esource" i]',
    '#/profile': 'input[placeholder="Name"]',
    '#/settings': '.row, [role="tablist"]',
  };
  const w = waiters[route];
  if (w) {
    await page.waitForSelector(w, { timeout: 6000 }).catch(() => {});
  }
  await page.waitForTimeout(400);
}

async function viewportSuite(label, width, height) {
  log(`\n=== SUITE ${label} (${width}x${height}) ===`);
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: width < 600 });
  const page = await ctx.newPage();
  await attachLoggers(page, label);

  // First navigate to root to verify the server is up; then iterate routes.
  const rootResp = await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 15000 });
  if (!rootResp) {
    addFinding('high', `${label}:nav`, `No response for ${BASE}/`);
  } else if (rootResp.status() >= 400) {
    addFinding('high', `${label}:nav`, `Bad status ${rootResp.status()} on ${BASE}/`);
  }
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  await shot(page, `${label}-root`);

  for (const r of ['/#/chat', '/#/practice', '/#/resources', '/#/profile', '/#/settings']) {
    const url = BASE + '/' + r;
    log(`navigate ${url}`);
    try {
      await navigateTo(page, r);
      await waitForRoute(page, r);
      await shot(page, `${label}-${r.replace(/[^\w]/g, '_')}`);
    } catch (e) {
      addFinding('high', `${label}:nav`, `Navigation to ${url} threw`, e.message);
    }
  }

  await browser.close();
}

async function flowChat() {
  log(`\n=== FLOW chat ===`);
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await attachLoggers(page, 'chat-flow');

  await navigateTo(page, '#/chat');
  await page.waitForSelector('[data-testid="chat-send"]', { timeout: 6000 }).catch(() => {});
  await shot(page, 'chat-flow-1-initial');

  // Use the textarea inside .composer (not the sidebar search input)
  const composer = page.locator('.composer textarea').first();
  if (await composer.count() === 0) {
    addFinding('high', 'chat', 'No composer textarea found');
  } else {
    await composer.fill('What are the symptoms of vitamin C deficiency?');
    await shot(page, 'chat-flow-2-typed');
    const send = page.locator('[data-testid="chat-send"]').first();
    const sendCount = await send.count();
    log(`send buttons found: ${sendCount}`);
    if (sendCount === 0) {
      addFinding('medium', 'chat', 'No send button — try Enter key');
      await composer.press('Enter');
    } else {
      await send.click().catch(async () => {
        await composer.press('Enter');
      });
    }
    await page.waitForTimeout(8000);
    await shot(page, 'chat-flow-3-after-send');
  }

  await browser.close();
}

async function flowResources() {
  log(`\n=== FLOW resources ===`);
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await attachLoggers(page, 'resources-flow');

  await navigateTo(page, '#/resources');
  await page.waitForTimeout(1500);
  await shot(page, 'resources-flow-1-list');

  const search = page.locator('input[type="search"], input[placeholder*="esource" i]').first();
  if (await search.count() > 0) {
    await search.fill('vitamin');
    await page.waitForTimeout(700);
    await shot(page, 'resources-flow-2-search');
  }

  await browser.close();
}

async function flowProfile() {
  log(`\n=== FLOW profile ===`);
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await attachLoggers(page, 'profile-flow');

  await navigateTo(page, '#/profile');
  // Wait for the form to render before measuring inputs
  await page.waitForSelector('input[placeholder="Name"]', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(500);
  await shot(page, 'profile-flow-1-initial');

  const inputs = await page.locator('input').all();
  log(`profile inputs: ${inputs.length}`);
  for (let i = 0; i < inputs.length; i++) {
    const ph = await inputs[i].getAttribute('placeholder');
    const value = await inputs[i].inputValue();
    log(`  [${i}] placeholder="${ph}" value="${value}"`);
  }

  // Save button (case-insensitive text match covers "Save profile")
  const saveBtn = page.locator('button:has-text("Save")').first();
  if (await saveBtn.count() > 0) {
    await saveBtn.click().catch((e) => addFinding('medium', 'profile', 'Save click failed', e.message));
    await page.waitForTimeout(800);
    await shot(page, 'profile-flow-2-saved');
  } else {
    addFinding('medium', 'profile', 'No save button on profile');
  }

  await browser.close();
}

async function flowSettings() {
  log(`\n=== FLOW settings ===`);
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await attachLoggers(page, 'settings-flow');

  await navigateTo(page, '#/settings');
  await page.waitForTimeout(1500);
  await shot(page, 'settings-flow-1-initial');

  // Settings has tabs AND accordion rows. Try both. The settings nav uses
  // <button role="tab"> (per Phase QA fix). Account/Privacy/System may be
  // accordion row labels, not tab labels.
  const sections = ['Account', 'Privacy', 'Study', 'Appearance', 'System'];
  for (const s of sections) {
    const btn = page.locator(`button:has-text("${s}"), [role="tab"]:has-text("${s}"), .row:has-text("${s}")`).first();
    if (await btn.count() > 0) {
      await btn.click().catch(() => {});
      await page.waitForTimeout(500);
      await shot(page, `settings-flow-section-${s.toLowerCase()}`);
    } else {
      log(`settings section not found: ${s}`);
    }
  }

  await browser.close();
}

async function flowPractice() {
  log(`\n=== FLOW practice ===`);
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await attachLoggers(page, 'practice-flow');

  await navigateTo(page, '#/practice');
  // Wait for the config card to render before measuring
  await page.waitForSelector('[data-testid="practice-config-card"]', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(800);
  await shot(page, 'practice-flow-1-config');

  // Scope to the practice config card so we don't match the sidebar search
  const topic = page.locator('[data-testid="practice-config-card"] input').first();
  if (await topic.count() > 0) {
    await topic.fill('vitamin C');
    await page.waitForTimeout(300);
    await shot(page, 'practice-flow-2-topic');
    const startBtn = page.locator('button:has-text("Start"), button:has-text("Generate"), button:has-text("Begin")').first();
    if (await startBtn.count() > 0) {
      await startBtn.click().catch((e) => addFinding('medium', 'practice', 'start click failed', e.message));
      await page.waitForTimeout(8000);
      await shot(page, 'practice-flow-3-question');
    } else {
      addFinding('medium', 'practice', 'No start/generate button found');
    }
  } else {
    addFinding('high', 'practice', 'No topic input found on practice page');
  }

  await browser.close();
}

(async () => {
  fs.writeFileSync(LOG_PATH, '');
  try {
    await viewportSuite('desktop', 1280, 800);
    await viewportSuite('mobile', 375, 800);
    await flowChat();
    await flowResources();
    await flowProfile();
    await flowSettings();
    await flowPractice();

    const counts = {
      high: findings.filter((f) => f.severity === 'high').length,
      medium: findings.filter((f) => f.severity === 'medium').length,
      low: findings.filter((f) => f.severity === 'low').length,
      totalConsoleErrors: consoleEntries.filter((e) => e.type === 'error' || e.type === 'pageerror').length,
      networkFailures: networkFailures.length,
    };
    log('\n=== SUMMARY ===');
    log(JSON.stringify(counts));
    log(`report: ${REPORT_PATH}`);
    log(`console log: ${LOG_PATH}`);

    fs.writeFileSync(
      REPORT_PATH,
      JSON.stringify(
        {
          base: BASE,
          ranAt: new Date().toISOString(),
          findings,
          consoleEntries,
          networkFailures,
          counts,
        },
        null,
        2
      )
    );
  } catch (e) {
    log('SUITE-LEVEL ERROR', e.message, e.stack);
    process.exit(1);
  }
})();
