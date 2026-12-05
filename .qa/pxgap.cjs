// The ground truth for "does this read as one word or two?" is the
// rendered pixels, not a Range's reported width.
//
// A Range's bounding rect for a single character includes the
// letter-spacing on both sides, and the arithmetic around that is
// easy to get subtly wrong. So this measures the actual ink: it
// screenshots the text, finds the columns of pixels that contain ink,
// and reports the gaps between the ink runs.
//
// A word boundary is a gap noticeably wider than the gaps between
// letters. The ratio of the widest interior gap to the median letter
// gap is the number that answers "do these read as two words?".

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

  const wsArg = process.argv.find((a) => a.startsWith('--ws='));
  if (wsArg) {
    const value = wsArg.split('=')[1];
    await page.addStyleTag({ content: `* { word-spacing: ${value} !important; }` });
    await page.waitForTimeout(300);
    console.log('OVERRIDE: * { word-spacing: ' + value + ' !important; }');
  }

  // The elements to measure: the visible multi-word labels.
  const targets = await page.evaluate(() => {
    const out = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('body *')) {
      // Only leaf text elements.
      if (el.children.length) continue;
      const tn = el.firstChild;
      if (!tn || tn.nodeType !== 3) continue;
      const txt = tn.data;
      if (!/\S \S/.test(txt) || txt.trim().length < 4) continue;
      const cs = getComputedStyle(el);
      if (cs.color === cs.backgroundColor) continue;
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 6) continue;
      const key = cs.fontSize + '|' + String(el.className || '').slice(0, 24) + '|' + txt.slice(0, 12);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        text: txt.trim().slice(0, 32),
        cls: String(el.className || '').slice(0, 30),
        tag: el.tagName,
        fs: cs.fontSize,
        ws: cs.wordSpacing,
        ls: cs.letterSpacing,
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      });
      if (out.length >= 14) break;
    }
    return out;
  });

  // Screenshot the page once, then read the pixel columns.
  const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 1440, height: 900 } });

  // A zoomed crop of the region around the first few targets, so the
  // rendering can be looked at directly.
  const cropTarget = targets[0];
  if (cropTarget) {
    const clip = {
      x: Math.max(0, cropTarget.rect.x - 20),
      y: Math.max(0, cropTarget.rect.y - 8),
      width: Math.min(400, cropTarget.rect.width + 60),
      height: cropTarget.rect.height + 16,
    };
    await page.screenshot({ path: path.join(__dirname, 'artifacts', 'wordgap-crop.png'), clip });
    console.log('crop →', JSON.stringify(clip), JSON.stringify(cropTarget.text));
  }

  // Decode the PNG in the page itself — a canvas can do it.
  const results = await page.evaluate(
    async ({ targets, shotB64 }) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + shotB64;
      await img.decode();
      const cv = document.createElement('canvas');
      cv.width = img.width;
      cv.height = img.height;
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);

      const out = [];
      for (const t of targets) {
        const sx = Math.round(t.rect.x * 2);
        const sy = Math.round(t.rect.y * 2);
        const sw = Math.round(t.rect.width * 2);
        const sh = Math.round(t.rect.height * 2);
        if (sw < 8 || sh < 8) continue;
        if (sx < 0 || sy < 0 || sx + sw > cv.width || sy + sh > cv.height) continue;

        const data = ctx.getImageData(sx, sy, sw, sh).data;

        // The background colour is the pixel at the top-left of the
        // box — for a label, that is the page behind it.
        const bg = [data[0], data[1], data[2]];
        const isInk = (i) => {
          const d =
            Math.abs(data[i] - bg[0]) +
            Math.abs(data[i + 1] - bg[1]) +
            Math.abs(data[i + 2] - bg[2]);
          return d > 40;
        };

        // A column is "inked" if any pixel in it differs from the
        // background.
        const inked = [];
        for (let x = 0; x < sw; x++) {
          let hit = false;
          for (let y = 0; y < sh; y++) {
            if (isInk((y * sw + x) * 4)) { hit = true; break; }
          }
          inked.push(hit);
        }

        // The gaps: runs of un-inked columns between inked runs.
        const gaps = [];
        let run = 0;
        for (let x = 0; x < sw; x++) {
          if (!inked[x]) { run++; }
          else { if (run > 0) gaps.push(run); run = 0; }
        }

        if (gaps.length < 2) continue;
        const sorted = [...gaps].sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        const widest = sorted[sorted.length - 1];
        // The widest gap is the word space (if the label has one);
        // the median is a letter gap.
        out.push({
          text: t.text,
          fs: t.fs,
          ws: t.ws,
          ls: t.ls,
          gaps,
          median,
          widest,
          ratio: Math.round((widest / Math.max(median, 0.5)) * 100) / 100,
        });
      }
      return out;
    },
    { targets, shotB64: shot.toString('base64') }
  );

  console.log('ratio = widest interior gap / median letter gap (device pixels at 2x)');
  console.log('');
  for (const r of results) {
    console.log(
      String(r.ratio).padStart(6),
      r.fs.padStart(6),
      'ws=' + String(r.ws).padEnd(8),
      'gaps=' + JSON.stringify(r.gaps).padEnd(30),
      JSON.stringify(r.text)
    );
  }

  await browser.close();
  await vite.close();
  api.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
