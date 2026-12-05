// For each route, find the deepest element whose right edge exceeds the viewport.
// Used to localize horizontal-overflow offenders.

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:5173';
const OUT = path.join(__dirname, 'probe-overflow.json');

const ROUTES = [
  { hash: '#/chat', name: 'chat' },
  { hash: '#/practice', name: 'practice' },
  { hash: '#/settings', name: 'settings' },
];

const MOBILE = { width: 375, height: 800 };

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: MOBILE });
  const page = await ctx.newPage();
  const results = [];

  for (const r of ROUTES) {
    const url = `${BASE}/${r.hash}`;
    await page.goto(url, { waitUntil: 'networkidle', timeout: 15000 });
    await page.waitForTimeout(800);

    const overflowers = await page.evaluate(() => {
      const vw = window.innerWidth;
      const results = [];
      function walk(el, depth) {
        const r = el.getBoundingClientRect();
        if (r.right > vw + 1 && r.width > 0) {
          results.push({
            depth,
            tag: el.tagName,
            cls: el.className?.toString().slice(0, 80) || '',
            id: el.id || '',
            right: Math.round(r.right),
            left: Math.round(r.left),
            width: Math.round(r.width),
          });
        }
        for (const c of el.children) walk(c, depth + 1);
      }
      walk(document.body, 0);
      // Dedupe by (tag, cls) — same class repeated is noise; keep the deepest
      const seen = new Set();
      return results
        .sort((a, b) => b.depth - a.depth)
        .filter((o) => {
          const k = o.tag + '|' + o.cls;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .slice(0, 20);
    });

    results.push({ route: r.name, url, overflowers });
  }
  await browser.close();
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log('wrote', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
