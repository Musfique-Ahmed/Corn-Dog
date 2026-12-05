// Walk TrustCal and report what's visually broken.
// Outputs .qa/probe-output/<route>.png + JSON findings.

const { chromium } = require('C:/Users/mushf/AppData/Roaming/npm/node_modules/playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:5173';
const OUT_DIR = path.join(__dirname, 'probe-output');
const REPORT = path.join(__dirname, 'probe-findings.json');

fs.mkdirSync(OUT_DIR, { recursive: true });

const ROUTES = [
  { hash: '#/', name: 'home' },
  { hash: '#/sign-in', name: 'sign-in' },
  { hash: '#/student-home', name: 'student-home' },
  { hash: '#/chat', name: 'chat' },
  { hash: '#/practice', name: 'practice' },
  { hash: '#/resources', name: 'resources' },
  { hash: '#/profile', name: 'profile' },
  { hash: '#/settings', name: 'settings' },
  { hash: '#/inbox', name: 'inbox' },
];

const DESKTOP = { width: 1280, height: 800 };
const MOBILE = { width: 375, height: 800 };

async function main() {
  const browser = await chromium.launch();
  const findings = [];

  for (const vp of [
    { tag: 'desktop', viewport: DESKTOP },
    { tag: 'mobile', viewport: MOBILE },
  ]) {
    const ctx = await browser.newContext({ viewport: vp.viewport });
    const page = await ctx.newPage();

    const consoleErrors = [];
    const networkErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(`PAGE: ${err.message}\n${err.stack || ''}`));
    page.on('response', (resp) => {
      if (resp.status() >= 500) networkErrors.push(`${resp.status()} ${resp.url()}`);
    });

    for (const r of ROUTES) {
      consoleErrors.length = 0;
      networkErrors.length = 0;
      const url = `${BASE}/${r.hash}`;
      try {
        await page.goto(url, { waitUntil: 'networkidle', timeout: 15000 });
      } catch (e) {
        await page.goto(url, { waitUntil: 'load', timeout: 15000 });
      }
      await page.waitForTimeout(800);
      const file = path.join(OUT_DIR, `${vp.tag}-${r.name}.png`);
      await page.screenshot({ path: file, fullPage: true });

      const meta = await page.evaluate(() => {
        const root = document.getElementById('root');
        const main = document.querySelector('main');
        const sidebar = document.querySelector('.sidebar');
        const intel = document.querySelector('.intelligence-panel');
        const nav = document.querySelector('.bottom-nav, nav, [role="navigation"]');
        return {
          rootHasChildren: !!root && root.children.length > 0,
          mainVisible: main ? getComputedStyle(main).display !== 'none' : false,
          sidebarVisible: sidebar ? getComputedStyle(sidebar).display !== 'none' : false,
          intelVisible: intel ? getComputedStyle(intel).display !== 'none' : false,
          navVisible: nav ? getComputedStyle(nav).display !== 'none' : false,
          docHeight: document.documentElement.scrollHeight,
          viewportHeight: window.innerHeight,
          bodyOverflowX: document.body.scrollWidth - window.innerWidth,
        };
      });

      findings.push({
        viewport: vp.tag,
        route: r.name,
        url,
        consoleErrors: [...consoleErrors],
        networkErrors: [...networkErrors],
        ...meta,
        screenshot: file,
      });
    }
    await ctx.close();
  }

  await browser.close();
  fs.writeFileSync(REPORT, JSON.stringify(findings, null, 2));
  console.log(`wrote ${findings.length} route snapshots to ${REPORT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});