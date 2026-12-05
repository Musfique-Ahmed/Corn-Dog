// Quick screenshot of /resources to confirm the Back to Dashboard eyebrow is gone.
const { chromium } = require('C:/Users/mushf/AppData/Roaming/npm/node_modules/playwright');
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:5173/#/resources', { waitUntil: 'networkidle', timeout: 15000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: '.qa/probe-output/desktop-resources.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 800 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: '.qa/probe-output/mobile-resources.png', fullPage: true });
  await browser.close();
})();
