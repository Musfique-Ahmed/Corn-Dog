// Comprehensive audit script — checks DOM/console/network for every page,
// captures all errors, takes screenshots, and dumps a detailed report.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060';
const OUT = path.resolve(__dirname);
const SHOT = path.join(OUT, 'audit-shots');
const REPORT = path.join(OUT, 'audit-report.json');
fs.mkdirSync(SHOT, { recursive: true });

const findings = [];
const consoleErrors = [];
const consoleWarnings = [];
const networkFailures = [];
const httpErrors = [];

function add(severity, area, msg, detail) {
  findings.push({ severity, area, msg, detail });
  console.log(`[${severity}] [${area}] ${msg}`, detail ? JSON.stringify(detail) : '');
}

async function probe(page, label) {
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push({ label, text: m.text() });
    if (m.type() === 'warning') consoleWarnings.push({ label, text: m.text() });
  });
  page.on('pageerror', (e) => {
    add('high', `${label}:page`, 'uncaught error', e.message);
  });
  page.on('requestfailed', (r) => {
    const f = r.failure();
    const txt = f ? f.errorText : 'unknown';
    // SSE is expected to abort on navigation; don't flag
    if (r.url().includes('/api/notifications/stream')) return;
    networkFailures.push({ label, url: r.url(), method: r.method(), error: txt });
  });
  page.on('response', (resp) => {
    if (resp.status() >= 400 && !resp.url().includes('/api/notifications/stream')) {
      httpErrors.push({ label, url: resp.url(), status: resp.status() });
    }
  });
}

async function visit(page, label, route) {
  const url = route.startsWith('#') ? BASE + '/' + route : BASE + route;
  console.log(`\n=== ${label} :: ${url} ===`);
  try {
    if (route.startsWith('#')) {
      await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(500);
      await page.evaluate((r) => { window.location.hash = r; }, route);
    } else {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    }
    await page.waitForTimeout(2000);
  } catch (e) {
    add('high', label, 'navigation failed', e.message);
  }
}

async function inspectDom(page, label) {
  const data = await page.evaluate(() => {
    const out = {};
    out.headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).map(h => ({
      level: h.tagName,
      text: h.textContent.trim().slice(0, 60),
    }));
    out.buttonsNoText = Array.from(document.querySelectorAll('button')).filter(b => {
      const text = b.textContent.trim();
      const aria = b.getAttribute('aria-label');
      const title = b.getAttribute('title');
      return !text && !aria && !title;
    }).map(b => ({ cls: b.className.slice(0, 50) }));
    out.inputsNoLabel = Array.from(document.querySelectorAll('input, textarea, select')).filter(i => {
      if (i.type === 'hidden' || i.type === 'submit') return false;
      const id = i.id;
      const hasLabel = id && document.querySelector(`label[for="${id}"]`);
      const wrapped = i.closest('label');
      const aria = i.getAttribute('aria-label') || i.getAttribute('aria-labelledby');
      return !hasLabel && !wrapped && !aria;
    }).map(i => ({ type: i.type, name: i.name, placeholder: i.placeholder }));
    out.imagesNoAlt = Array.from(document.querySelectorAll('img')).filter(i => !i.alt).map(i => ({ src: i.src.slice(0, 80) }));
    out.linksNoText = Array.from(document.querySelectorAll('a')).filter(a => {
      const text = a.textContent.trim();
      const aria = a.getAttribute('aria-label');
      return !text && !aria;
    }).map(a => ({ href: a.href }));
    out.bodyOverflow = document.body.scrollWidth > document.body.clientWidth + 2;
    out.docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 2;
    out.focusable = Array.from(document.querySelectorAll('button, a, input, [tabindex]')).length;
    return out;
  });
  return data;
}

async function visualChecks(page, label) {
  await page.screenshot({ path: path.join(SHOT, `${label}.png`), fullPage: true });
  const data = await page.evaluate(() => ({
    vw: window.innerWidth,
    vh: window.innerHeight,
    docW: document.documentElement.scrollWidth,
    docH: document.documentElement.scrollHeight,
  }));
  if (data.docW > data.vw + 4) {
    add('medium', label, `horizontal overflow: ${data.docW} > ${data.vw}`, data);
  }
  return data;
}

(async () => {
  const browser = await chromium.launch({ headless: true });

  // ---- DESKTOP ----
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: false });
  const page = await ctx.newPage();
  await probe(page, 'desktop');
  for (const r of ['/', '/#/chat', '/#/practice', '/#/resources', '/#/profile', '/#/settings']) {
    const label = `desktop-${r.replace(/[^\w]/g, '_') || 'root'}`;
    await visit(page, label, r);
    const dom = await inspectDom(page, label);
    if (dom.buttonsNoText.length > 0) add('low', label, `${dom.buttonsNoText.length} buttons without text/aria`, dom.buttonsNoText.slice(0, 5));
    if (dom.inputsNoLabel.length > 0) add('medium', label, `${dom.inputsNoLabel.length} inputs without label`, dom.inputsNoLabel);
    if (dom.imagesNoAlt.length > 0) add('low', label, `${dom.imagesNoAlt.length} images without alt`, dom.imagesNoAlt);
    if (dom.linksNoText.length > 0) add('low', label, `${dom.linksNoText.length} links without text`, dom.linksNoText);
    if (dom.bodyOverflow) add('medium', label, 'body horizontal overflow', null);
    if (dom.docOverflow) add('medium', label, 'document horizontal overflow', null);
    await visualChecks(page, label);
  }
  await ctx.close();

  // ---- MOBILE ----
  const mctx = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
  const mpage = await mctx.newPage();
  await probe(mpage, 'mobile');
  for (const r of ['/', '/#/chat', '/#/practice', '/#/resources', '/#/profile', '/#/settings']) {
    const label = `mobile-${r.replace(/[^\w]/g, '_') || 'root'}`;
    await visit(mpage, label, r);
    const dom = await inspectDom(mpage, label);
    if (dom.buttonsNoText.length > 0) add('low', label, `${dom.buttonsNoText.length} buttons without text/aria`, dom.buttonsNoText.slice(0, 5));
    if (dom.inputsNoLabel.length > 0) add('medium', label, `${dom.inputsNoLabel.length} inputs without label`, dom.inputsNoLabel);
    if (dom.imagesNoAlt.length > 0) add('low', label, `${dom.imagesNoAlt.length} images without alt`, dom.imagesNoAlt);
    if (dom.linksNoText.length > 0) add('low', label, `${dom.linksNoText.length} links without text`, dom.linksNoText);
    if (dom.bodyOverflow) add('medium', label, 'body horizontal overflow', null);
    if (dom.docOverflow) add('medium', label, 'document horizontal overflow', null);
    await visualChecks(mpage, label);
  }
  await mctx.close();

  // ---- DARK MODE DESKTOP ----
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const dpage = await dctx.newPage();
  await probe(dpage, 'dark');
  await dpage.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await dpage.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); });
  await dpage.waitForTimeout(500);
  for (const r of ['/#/chat', '/#/practice', '/#/resources', '/#/profile', '/#/settings']) {
    const label = `dark-${r.replace(/[^\w]/g, '_') || 'root'}`;
    await visit(dpage, label, r);
    const dom = await inspectDom(dpage, label);
    if (dom.inputsNoLabel.length > 0) add('medium', label, `${dom.inputsNoLabel.length} inputs without label`, dom.inputsNoLabel);
    if (dom.bodyOverflow) add('medium', label, 'body horizontal overflow', null);
    if (dom.docOverflow) add('medium', label, 'document horizontal overflow', null);
    await visualChecks(dpage, label);
  }
  await dctx.close();

  await browser.close();

  fs.writeFileSync(REPORT, JSON.stringify({
    base: BASE,
    ranAt: new Date().toISOString(),
    findings,
    consoleErrors,
    consoleWarnings,
    networkFailures,
    httpErrors,
    counts: {
      high: findings.filter(f => f.severity === 'high').length,
      medium: findings.filter(f => f.severity === 'medium').length,
      low: findings.filter(f => f.severity === 'low').length,
      totalConsoleErrors: consoleErrors.length,
      consoleWarnings: consoleWarnings.length,
      networkFailures: networkFailures.length,
      httpErrors: httpErrors.length,
    },
  }, null, 2));

  console.log('\n\n=== AUDIT SUMMARY ===');
  console.log(JSON.stringify({
    high: findings.filter(f => f.severity === 'high').length,
    medium: findings.filter(f => f.severity === 'medium').length,
    low: findings.filter(f => f.severity === 'low').length,
    consoleErrors: consoleErrors.length,
    networkFailures: networkFailures.length,
    httpErrors: httpErrors.length,
  }, null, 2));
  console.log('\n--- Console errors ---');
  consoleErrors.forEach(e => console.log(`[${e.label}] ${e.text}`));
  console.log('\n--- HTTP errors ---');
  httpErrors.forEach(e => console.log(`[${e.label}] ${e.status} ${e.url}`));
  console.log('\n--- Network failures ---');
  networkFailures.forEach(e => console.log(`[${e.label}] ${e.error} ${e.url}`));
  console.log('\n--- Findings ---');
  findings.forEach(f => console.log(`[${f.severity}] [${f.area}] ${f.msg}`));
})();
