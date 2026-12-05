// Re-run after fixes; capture updated mobile + settings + profile + chat screens.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060';
const OUT_DIR = path.resolve(__dirname);
const SHOT_DIR = path.join(OUT_DIR, 'screenshots-after');

fs.mkdirSync(SHOT_DIR, { recursive: true });

const findings = [];
function addFinding(severity, area, summary, detail) {
  findings.push({ severity, area, summary, detail });
  console.log(`FINDING ${severity} [${area}] ${summary} :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
}

async function shot(page, name) {
  try {
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: true });
  } catch (e) {
    console.log(`shot fail ${name}: ${e.message}`);
  }
}

async function attachLoggers(page, label) {
  page.on('console', (m) => { if (m.type() === 'error') console.log(`CONSOLE.ERROR [${label}] ${m.text()}`); });
  page.on('pageerror', (e) => addFinding('high', `${label}:page`, 'page error', e.message));
  page.on('response', (r) => { if (r.status() >= 400) addFinding('medium', `${label}:network`, `HTTP ${r.status()} ${r.url()}`, ''); });
}

(async () => {
  const browser = await chromium.launch({ headless: true });

  // Mobile 375
  const mctx = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true });
  const mpage = await mctx.newPage();
  await attachLoggers(mpage, 'mobile');
  await mpage.goto(BASE + '/#/chat', { waitUntil: 'domcontentloaded' });
  await mpage.waitForTimeout(1500);
  await shot(mpage, 'mobile-chat');

  // Verify sidebar hidden, intelligence hidden, bottom-nav visible.
  const mobileLayout = await mpage.evaluate(() => {
    const s = document.querySelector('.sidebar');
    const intel = document.querySelector('.intelligence-panel');
    const bn = document.querySelector('.bottom-nav');
    const main = document.querySelector('.main');
    const cs = (el) => el ? window.getComputedStyle(el).display : null;
    return {
      sidebar: s ? { display: cs(s), width: s.getBoundingClientRect().width } : null,
      intelligence: intel ? { display: cs(intel), width: intel.getBoundingClientRect().width } : null,
      bottomNav: bn ? { display: cs(bn), height: bn.getBoundingClientRect().height } : null,
      mainWidth: main ? main.getBoundingClientRect().width : null,
    };
  });
  console.log('MOBILE LAYOUT:', JSON.stringify(mobileLayout));

  // Navigate to practice via the suggested flow
  await mpage.evaluate(() => { window.location.hash = '#/practice'; });
  await mpage.waitForTimeout(1200);
  await shot(mpage, 'mobile-practice');

  // Navigate to settings via hash
  await mpage.evaluate(() => { window.location.hash = '#/settings'; });
  await mpage.waitForTimeout(1200);
  await shot(mpage, 'mobile-settings');

  // Click Account tab (now a button)
  const tabs = await mpage.locator('.settings-nav button').all();
  console.log(`settings tabs found: ${tabs.length}`);
  for (let i = 0; i < tabs.length; i++) {
    const txt = await tabs[i].innerText();
    console.log(`  tab[${i}]: "${txt}"`);
  }

  // Default name input check
  const dn = mpage.locator('input[aria-label="Default name"]');
  const dnCount = await dn.count();
  if (dnCount > 0) {
    const v = await dn.inputValue();
    console.log(`Default name input value: "${v}"`);
    // Use a unique name each run so the Save button stays enabled.
    const unique = `QA Tester ${Date.now()}`;
    await dn.fill(unique);
    await mpage.waitForTimeout(150);
    await shot(mpage, 'mobile-settings-name-edited');
    // Click Save
    const save = mpage.getByRole('button', { name: 'Save', exact: true });
    const saveCount = await save.count();
    console.log(`Save buttons (exact): ${saveCount}`);
    if (saveCount > 0) {
      await save.click();
      await mpage.waitForTimeout(1000);
      await shot(mpage, 'mobile-settings-name-saved');
    }
  }

  // Profile page on mobile
  await mpage.evaluate(() => { window.location.hash = '#/profile'; });
  await mpage.waitForTimeout(1200);
  await shot(mpage, 'mobile-profile');

  await mctx.close();

  // Desktop 1280
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const dpage = await dctx.newPage();
  await attachLoggers(dpage, 'desktop');
  await dpage.goto(BASE + '/#/chat', { waitUntil: 'domcontentloaded' });
  await dpage.waitForTimeout(1500);
  await shot(dpage, 'desktop-chat');

  await dpage.goto(BASE + '/#/practice', { waitUntil: 'domcontentloaded' });
  await dpage.waitForTimeout(1200);
  await shot(dpage, 'desktop-practice');

  await dpage.goto(BASE + '/#/settings', { waitUntil: 'domcontentloaded' });
  await dpage.waitForTimeout(1200);
  await shot(dpage, 'desktop-settings');

  // Click through settings tabs
  for (const name of ['Appearance', 'Preferences', 'AI Preferences', 'Data & Export', 'Account']) {
    const btn = dpage.getByRole('tab', { name, exact: true });
    if (await btn.count() > 0) {
      await btn.click();
      await dpage.waitForTimeout(500);
      await shot(dpage, `desktop-settings-${name.replace(/[^a-z]/gi, '_').toLowerCase()}`);
    } else {
      addFinding('medium', 'settings', `Tab "${name}" not clickable as button`);
    }
  }

  // Profile on desktop
  await dpage.goto(BASE + '/#/profile', { waitUntil: 'domcontentloaded' });
  await dpage.waitForTimeout(1200);
  await shot(dpage, 'desktop-profile');

  // Verify practice streak now shows real data
  const streak = await dpage.locator('.stat:has(.label:has-text("Practice streak")) .value').innerText().catch(() => null);
  console.log(`Practice streak value: "${streak}"`);

  await dctx.close();
  await browser.close();

  fs.writeFileSync(path.join(OUT_DIR, 'findings-after.json'), JSON.stringify({ findings }, null, 2));
  console.log(`\nTotal findings after fixes: ${findings.length}`);
  console.log(JSON.stringify(findings, null, 2));
})();
