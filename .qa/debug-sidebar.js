// Debug sidebar visibility on mobile.
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:3060/#/chat', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);

  const sidebarInfo = await page.evaluate(() => {
    const s = document.querySelector('.sidebar');
    if (!s) return { exists: false };
    const r = s.getBoundingClientRect();
    const cs = window.getComputedStyle(s);
    return {
      exists: true,
      className: s.className,
      display: cs.display,
      visibility: cs.visibility,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      hasChildren: s.children.length,
      firstChildText: s.children[0]?.textContent?.slice(0, 60),
    };
  });
  console.log('SIDEBAR:', JSON.stringify(sidebarInfo, null, 2));

  const appShell = await page.evaluate(() => {
    const s = document.querySelector('.app-shell');
    if (!s) return null;
    const cs = window.getComputedStyle(s);
    return { display: cs.display, gridTemplateColumns: cs.gridTemplateColumns };
  });
  console.log('APP-SHELL:', JSON.stringify(appShell, null, 2));

  const bottomNav = await page.evaluate(() => {
    const s = document.querySelector('.bottom-nav');
    if (!s) return null;
    const cs = window.getComputedStyle(s);
    const r = s.getBoundingClientRect();
    return { display: cs.display, rect: { y: r.y, height: r.height, width: r.width }, opacity: cs.opacity };
  });
  console.log('BOTTOM-NAV:', JSON.stringify(bottomNav, null, 2));

  await page.screenshot({ path: 'G:/TrustCal/.qa/screenshots/mobile-debug.png', fullPage: true });

  await browser.close();
})();
