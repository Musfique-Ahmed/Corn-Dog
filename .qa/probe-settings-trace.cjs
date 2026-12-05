const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);

  const out = await page.evaluate(() => {
    const vw = window.innerWidth;
    const chain = [];
    let el = document.querySelector('.page.scrollarea, .settings-shell') || document.body;
    let count = 0;
    while (el && count < 15) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      chain.push({
        tag: el.tagName,
        cls: (el.className?.toString() || '').slice(0, 60),
        width: Math.round(r.width),
        right: Math.round(r.right),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        offsetWidth: el.offsetWidth,
        overflowX: cs.overflowX,
        gridTemplateColumns: cs.gridTemplateColumns,
      });
      el = el.parentElement;
      count++;
    }
    return { vw, bodyScrollWidth: document.body.scrollWidth, chain };
  });
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();