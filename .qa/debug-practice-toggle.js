// Verify Study/Practice mode toggle on Practice page.
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:5173/#/practice', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);

  // Confirm Study Mode button is now visible.
  const buttons = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('button')).filter((b) => b.textContent && (b.textContent.includes('Study Mode') || b.textContent.includes('Practice Mode')));
    return els.map((b) => ({
      text: b.textContent.trim().slice(0, 40),
      active: b.classList.contains('active'),
      ariaPressed: b.getAttribute('aria-pressed'),
    }));
  });
  console.log('TOGGLE_BUTTONS:', JSON.stringify(buttons, null, 2));

  // Click "Study Mode" — should navigate to /chat.
  const studyBtn = page.getByRole('button', { name: /Study Mode/i }).first();
  // Capture what onClick is bound to before clicking
  const studyInfo = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const b = btns.find((x) => x.textContent.includes('Study Mode'));
    if (!b) return { found: false };
    return {
      found: true,
      rect: b.getBoundingClientRect(),
      tagName: b.tagName,
      parentClass: b.parentElement?.className,
    };
  });
  console.log('STUDY_BTN_INFO:', JSON.stringify(studyInfo, null, 2));
  await studyBtn.click();
  await page.waitForTimeout(2000);
  const afterClick = await page.evaluate(() => ({
    hash: window.location.hash,
    title: document.querySelector('h1')?.textContent,
    bodyText: document.body.innerText.slice(0, 300),
  }));
  console.log('AFTER_STUDY_CLICK:', JSON.stringify(afterClick, null, 2));
  await page.screenshot({ path: 'G:/TrustCal/.qa/screenshots/practice-after-study-click.png', fullPage: false });

  await page.screenshot({ path: 'G:/TrustCal/.qa/screenshots/practice-toggle.png', fullPage: false });
  await browser.close();
})();