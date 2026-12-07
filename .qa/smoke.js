// Smoke test: hit every route and confirm no console errors, no 4xx/5xx
// (excluding the SSE stream). Also exercise the chat send flow.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060';
const SHOT = path.join(__dirname, 'smoke-shots');
fs.mkdirSync(SHOT, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();

  const errors = [];
  const httpErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('response', (r) => {
    const u = r.url();
    if (r.status() >= 400 && !u.includes('/api/notifications/stream')) {
      httpErrors.push({ url: u, status: r.status() });
    }
  });

  console.log('1. Loading root...');
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(SHOT, '01-root.png'), fullPage: true });

  console.log('2. Navigating to /#/chat...');
  await page.evaluate(() => { window.location.hash = '#/chat'; });
  await page.waitForSelector('[data-testid="chat-send"]', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOT, '02-chat.png'), fullPage: true });

  console.log('3. Sending a test message...');
  const composer = page.locator('.composer textarea').first();
  await composer.fill('Hello TrustCal — please confirm you are operational.');
  const send = page.locator('[data-testid="chat-send"]').first();
  await send.click();
  // Wait for the response to start streaming
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(SHOT, '03-chat-streaming.png'), fullPage: true });
  // Wait for completion
  await page.waitForTimeout(15000);
  await page.screenshot({ path: path.join(SHOT, '04-chat-response.png'), fullPage: true });

  console.log('4. Navigating to /#/practice...');
  await page.evaluate(() => { window.location.hash = '#/practice'; });
  await page.waitForSelector('[data-testid="practice-config-card"]', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOT, '05-practice.png'), fullPage: true });

  console.log('5. Navigating to /#/resources...');
  await page.evaluate(() => { window.location.hash = '#/resources'; });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(SHOT, '06-resources.png'), fullPage: true });

  console.log('6. Navigating to /#/profile...');
  await page.evaluate(() => { window.location.hash = '#/profile'; });
  await page.waitForSelector('input[placeholder="Name"]', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOT, '07-profile.png'), fullPage: true });

  console.log('7. Navigating to /#/settings...');
  await page.evaluate(() => { window.location.hash = '#/settings'; });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOT, '08-settings.png'), fullPage: true });

  console.log('8. Toggling dark theme...');
  // The settings page has an Appearance section with a theme toggle
  const themeSelect = page.locator('select').first();
  const themeOptions = await themeSelect.locator('option').allTextContents();
  console.log('   theme options:', themeOptions);
  if (themeOptions.length > 0) {
    // Pick "dark" if present, else last option
    const darkIdx = themeOptions.findIndex((o) => o.toLowerCase().includes('dark'));
    if (darkIdx >= 0) {
      await themeSelect.selectOption({ index: darkIdx });
    }
  }
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(SHOT, '09-settings-dark.png'), fullPage: true });

  console.log('9. Visiting chat in dark mode...');
  await page.evaluate(() => { window.location.hash = '#/chat'; });
  await page.waitForSelector('[data-testid="chat-send"]', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOT, '10-chat-dark.png'), fullPage: true });

  console.log('\n=== SMOKE RESULTS ===');
  console.log('Console errors:', errors.length);
  errors.slice(0, 5).forEach((e, i) => console.log(`  [${i}]`, e));
  console.log('HTTP 4xx/5xx:', httpErrors.length);
  httpErrors.slice(0, 5).forEach((e, i) => console.log(`  [${i}]`, e.status, e.url));
  console.log('\nScreenshots: .qa/smoke-shots/');

  await browser.close();
})();
