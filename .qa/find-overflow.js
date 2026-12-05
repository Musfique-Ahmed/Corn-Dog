// Pinpoint which elements cause horizontal overflow at 375px.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060';
const OUT = path.resolve(__dirname, 'screenshots-verify');
fs.mkdirSync(OUT, { recursive: true });

async function gotoHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await page.waitForTimeout(1200);
}

// Walk every element and report those whose right edge exceeds the viewport.
const PROBE = () => {
  const vw = document.documentElement.clientWidth;
  const offenders = [];
  const describe = (el) => {
    const cs = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      cls: (typeof el.className === 'string' ? el.className : '').slice(0, 60),
      id: el.id || '',
      right: Math.round(el.getBoundingClientRect().right),
      width: Math.round(el.getBoundingClientRect().width),
      scrollW: el.scrollWidth,
      overflowX: cs.overflowX,
      whiteSpace: cs.whiteSpace,
      text: (el.textContent || '').replace(/\s+/g, ' ').slice(0, 50),
    };
  };
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > vw + 1) offenders.push(describe(el));
  }
  // Keep only the outermost offenders (drop ones fully contained in a parent offender).
  const uniq = [];
  for (const o of offenders) {
    const dup = uniq.some(
      (u) => u.tag === o.tag && u.cls === o.cls && u.id === o.id && Math.abs(u.right - o.right) < 2
    );
    if (!dup) uniq.push(o);
  }
  uniq.sort((a, b) => b.right - a.right);
  return { vw, scrollW: document.documentElement.scrollWidth, offenders: uniq.slice(0, 12) };
};

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);

  for (const hash of ['#/chat', '#/settings', '#/practice', '#/resources']) {
    await gotoHash(page, hash);
    const r = await page.evaluate(PROBE);
    console.log(`\n=== ${hash} vw=${r.vw} scrollW=${r.scrollW} ===`);
    if (r.offenders.length === 0) console.log('  (no overflowing elements)');
    for (const o of r.offenders) {
      console.log(
        `  <${o.tag}${o.id ? '#' + o.id : ''}${o.cls ? '.' + o.cls.split(/\s+/).join('.') : ''}> right=${o.right} w=${o.width} scrollW=${o.scrollW} overflowX=${o.overflowX} ws=${o.whiteSpace} :: ${o.text}`
      );
    }
    await page.screenshot({ path: path.join(OUT, `overflow${hash.replace(/[^\w]/g, '_')}.png`), fullPage: false });
  }
  await ctx.close();
  await browser.close();
})();
