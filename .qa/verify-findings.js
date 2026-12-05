// Verification pass: distinguish real app bugs from harness artifacts.
//
//  1. Hash-route "No response" — page.goto() to a URL differing only by the
//     fragment performs NO navigation, so Playwright returns a null response.
//     The app also drives nav via <button onClick={window.location.hash=...}>,
//     not <a href>, so the harness could never click through. Here we exercise
//     the real router by setting the hash and waiting for the hashchange.
//  2. Practice "No topic input" — harness used input[type="text"], but the topic
//     field is an <input> with no explicit type attribute.
//  3. Insights 500 impact — what the Intelligence panel actually shows.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060';
const OUT = path.resolve(__dirname, 'screenshots-verify');
fs.mkdirSync(OUT, { recursive: true });

const say = (k, v) => console.log(`${k}: ${v}`);

async function gotoHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await page.waitForTimeout(1200);
}

(async () => {
  const browser = await chromium.launch({ headless: true });

  // --- 1. Real in-app navigation, desktop ---
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errs = [];
  const netBad = [];
  page.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 160)));
  page.on('pageerror', (e) => errs.push(`PAGEERROR ${e.message.slice(0, 160)}`));
  page.on('response', (r) => r.status() >= 400 && netBad.push(`${r.status()} ${r.url()}`));

  const root = await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  say('root status', root.status());
  await page.waitForTimeout(2500); // let session + profile resolve

  console.log('\n--- ROUTES ---');
  for (const hash of ['#/chat', '#/practice', '#/resources', '#/profile', '#/settings', '#/inbox', '#/']) {
    await gotoHash(page, hash);
    const heading = await page
      .locator('h1, h2, h3')
      .first()
      .innerText()
      .catch(() => '(none)');
    const bodyLen = (await page.locator('body').innerText()).length;
    console.log(`  ${hash} url=${page.url().replace(BASE, '')} heading="${heading.replace(/\n/g, ' ').slice(0, 40)}" textLen=${bodyLen}`);
  }

  // --- 2. Practice topic input, type-agnostic selector ---
  await gotoHash(page, '#/practice');
  await page.waitForTimeout(1200);
  say('\npractice input[type=text] count', await page.locator('input[type="text"]').count());
  say('practice input:not([type]) count', await page.locator('input:not([type])').count());
  const ph = await page
    .locator('input:not([type])')
    .first()
    .getAttribute('placeholder')
    .catch(() => null);
  say('practice first untyped placeholder', JSON.stringify(ph));
  say(
    'practice start/generate buttons',
    await page.locator('button:has-text("Start"), button:has-text("Generate"), button:has-text("Begin")').count()
  );
  await page.screenshot({ path: path.join(OUT, 'desktop-practice.png'), fullPage: false });

  // --- 3. Intelligence panel: what a 500 on insights looks like to the user ---
  await gotoHash(page, '#/chat');
  await page.waitForTimeout(2500);
  const panel = page.locator('.intelligence-panel').first();
  say('\nintelligence panel visible', await panel.isVisible().catch(() => false));
  const panelText = await panel.innerText().catch(() => '(panel not found)');
  say('intelligence panel text', JSON.stringify(panelText.replace(/\n+/g, ' | ').slice(0, 500)));
  await page.screenshot({ path: path.join(OUT, 'desktop-intelligence-panel.png'), fullPage: false });

  console.log('\n--- DESKTOP CONSOLE ERRORS ---');
  [...new Set(errs)].forEach((e) => console.log('  ' + e));
  console.log('--- DESKTOP HTTP >=400 ---');
  [...new Set(netBad)].forEach((e) => console.log('  ' + e));
  await ctx.close();

  // --- 4. Mobile layout regression check (documented CSS risk in PUKU.md) ---
  const mctx = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true });
  const mpage = await mctx.newPage();
  await mpage.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await mpage.waitForTimeout(2500);
  console.log('\n--- MOBILE 375x800 ---');
  for (const hash of ['#/chat', '#/profile', '#/settings', '#/practice', '#/resources']) {
    await gotoHash(mpage, hash);
    const m = await mpage.evaluate(() => {
      const cs = (sel) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el).display : 'absent';
      };
      return {
        hScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        sidebar: cs('.sidebar'),
        intelligence: cs('.intelligence-panel'),
        bottomNav: cs('.bottom-nav'),
      };
    });
    console.log(`  ${hash} ${JSON.stringify(m)}`);
    await mpage.screenshot({ path: path.join(OUT, `mobile${hash.replace(/[^\w]/g, '_')}.png`), fullPage: false });
  }
  await mctx.close();
  await browser.close();
})();
