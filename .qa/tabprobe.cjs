// Probes the tab strip's geometry on a phone.
//
// The audit flags `.tab` buttons whose right edge is past the
// viewport. In a horizontal scroller that is *expected* — the content
// extends past the visible area and the user scrolls to it. The
// question is whether the scroller is actually constrained (so the
// page does not overflow) or whether it is broken (so the page
// really does overflow).
//
// This prints, for every tablist on the page:
//   - the list's own box and scrollWidth/clientWidth
//   - whether the list overflows the document
//   - its computed overflow-x
//   - its ancestor chain, so a mis-sized parent is visible

const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const API_PORT = Number(process.env.DESIGN_API_PORT || 5397);
const WEB_PORT = Number(process.env.DESIGN_WEB_PORT || 5396);
const ROOT = path.resolve(__dirname, '..');
const ROUTE = process.argv[2] || '#/practice';

const ok = (data) => ({ ok: true, data });

const USER = {
  id: 'u-1', email: 'sam@trustcal.local', name: 'Sam Rivera', role: 'student',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};
const PREFS = {
  user_id: 'u-1', learning_style: 'visual', daily_goal: 10, study_time: 'evening',
  audiobook_enabled: true, show_visualizations: true, theme: 'light',
  sidebar_density: 'comfortable',
};
const RESOURCE = {
  id: 'r-1', user_id: 'u-1', name: 'Guyton & Hall — Chapter 12, Fluid Dynamics',
  type: 'pdf', subject: 'Physiology', source_url: null, file_path: 'uploads/guyton.pdf',
  mime_type: 'application/pdf', size: 4821331, status: 'ready', metadata: {},
  guideline_region: 'global_who', created_at: '2026-02-01T00:00:00Z',
};
const CHATS = [{ id: 'c-1', user_id: 'u-1', title: 'Explain Starling forces', created_at: '2026-02-10T09:12:00Z', updated_at: '2026-02-10T09:40:00Z' }];
const MESSAGES = [];
const PRACTICE_STATS = { total_attempts: 128, correct_attempts: 97, accuracy: 0.7578, streak_days: 6, due_today: 4, by_type: { exam: { attempts: 48, correct: 39, accuracy: 0.8125 }, ai: { attempts: 80, correct: 58, accuracy: 0.725 } } };
const WEAK_AREAS = [];
const ASSIGNMENTS = [];
const ANNOUNCEMENTS = [];
const COHORTS = [];

const ROUTES = [
  [/^\/api\/health$/, () => ok({ db: true, ollama: true, version: '0.1.0' })],
  [/^\/api\/auth\/whoami$/, () => ok({ user: USER, cohorts: [], role: 'student' })],
  [/^\/api\/profile$/, () => ok(USER)],
  [/^\/api\/preferences$/, () => ok(PREFS)],
  [/^\/api\/chats$/, () => ok(CHATS)],
  [/^\/api\/chats\/[^/]+$/, () => ok(CHATS[0])],
  [/^\/api\/chats\/[^/]+\/messages$/, () => ok(MESSAGES)],
  [/^\/api\/resources$/, () => ok([RESOURCE])],
  [/^\/api\/resources\/[^/]+$/, () => ok(RESOURCE)],
  [/^\/api\/practice\/stats$/, () => ok(PRACTICE_STATS)],
  [/^\/api\/practice\/weak-areas$/, () => ok(WEAK_AREAS)],
  [/^\/api\/practice\/questions$/, () => ok([])],
  [/^\/api\/practice\/attempts$/, () => ok([])],
  [/^\/api\/practice\/assignments$/, () => ok(ASSIGNMENTS)],
  [/^\/api\/practice\/recommended$/, () => ok([])],
  [/^\/api\/announcements$/, () => ok(ANNOUNCEMENTS)],
  [/^\/api\/cohorts$/, () => ok(COHORTS)],
  [/^\/api\/notifications\/count$/, () => ok({ unread: 0 })],
  [/^\/api\/analytics/, () => ok({})],
  [/^\/api\/system-status$/, () => ok({ ollama_reachable: true, available_models: [] })],
];

function startApi() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${API_PORT}`);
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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/${ROUTE}`, { waitUntil: 'networkidle', timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(900);

  const out = await page.evaluate(() => {
    const doc = document.documentElement;
    const rows = [];
    for (const list of document.querySelectorAll('[role="tablist"]')) {
      const r = list.getBoundingClientRect();
      const cs = getComputedStyle(list);
      const chain = [];
      let p = list.parentElement;
      while (p && p !== document.body) {
        const pr = p.getBoundingClientRect();
        const pcs = getComputedStyle(p);
        chain.push({
          tag: p.tagName,
          cls: String(p.className || '').slice(0, 50),
          width: Math.round(pr.width),
          scrollWidth: p.scrollWidth,
          clientWidth: p.clientWidth,
          overflowX: pcs.overflowX,
          minWidth: pcs.minWidth,
          display: pcs.display,
        });
        p = p.parentElement;
      }
      rows.push({
        label: list.getAttribute('aria-label'),
        cls: String(list.className || ''),
        maskImage: cs.maskImage || cs.webkitMaskImage || '',
        scrollSnapType: cs.scrollSnapType,
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        scrollWidth: list.scrollWidth,
        clientWidth: list.clientWidth,
        overflowX: cs.overflowX,
        display: cs.display,
        minWidth: cs.minWidth,
        flex: cs.flex,
        tabs: Array.from(list.querySelectorAll('[role="tab"]')).map((t) => {
          const tr = t.getBoundingClientRect();
          return { text: (t.textContent || '').trim().slice(0, 24), left: Math.round(tr.left), right: Math.round(tr.right) };
        }),
        chain,
      });
    }
    return {
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      tablists: rows,
    };
  });

  console.log(JSON.stringify(out, null, 2));

  await browser.close();
  await vite.close();
  api.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
