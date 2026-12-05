// Verify mobile profile with reduced padding; also confirm bottom-nav doesn't overlap content by scrolling.
const { chromium } = require('playwright');
const path = require('path');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:3060/#/profile', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);

  // Viewport screenshot (NOT full-page) to see what user sees.
  await page.screenshot({ path: 'G:/TrustCal/.qa/screenshots-final/mobile-profile-viewport.png', fullPage: false });

  // Scroll to the bottom and screenshot again.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'G:/TrustCal/.qa/screenshots-final/mobile-profile-bottom.png', fullPage: false });

  // Verify input widths
  const inputs = await page.locator('input').all();
  console.log(`profile inputs: ${inputs.length}`);
  for (let i = 0; i < inputs.length; i++) {
    const box = await inputs[i].boundingBox();
    const ph = await inputs[i].getAttribute('placeholder');
    const val = await inputs[i].inputValue();
    console.log(`  [${i}] w=${Math.round(box?.width || 0)} ph="${ph}" val="${val}"`);
  }

  await browser.close();
})();
