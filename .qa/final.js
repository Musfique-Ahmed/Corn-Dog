// Final regression: hit every route + flow and assert no findings.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060';
const OUT_DIR = path.resolve(__dirname);
const SHOT_DIR = path.join(OUT_DIR, 'screenshots-final');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const findings = [];
function addFinding(severity, area, summary, detail) {
  findings.push({ severity, area, summary, detail });
}

async function shot(page, name) {
  try { await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: true }); } catch (_) {}
}

async function attachLoggers(page, label) {
  page.on('console', (m) => { if (m.type() === 'error') addFinding('low', `${label}:console`, m.text(), ''); });
  page.on('pageerror', (e) => addFinding('high', `${label}:page`, e.message, ''));
  page.on('response', (r) => { if (r.status() >= 500) addFinding('high', `${label}:net`, `HTTP ${r.status()} ${r.url()}`, ''); });
}

async function assertEq(label, actual, expected) {
  if (actual !== expected) addFinding('medium', 'assert', `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`, '');
}

(async () => {
  const browser = await chromium.launch({ headless: true });

  // ---- DESKTOP ----
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const d = await dctx.newPage();
  await attachLoggers(d, 'desktop');
  await d.goto(BASE + '/#/chat', { waitUntil: 'domcontentloaded' });
  await d.waitForTimeout(1500);
  await shot(d, 'desktop-chat');

  // Layout: sidebar visible at 1280
  const dLayout = await d.evaluate(() => {
    const s = document.querySelector('.sidebar');
    const i = document.querySelector('.intelligence-panel');
    const bn = document.querySelector('.bottom-nav');
    return {
      sidebarDisplay: s ? getComputedStyle(s).display : null,
      sidebarWidth: s ? s.getBoundingClientRect().width : null,
      intelDisplay: i ? getComputedStyle(i).display : null,
      intelWidth: i ? i.getBoundingClientRect().width : null,
      bottomNavDisplay: bn ? getComputedStyle(bn).display : null,
    };
  });
  await assertEq('desktop sidebar display', dLayout.sidebarDisplay, 'flex');
  await assertEq('desktop sidebar width > 0', dLayout.sidebarWidth > 0, true);
  await assertEq('desktop intel display', dLayout.intelDisplay, 'flex');
  await assertEq('desktop intel width > 0', dLayout.intelWidth > 0, true);
  await assertEq('desktop bottom nav hidden', dLayout.bottomNavDisplay, 'none');

  // Settings tabs as buttons
  await d.goto(BASE + '/#/settings', { waitUntil: 'domcontentloaded' });
  await d.waitForTimeout(1200);
  await shot(d, 'desktop-settings');
  for (const name of ['Account', 'Appearance', 'Preferences', 'AI Preferences', 'Data & Export']) {
    const btn = d.getByRole('tab', { name, exact: true });
    const cnt = await btn.count();
    await assertEq(`settings tab "${name}" exists as button`, cnt, 1);
    if (cnt === 1) {
      await btn.click();
      await d.waitForTimeout(300);
    }
  }
  await shot(d, 'desktop-settings-after-clicks');

  // Profile streak computed
  await d.goto(BASE + '/#/profile', { waitUntil: 'domcontentloaded' });
  await d.waitForTimeout(1200);
  await shot(d, 'desktop-profile');
  const streak = await d.locator('.stat:has(.label:has-text("Practice streak")) .value').innerText().catch(() => null);
  console.log('streak:', streak);
  // Streak should not be the broken '—' literal — should match a number+day pattern
  if (!streak || !/^\d+ /.test(streak)) {
    addFinding('high', 'profile', `Practice streak not computed: "${streak}"`, '');
  }

  await dctx.close();

  // ---- MOBILE ----
  const mctx = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true });
  const m = await mctx.newPage();
  await attachLoggers(m, 'mobile');
  await m.goto(BASE + '/#/chat', { waitUntil: 'domcontentloaded' });
  await m.waitForTimeout(1500);
  await shot(m, 'mobile-chat');

  const mLayout = await m.evaluate(() => {
    const s = document.querySelector('.sidebar');
    const i = document.querySelector('.intelligence-panel');
    const bn = document.querySelector('.bottom-nav');
    return {
      sidebarDisplay: s ? getComputedStyle(s).display : null,
      intelDisplay: i ? getComputedStyle(i).display : null,
      bottomNavDisplay: bn ? getComputedStyle(bn).display : null,
      bottomNavHeight: bn ? bn.getBoundingClientRect().height : null,
    };
  });
  await assertEq('mobile sidebar display', mLayout.sidebarDisplay, 'none');
  await assertEq('mobile intel display', mLayout.intelDisplay, 'none');
  await assertEq('mobile bottom nav display', mLayout.bottomNavDisplay, 'grid');
  await assertEq('mobile bottom nav height > 0', mLayout.bottomNavHeight > 0, true);

  // Practice on mobile
  await m.evaluate(() => { window.location.hash = '#/practice'; });
  await m.waitForTimeout(1200);
  await shot(m, 'mobile-practice');

  // Resources on mobile
  await m.evaluate(() => { window.location.hash = '#/resources'; });
  await m.waitForTimeout(1200);
  await shot(m, 'mobile-resources');

  // Profile on mobile
  await m.evaluate(() => { window.location.hash = '#/profile'; });
  await m.waitForTimeout(1200);
  await shot(m, 'mobile-profile');

  // Settings on mobile
  await m.evaluate(() => { window.location.hash = '#/settings'; });
  await m.waitForTimeout(1200);
  await shot(m, 'mobile-settings');

  await mctx.close();
  await browser.close();

  fs.writeFileSync(path.join(OUT_DIR, 'findings-final.json'), JSON.stringify({ findings }, null, 2));
  console.log(`\nFinal findings: ${findings.length}`);
  console.log(JSON.stringify(findings, null, 2));
})();
