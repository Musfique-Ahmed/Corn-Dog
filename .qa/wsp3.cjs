// Measures the rendered space advance against the letter advance, for
// the elements that visibly read as one word.
//
// The earlier measurement (`.qa/gapmeasure.cjs`) sampled one element.
// This one samples the whole page, so a *rule* that collapses the word
// space — a rule that sets `letter-spacing` or `word-spacing` without
// inheriting the root's — is caught, not just the element that
// happened to be sampled.

const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const API_PORT = Number(process.env.DESIGN_API_PORT || 5497);
const WEB_PORT = Number(process.env.DESIGN_WEB_PORT || 5496);
const ROOT = path.resolve(__dirname, '..');
const ROUTE = process.argv[2] || '#/chat';

const ok = (data) => ({ ok: true, data });
const USER = { id: 'u-1', email: 'sam@trustcal.local', name: 'Sam Rivera', role: 'student', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const PREFS = { user_id: 'u-1', learning_style: 'visual', daily_goal: 10, study_time: 'evening', audiobook_enabled: true, show_visualizations: true, theme: 'light', sidebar_density: 'comfortable' };
const RESOURCE = { id: 'r-1', user_id: 'u-1', name: 'Guyton & Hall — Chapter 12, Fluid Dynamics', type: 'pdf', subject: 'Physiology', source_url: null, file_path: 'uploads/guyton.pdf', mime_type: 'application/pdf', size: 4821331, status: 'ready', metadata: {}, guideline_region: 'global_who', created_at: '2026-02-01T00:00:00Z' };
const CHATS = [{ id: 'c-1', user_id: 'u-1', title: 'Explain Starling forces', created_at: '2026-02-10T09:12:00Z', updated_at: '2026-02-10T09:40:00Z' }];
const ROUTES = [
  [/^\/api\/health$/, () => ok({ db: true, ollama: true, version: '0.1.0' })],
  [/^\/api\/auth\/whoami$/, () => ok({ user: USER, cohorts: [], role: 'student' })],
  [/^\/api\/profile$/, () => ok(USER)],
  [/^\/api\/preferences$/, () => ok(PREFS)],
  [/^\/api\/chats$/, () => ok(CHATS)],
  [/^\/api\/chats\/[^/]+$/, () => ok(CHATS[0])],
  [/^\/api\/chats\/[^/]+\/messages$/, () => ok([])],
  [/^\/api\/resources$/, () => ok([RESOURCE])],
  [/^\/api\/resources\/[^/]+$/, () => ok(RESOURCE)],
  [/^\/api\/practice\/stats$/, () => ok({ total_attempts: 0, correct_attempts: 0, accuracy: 0, streak_days: 0, due_today: 0, by_type: {} })],
  [/^\/api\/practice\/weak-areas$/, () => ok([])],
  [/^\/api\/practice\/questions$/, () => ok([])],
  [/^\/api\/practice\/attempts$/, () => ok([])],
  [/^\/api\/practice\/assignments$/, () => ok([])],
  [/^\/api\/practice\/recommended$/, () => ok([])],
  [/^\/api\/announcements$/, () => ok([])],
  [/^\/api\/cohorts$/, () => ok([])],
  [/^\/api\/notifications\/count$/, () => ok({ unread: 0 })],
  [/^\/api\/notifications\/stream$/, () => ok({})],
  [/^\/api\/analytics/, () => ok({})],
  [/^\/api\/system-status$/, () => ok({ ollama_reachable: true, available_models: [] })],
];

function startApi() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${API_PORT}`);
      if (url.pathname === '/api/notifications/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': c\n\n');
        return;
      }
      for (const [re, fn] of ROUTES) {
        if (re.test(url.pathname)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(fn(url)));
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(ok([])));
    });
    server.listen(API_PORT, '127.0.0.1', () => resolve(server));
  });
}

async function main() {
  const api = await startApi();
  process.env.SERVER_PORT = String(API_PORT);
  process.env.CLIENT_PORT = String(WEB_PORT);
  const { createServer } = await import('vite');
  const vite = await createServer({
    root: path.join(ROOT, 'client'),
    configFile: path.join(ROOT, 'vite.config.ts'),
    server: { port: WEB_PORT, host: '127.0.0.1', strictPort: true },
  });
  await vite.listen();

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/${ROUTE}`, { waitUntil: 'networkidle', timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1200);

  // The experimental override, if one is requested on the command
  // line: `--ws <value>` sets word-spacing on every element.
  const wsArg = process.argv.find((a) => a.startsWith('--ws='));
  if (wsArg) {
    const value = wsArg.split('=')[1];
    await page.addStyleTag({ content: `* { word-spacing: ${value} !important; }` });
    await page.waitForTimeout(300);
    console.log('OVERRIDE: * { word-spacing: ' + value + ' !important; }');
  }

  const out = await page.evaluate(() => {
    /**
     * The advance of the space in a run of text, and the advance of
     * the smallest inter-letter gap in the same run.
     */
    function measure(el) {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      // We need at least one space and two letters around it.
      if (!/ \S/.test(text) || text.length < 3) return null;

      const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      if (!node || !node.textContent) return null;

      const range = document.createRange();
      const s = node.textContent;

      // Find a space with a letter on each side.
      let idx = -1;
      for (let i = 1; i < s.length - 1; i++) {
        if (/\s/.test(s[i]) && /\S/.test(s[i - 1]) && /\S/.test(s[i + 1])) { idx = i; break; }
      }
      if (idx === -1) return null;

      // The space's own advance: the width of the space character
      // alone.
      range.setStart(node, idx);
      range.setEnd(node, idx + 1);
      const spaceWidth = range.getBoundingClientRect().width;

      // The smallest advance between two adjacent letters *within the
      // first word*. This is the metric that matters: a word space
      // has to be visibly wider than the gaps between letters, or the
      // reader sees one word where there are two.
      let minLetter = Infinity;
      for (let k = 1; k < idx; k++) {
        const r = document.createRange();
        r.setStart(node, k - 1);
        r.setEnd(node, k);
        const w = r.getBoundingClientRect().width;
        if (w > 0 && w < minLetter) minLetter = w;
      }
      if (!isFinite(minLetter) || minLetter <= 0) return null;

      return {
        text: text.slice(0, 40),
        spaceWidth,
        gap: minLetter,
        ratio: spaceWidth / minLetter,
      };
    }

    const results = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('body *')) {
      let hasText = false;
      for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) hasText = true;
      if (!hasText) continue;
      const m = measure(el);
      if (!m) continue;
      const cs = getComputedStyle(el);
      const key = cs.fontSize + '|' + cs.fontFamily + '|' + el.tagName + '|' + String(el.className || '').slice(0, 30);
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        ...m,
        // The cascade, for this element: which rule set
        // `word-spacing` last.
        wsSpecifiedBy: (() => {
          const rules = [];
          for (const sheet of Array.from(document.styleSheets)) {
            let list;
            try { list = sheet.cssRules; } catch { continue; }
            const walk = (rs) => {
              for (const r of Array.from(rs)) {
                if (r.cssRules) { walk(r.cssRules); continue; }
                if (!r.selectorText || !r.style) continue;
                if (!r.style.getPropertyValue('word-spacing')) continue;
                try { if (el.matches(r.selectorText)) rules.push(r.selectorText); } catch {}
              }
            };
            walk(list);
          }
          return rules;
        })(),
        tag: el.tagName,
        cls: String(el.className || '').slice(0, 40),
        fontSize: cs.fontSize,
        letterSpacing: cs.letterSpacing,
        wordSpacing: cs.wordSpacing,
        fontFamily: cs.fontFamily.split(',')[0],
      });
    }
    results.sort((a, b) => a.ratio - b.ratio);

    // A controlled experiment: what does the browser do with an
    // inherited em-based word-spacing when a descendant changes its
    // font-size?
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;font-size:14px';
    probe.textContent = 'New Chat';
    document.body.appendChild(probe);
    const experiment = {
      inheritedEm: getComputedStyle(probe).wordSpacing,
      bodyWs: getComputedStyle(document.body).wordSpacing,
    };
    probe.remove();

    const root = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    return {
      experiment,
      root: {
        wordSpacing: root.wordSpacing,
        letterSpacing: root.letterSpacing,
        fontSize: root.fontSize,
        wordSpaceToken: root.getPropertyValue('--word-space'),
      },
      body: {
        wordSpacing: body.wordSpacing,
        letterSpacing: body.letterSpacing,
        fontSize: body.fontSize,
        wordSpaceToken: body.getPropertyValue('--word-space'),
      },
      results,
    };
  });

  console.log('ROOT:', JSON.stringify(out.root));
  console.log('BODY:', JSON.stringify(out.body));
  console.log('EXPERIMENT:', JSON.stringify(out.experiment));
  console.log('');
  console.log('ratio = space advance / inter-letter gap.  < 1.5 means the word boundary is lost.');
  console.log('');
  for (const r of out.results.slice(0, 30)) {
    console.log(
      String(r.ratio.toFixed(2)).padStart(6),
      r.fontSize.padStart(6),
      'ls=' + r.letterSpacing.padEnd(9),
      'ws=' + r.wordSpacing.padEnd(8),
      r.fontFamily.padEnd(20),
      (r.tag + '.' + r.cls).slice(0, 40).padEnd(42),
      JSON.stringify(r.text),
      'wsRules=' + JSON.stringify(r.wsSpecifiedBy)
    );
  }

  await browser.close();
  await vite.close();
  api.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
