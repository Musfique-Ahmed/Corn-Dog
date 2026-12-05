// Measures the word gap of ONE element, from the rendered pixels.
//
// This is the decisive measurement for the word-space defect: it
// finds a specific element by its text, screenshots exactly its box,
// and reports the ink gaps. A word space has to be visibly wider than
// the letter gaps around it — the ratio is the number that says
// whether a reader sees "STUDY WITH" or "STUDYWITH".

const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const API_PORT = Number(process.env.DESIGN_API_PORT || 5497);
const WEB_PORT = Number(process.env.DESIGN_WEB_PORT || 5496);
const ROOT = path.resolve(__dirname, '..');
const ROUTE = process.argv[2] || '#/chat';
const MATCH = process.argv[3] || 'Study with sources';

const ok = (data) => ({ ok: true, data });
const USER = { id: 'u-1', email: 'sam@trustcal.local', name: 'Sam Rivera', role: 'student', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const PREFS = { user_id: 'u-1', learning_style: 'visual', daily_goal: 10, study_time: 'evening', audiobook_enabled: true, show_visualizations: true, theme: 'light', sidebar_density: 'comfortable' };
const RESOURCE = { id: 'r-1', user_id: 'u-1', name: 'Guyton & Hall', type: 'pdf', subject: 'Physiology', source_url: null, file_path: 'u/g.pdf', mime_type: 'application/pdf', size: 1, status: 'ready', metadata: {}, guideline_region: 'global_who', created_at: '2026-02-01T00:00:00Z' };
const CHATS = [{ id: 'c-1', user_id: 'u-1', title: 'Explain Starling forces', created_at: '2026-02-10T09:12:00Z', updated_at: '2026-02-10T09:40:00Z' }];
const ROUTES = [
  [/^\/api\/health$/, () => ok({ db: true, ollama: true })],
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
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/${ROUTE}`, { waitUntil: 'networkidle', timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1200);

  const overrides = process.argv.filter((a) => a.startsWith('--ws='));
  for (const o of overrides) {
    const value = o.split('=')[1];
    await page.addStyleTag({
      content: value === 'FORM'
        ? `button, select, input, textarea { word-spacing: inherit !important; }`
        : `* { word-spacing: ${value} !important; }`,
    });
  }
  if (overrides.length) {
    await page.waitForTimeout(300);
    console.log('OVERRIDES: ' + overrides.join(' '));
  }

  // Locate the element and the specific line within it.
  const found = await page.evaluate((match) => {
    // The *text node*, not the element. An element that wraps two
    // lines has a line gap that swamps the word gap, so the element
    // has to be the one whose own text is the phrase.
    for (const el of document.querySelectorAll('body *')) {
      const own = Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (!own.includes(match)) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        found: true,
        tag: el.tagName,
        cls: String(el.className || ''),
        fontSize: cs.fontSize,
        letterSpacing: cs.letterSpacing,
        wordSpacing: cs.wordSpacing,
        textTransform: cs.textTransform,
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      };
    }
    return { found: false };
  }, MATCH);

  if (!found.found) {
    console.log('not found:', MATCH);
    await browser.close(); await vite.close(); api.close();
    return;
  }
  console.log('element:', JSON.stringify(found));

  const shot = await page.screenshot({
    clip: {
      x: Math.max(0, found.rect.x - 4),
      y: Math.max(0, found.rect.y - 4),
      width: Math.min(500, found.rect.width + 8),
      height: found.rect.height + 8,
    },
  });
  await page.screenshot({
    path: path.join(__dirname, 'artifacts', 'tagline.png'),
    clip: {
      x: Math.max(0, found.rect.x - 4),
      y: Math.max(0, found.rect.y - 4),
      width: Math.min(500, found.rect.width + 8),
      height: found.rect.height + 8,
    },
  });

  const analysis = await page.evaluate(
    async ({ shotB64 }) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + shotB64;
      await img.decode();
      const cv = document.createElement('canvas');
      cv.width = img.width; cv.height = img.height;
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
      const W = cv.width, H = cv.height;

      // The background is the most common colour in the crop.
      const counts = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const k = `${data[i]},${data[i + 1]},${data[i + 2]}`;
        counts.set(k, (counts.get(k) || 0) + 1);
      }
      let bg = [255, 255, 255], best = -1;
      for (const [k, v] of counts) if (v > best) { best = v; bg = k.split(',').map(Number); }

      const inked = [];
      for (let x = 0; x < W; x++) {
        let hit = false;
        for (let y = 0; y < H; y++) {
          const i = (y * W + x) * 4;
          const d = Math.abs(data[i] - bg[0]) + Math.abs(data[i+1] - bg[1]) + Math.abs(data[i+2] - bg[2]);
          if (d > 40) { hit = true; break; }
        }
        inked.push(hit);
      }

      // The gaps between ink runs.
      const gaps = [];
      let run = 0;
      for (let x = 0; x < W; x++) {
        if (!inked[x]) run++;
        else { if (run > 0) gaps.push(run); run = 0; }
      }
      const sorted = [...gaps].sort((a, b) => a - b);
      const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
      const widest = sorted.length ? sorted[sorted.length - 1] : 0;
      return { gaps, median, widest, ratio: Math.round((widest / Math.max(median, 1)) * 100) / 100, W, H };
    },
    { shotB64: shot.toString('base64') }
  );

  console.log('gaps:', JSON.stringify(analysis.gaps));
  console.log('median letter gap:', analysis.median, ' widest gap:', analysis.widest, ' ratio:', analysis.ratio);

  await browser.close();
  await vite.close();
  api.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
