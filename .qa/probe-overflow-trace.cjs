// Trace the practice page overflow at the structural level.

const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:5173/#/practice', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);

  const out = await page.evaluate(() => {
    const vw = window.innerWidth;
    const chain = [];
    let el = document.querySelector('.page.scrollarea');
    while (el) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      chain.push({
        tag: el.tagName,
        cls: el.className?.toString().slice(0, 60) || '',
        width: Math.round(r.width),
        right: Math.round(r.right),
        left: Math.round(r.left),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        offsetWidth: el.offsetWidth,
        overflowX: cs.overflowX,
        paddingLeft: cs.paddingLeft,
        paddingRight: cs.paddingRight,
        maxWidth: cs.maxWidth,
      });
      el = el.parentElement;
    }
    return { vw, bodyScrollWidth: document.body.scrollWidth, htmlScrollWidth: document.documentElement.scrollWidth, chain };
  });
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
