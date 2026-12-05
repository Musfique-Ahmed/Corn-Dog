// A self-contained visual harness for TrustCal.
//
// Docker and Ollama are not available on this machine, so the real
// backend cannot boot. The client, however, is a SPA that talks to
// `/api/*` — so a mock API plus the Vite dev server renders the *real*
// UI with realistic payloads.
//
// Everything runs in ONE process on purpose: the sandbox gives each
// background task its own network namespace, so a mock API in one
// task is unreachable from a browser in another. One process, one
// namespace, no problem.
//
//   node .qa/design-shots.cjs [outDir] [routeHash]
//
// With a route hash, only that route is captured. Without one, every
// route is.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const API_PORT = Number(process.env.DESIGN_API_PORT || 5297);
const WEB_PORT = Number(process.env.DESIGN_WEB_PORT || 5296);
const ROOT = path.resolve(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(__dirname, 'design-shots'));
const ONLY = process.argv[3] || null;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER = {
  id: 'u-1',
  email: 'sam@trustcal.local',
  name: 'Sam Rivera',
  role: 'student',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const PREFS = {
  user_id: 'u-1',
  learning_style: 'visual',
  daily_goal: 10,
  study_time: 'evening',
  audiobook_enabled: true,
  show_visualizations: true,
  theme: 'light',
  sidebar_density: 'comfortable',
};

const RESOURCE = {
  id: 'r-1',
  user_id: 'u-1',
  name: 'Guyton & Hall — Chapter 12, Fluid Dynamics',
  type: 'pdf',
  subject: 'Physiology',
  source_url: null,
  file_path: 'uploads/guyton.pdf',
  mime_type: 'application/pdf',
  size: 4821331,
  status: 'ready',
  metadata: {},
  guideline_region: 'global_who',
  // The `Resource` type declares `uploaded_at` and `updated_at`, and
  // the server returns them. The fixture carried only `created_at`,
  // so the table rendered "Invalid Date" — which looked like an
  // application bug but was the mock's shape being wrong.
  uploaded_at: '2026-02-01T00:00:00Z',
  updated_at: '2026-02-01T00:00:00Z',
};

const RESOURCES = [
  RESOURCE,
  { ...RESOURCE, id: 'r-2', name: 'Lippincott — Renal Physiology Notes', type: 'notes', subject: 'Physiology', size: 90210 },
  { ...RESOURCE, id: 'r-3', name: 'Amboss — Cardiovascular Physiology', type: 'url', subject: 'Physiology', source_url: 'https://example.com/amboss', size: 120433 },
  { ...RESOURCE, id: 'r-4', name: 'Slide Deck — Autonomic Nervous System', type: 'notes', subject: 'Neuroanatomy', size: 44120, status: 'processing' },
];

const CHATS = [
  { id: 'c-1', user_id: 'u-1', title: 'Explain Starling forces', created_at: '2026-02-10T09:12:00Z', updated_at: '2026-02-10T09:40:00Z' },
  { id: 'c-2', user_id: 'u-1', title: 'Cardiac output calculation', created_at: '2026-02-09T14:03:00Z', updated_at: '2026-02-09T14:20:00Z' },
];

const MESSAGES = [
  {
    id: 'm-1',
    chat_id: 'c-1',
    role: 'user',
    content: 'Explain the Starling forces and how they determine capillary fluid exchange.',
    created_at: '2026-02-10T09:12:00Z',
  },
  {
    id: 'm-2',
    chat_id: 'c-1',
    role: 'assistant',
    content:
      '## Starling forces\n\nCapillary fluid exchange is governed by four forces acting across the endothelial wall.\n\n- **Capillary hydrostatic pressure (Pc)** — ~35 mmHg — pushes fluid *out*.\n- **Pulmonary interstitial pressure (Pif)** — ~-8 mmHg — also pushes out.\n- **Plasma colloid osmotic pressure (πc)** — ~28 mmHg — pulls fluid *in*.\n- **Interstitial colloid osmotic pressure (πif)** — ~8 mmHg — pulls in.\n\nThe **net filtration pressure** is:\n\n```\nNFP = (Pc + πif) − (πc + Pif)\n    = (35 + 8) − (28 + −8)\n    = 23 mmHg\n```\n\nA positive NFP means filtration dominates at the *arterial* end of the capillary.\n\n### Why it matters clinically\n\nIn **heart failure**, elevated Pc reverses this balance, and the reabsorbed fluid is pushed into the interstitium rather than returned to lymph — producing **peripheral oedema**.\n\n> The lymphatics normally return ~8 L/day of filtered fluid to the circulation. When filtration exceeds lymphatic capacity, oedema follows.',
    sources_used: [
      {
        id: 's-1',
        resource_id: 'r-1',
        resource_name: 'Guyton & Hall — Chapter 12, Fluid Dynamics',
        page_number: 47,
        page_label: 'Page 47',
        section: 'Chapter 12: Fluid Dynamics',
        source_kind: 'direct',
        excerpt:
          'The net filtration pressure across the capillary wall is the outward force minus the inward force... At the arterial end, capillary hydrostatic pressure of 35 mmHg greatly exceeds the opposing colloid osmotic pressure of 28 mmHg.',
        source_start: 11204,
        source_end: 11688,
      },
      {
        id: 's-2',
        resource_id: 'r-2',
        resource_name: 'Lippincott — Renal Physiology Notes',
        page_number: 12,
        page_label: 'Page 12',
        section: 'Fluid balance',
        source_kind: 'paraphrase',
        excerpt:
          'When cardiac output falls, the kidneys retain sodium and water, which increases both blood volume and capillary hydrostatic pressure, further worsening interstitial fluid accumulation.',
        source_start: 3301,
        source_end: 3612,
      },
      {
        id: 's-3',
        resource_id: 'r-3',
        resource_name: 'Amboss — Cardiovascular Physiology',
        page_number: null,
        page_label: null,
        section: 'Oedema',
        source_kind: 'synthesis',
        excerpt:
          'Increased capillary hydrostatic pressure is the single most common mechanism of generalised oedema in heart failure, ahead of reduced plasma oncotic pressure.',
        source_start: null,
        source_end: null,
      },
    ],
    confidence: {
      score: 0.82,
      level: 'high',
      reasons: [
        'Three independent sources agree on the net filtration pressure values.',
        'The sources are recent and from recognised textbooks.',
        'The clinical example (heart failure) is directly stated in the source.',
      ],
    },
    generation_steps: [
      { label: 'Question understood', detail: 'Identified a physiology question on capillary fluid exchange.' },
      { label: 'Selected resources', detail: '3 of 4 selected resources were relevant.' },
      { label: 'Retrieved evidence', detail: '6 chunks matched across 3 resources.' },
      { label: 'AI-generated explanation', detail: 'Answer grounded in the retrieved passages.' },
      { label: 'Confidence assessment', detail: 'Sources agree; no contradictions found.' },
    ],
    done: true,
    created_at: '2026-02-10T09:12:30Z',
  },
];

const PRACTICE_STATS = {
  total_attempts: 128,
  correct_attempts: 97,
  accuracy: 0.7578,
  streak_days: 6,
  due_today: 4,
  by_type: {
    exam: { attempts: 48, correct: 39, accuracy: 0.8125 },
    ai: { attempts: 80, correct: 58, accuracy: 0.725 },
  },
};

const WEAK_AREAS = [
  { topic: 'Renal physiology', reason: 'Accuracy 58% over 12 attempts', pool_type: 'exam' },
  { topic: 'Acid-base balance', reason: 'Accuracy 61% over 9 attempts', pool_type: 'exam' },
  { topic: 'Neuroanatomy', reason: 'Not attempted recently', pool_type: 'ai' },
];

const ASSIGNMENTS = [
  {
    id: 'as-1', cohort_id: 'co-1', title: 'Fluid balance — problem set',
    description: 'Ten questions on Starling forces and oedema.',
    resource_ids: ['r-1', 'r-2'], generator_mode: 'exam', exam_question_id: null,
    due_at: '2026-03-01T00:00:00Z', created_at: '2026-02-20T00:00:00Z',
    progress: { assigned: 10, completed: 6, correct: 5 },
  },
  {
    id: 'as-2', cohort_id: 'co-1', title: 'Cardiovascular physiology — reading',
    description: 'Read chapter 11 and summarise the key concepts.',
    resource_ids: ['r-1'], generator_mode: 'reading', exam_question_id: null,
    due_at: '2026-03-08T00:00:00Z', created_at: '2026-02-22T00:00:00Z',
    progress: { assigned: 1, completed: 0, correct: 0 },
  },
];

const ANNOUNCEMENTS = [
  { id: 'an-1', cohort_id: 'co-1', title: 'Mid-term revision week', body: 'Revision week begins Monday. Focus on cardiovascular and renal physiology.', created_at: '2026-02-18T09:00:00Z', read_count: 24 },
];

const LEADERBOARD = {
  entries: [
    { user_id: 'u-2', name: 'Priya N.', rank: 1, accuracy: 0.94, attempts: 42, streak_days: 11, weighted_score: 0.912 },
    { user_id: 'u-3', name: 'Tomas L.', rank: 2, accuracy: 0.88, attempts: 38, streak_days: 7, weighted_score: 0.871 },
    { user_id: 'u-1', name: 'Sam Rivera', rank: 3, accuracy: 0.81, attempts: 35, streak_days: 6, weighted_score: 0.804 },
  ],
};

const AT_RISK = [
  { user_id: 'u-9', name: 'Alex M.', reason: 'declining_performance', score: 0.42, detail: 'Accuracy fell from 78% to 52% over 3 weeks' },
  { user_id: 'u-10', name: 'Jo K.', reason: 'inactivity', score: 0.51, detail: 'No practice attempts in 21 days' },
];

const COHORTS = [
  { id: 'co-1', name: 'Year 2 — Physiology', institution: 'Northbridge Med', academic_year: '2026', description: '' },
];

const ok = (data) => ({ ok: true, data });

// ---------------------------------------------------------------------------
// The mock API
// ---------------------------------------------------------------------------

const ROUTES = [
  [/^\/api\/health$/, () => ok({ db: true, ollama: true, version: '0.1.0' })],
  [/^\/api\/auth\/whoami$/, () => ok({ user: USER, cohorts: [], role: 'student' })],
  [/^\/api\/profile$/, () => ok(USER)],
  [/^\/api\/preferences$/, () => ok(PREFS)],
  [/^\/api\/chats$/, () => ok(CHATS)],
  [/^\/api\/chats\/[^/]+$/, () => ok(CHATS[0])],
  [/^\/api\/chats\/[^/]+\/messages$/, () => ok(MESSAGES)],
  [/^\/api\/resources$/, () => ok(RESOURCES)],
  [/^\/api\/resources\/[^/]+$/, () => ok(RESOURCE)],
  [/^\/api\/practice\/stats$/, () => ok(PRACTICE_STATS)],
  [/^\/api\/practice\/weak-areas$/, () => ok(WEAK_AREAS)],
  [/^\/api\/practice\/questions$/, () => ok([])],
  [/^\/api\/practice\/attempts$/, () => ok([])],
  [/^\/api\/practice\/assignments$/, () => ok(ASSIGNMENTS)],
  [/^\/api\/practice\/recommended$/, () => ok([])],
  [/^\/api\/announcements$/, () => ok(ANNOUNCEMENTS)],
  [/^\/api\/cohorts$/, () => ok(COHORTS)],
  [/^\/api\/cohorts\/[^/]+\/leaderboard$/, () => ok(LEADERBOARD)],
  [/^\/api\/cohorts\/[^/]+\/at-risk$/, () => ok(AT_RISK)],
  [/^\/api\/teacher\/students$/, () => ok([])],
  [/^\/api\/assignments$/, () => ok(ASSIGNMENTS)],
  [/^\/api\/notifications\/count$/, () => ok({ unread: 2 })],
  [/^\/api\/analytics/, () => ok({})],
  [/^\/api\/system-status$/, () => ok({ ollama_reachable: true, available_models: [] })],
];

function startApi() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
        });
        return res.end();
      }
      const url = new URL(req.url, `http://127.0.0.1:${API_PORT}`);

      // The notification stream is SSE. The mock's catch-all answers
      // JSON, which made the browser's EventSource abort with
      // "response has a MIME type (application/json) that is not
      // text/event-stream" — a harness artifact that looked like an
      // application console error. It holds the connection open, the
      // way the real route does, so the client sees a healthy stream.
      if (url.pathname === '/api/notifications/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        // A single keep-alive comment, then nothing. The real route
        // heartbeats; this only needs to be a well-formed stream.
        res.write(': connected\n\n');
        return;
      }

      for (const [re, fn] of ROUTES) {
        if (re.test(url.pathname)) {
          const body = JSON.stringify(fn(url));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(body);
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(ok([])));
    });
    server.listen(API_PORT, '127.0.0.1', () => resolve(server));
  });
}

// ---------------------------------------------------------------------------
// The page audit
// ---------------------------------------------------------------------------

function auditPage() {
  const out = { overflow: [], tinyText: [], unstyled: [], covered: [] };
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) {
    out.overflow.push({ what: 'document', scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth });
  }

  /**
   * Whether the element sits inside a horizontal scroller that is
   * clipping it.
   *
   * An element inside a scroller legitimately extends past the
   * viewport — that is what a scroller *is*. Reporting it as page
   * overflow is a false positive: the tab strip on the settings page
   * is a horizontal scroller, its last two tabs sit past the right
   * edge, and the page itself does not overflow at all.
   *
   * So an element only counts as overflowing when it is not inside
   * one of those scrollers.
   */
  function insideHorizontalScroller(el) {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if (
        (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden') &&
        p.scrollWidth > p.clientWidth + 1
      ) {
        return true;
      }
      p = p.parentElement;
    }
    return false;
  }

  /**
   * Content that is laid out but not *painted*.
   *
   * A sticky header with the wrong offset covers its own next sibling.
   * The covered content is not hidden in any way the DOM reports: it
   * is laid out at the right size and position, it is in the
   * accessibility tree, and a screenshot of the element alone shows it
   * perfectly. Only the *hit test* shows the truth — the element the
   * reader would actually touch is the one painted on top.
   *
   * So the check is a hit test at the content's own centre: if the
   * element found there is not the content itself, and not a
   * descendant of it, something is covering it.
   *
   * Two subtleties, both of which produce false positives if ignored:
   *
   *   - A bar that is `position: fixed` or `sticky` at the edge of the
   *     viewport is *supposed* to have content pass under it. The
   *     mobile top bar and the bottom nav do this by design. What
   *     makes the sticky-header defect a defect is that the covering
   *     element is *not* a viewport-edge bar — it is an in-flow
   *     sibling that has drifted over its neighbour. So a hit on a
   *     real viewport-edge bar is not reported.
   *
   *   - The hit test is done at the *end* of the page's scroll range.
   *     At rest, a fixed bar at the bottom of the viewport sits over
   *     the middle of some tall card; that is not a defect, because
   *     the reader can scroll the card clear of it. What matters is
   *     whether the content can be brought out from under the bar at
   *     all, which is what the end of the scroll range answers.
   */
  const EDGE_BARS = ['.mobile-top-bar', '.bottom-nav', '.sidebar'];

  // Drive the page's scroller to the end, so the check sees the
  // content at its final resting position.
  const scroller =
    document.querySelector('.page.scrollarea') ||
    document.querySelector('.chat-thread.scrollarea') ||
    document.querySelector('main.main');
  const previousScrollTop = scroller ? scroller.scrollTop : null;
  if (scroller) scroller.scrollTop = scroller.scrollHeight;

  for (const el of document.querySelectorAll('.tabs, .card, .page-header + *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.bottom < 0 || r.top > doc.clientHeight) continue;
    const cx = Math.min(doc.clientWidth - 1, Math.max(1, r.x + Math.min(20, r.width / 2)));
    const cy = Math.min(doc.clientHeight - 1, Math.max(1, r.y + r.height / 2));
    if (cy > doc.clientHeight - 1) continue;
    const hit = document.elementFromPoint(cx, cy);
    if (!hit) continue;
    if (el.contains(hit) || hit.contains(el)) continue;
    const hitCls = String(hit.className || '');

    // A viewport-edge bar overlapping content is by design.
    if (EDGE_BARS.some((sel) => hit.closest(sel) !== null)) continue;

    const covering = hit.closest('.page-header') !== null ? '.page-header' : null;
    if (!covering) continue;
    out.covered.push({
      tag: el.tagName,
      cls: String(el.className || '').slice(0, 50),
      by: covering,
      hit: hitCls.slice(0, 50),
      overlapPx: Math.round(
        Math.max(0, Math.min(r.bottom, hit.getBoundingClientRect().bottom) - Math.max(r.top, hit.getBoundingClientRect().top))
      ),
    });
    if (out.covered.length > 6) break;
  }

  // Put the page back where it was, so the screenshot that follows
  // shows the top of the page rather than the bottom.
  if (scroller && previousScrollTop !== null) scroller.scrollTop = previousScrollTop;

  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right <= doc.clientWidth + 2) continue;
    if (insideHorizontalScroller(el)) continue;
    out.overflow.push({
      tag: el.tagName,
      cls: (typeof el.className === 'string' ? el.className : '').slice(0, 60),
      right: Math.round(r.right),
    });
    if (out.overflow.length > 10) break;
  }
  const seen = new Set();
  for (const el of document.querySelectorAll('body *')) {
    let hasText = false;
    for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) hasText = true;
    if (!hasText) continue;
    // Text that is only there for a screen reader is exempt from the
    // size floor: it is never rendered, so its size cannot be read.
    // The `.visually-hidden` class is the standard way to mark it.
    if (el.closest('.visually-hidden')) continue;
    const cs = getComputedStyle(el);
    const size = parseFloat(cs.fontSize);
    if (size >= 11.5) continue;
    const key = cs.fontSize + '|' + el.tagName + '|' + String(el.className || '').slice(0, 30);
    if (seen.has(key)) continue;
    seen.add(key);
    out.tinyText.push({ size: cs.fontSize, tag: el.tagName, cls: String(el.className || '').slice(0, 50) });
    if (out.tinyText.length > 15) break;
  }
  for (const el of document.querySelectorAll('button')) {
    const cs = getComputedStyle(el);
    const bg = cs.backgroundColor;
    const transparent = bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
    const noBorder = cs.borderTopWidth === '0px' || cs.borderTopStyle === 'none';
    const browserDefaultPadding = cs.paddingTop === '1px' || cs.paddingTop === '2px';
    if (!(transparent && noBorder && browserDefaultPadding)) continue;
    const cls = String(el.className || '');
    if (!cls) continue;
    out.unstyled.push({ cls: cls.slice(0, 60), text: (el.textContent || '').trim().slice(0, 30) });
    if (out.unstyled.length > 15) break;
  }
  return out;
}

// ---------------------------------------------------------------------------

const PAGES = [
  { hash: '#/chat', name: 'chat' },
  { hash: '#/student-home', name: 'student-home' },
  { hash: '#/practice', name: 'practice' },
  { hash: '#/resources', name: 'resources' },
  { hash: '#/profile', name: 'profile' },
  { hash: '#/settings', name: 'settings' },
  { hash: '#/inbox', name: 'inbox' },
];

const VIEWPORTS = [
  { tag: 'desktop', viewport: { width: 1440, height: 900 } },
  { tag: 'mobile', viewport: { width: 390, height: 844 } },
];

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  const api = await startApi();
  console.log(`mock api → 127.0.0.1:${API_PORT}`);

  // Vite, started programmatically so it shares this process's
  // namespace and can reach the mock API above.
  process.env.SERVER_PORT = String(API_PORT);
  process.env.CLIENT_PORT = String(WEB_PORT);
  const { createServer } = await import('vite');
  const vite = await createServer({
    root: path.join(ROOT, 'client'),
    configFile: path.join(ROOT, 'vite.config.ts'),
    server: { port: WEB_PORT, host: '127.0.0.1', strictPort: true },
  });
  await vite.listen();
  console.log(`vite     → 127.0.0.1:${WEB_PORT}`);

  const browser = await chromium.launch();
  const report = [];

  try {
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: vp.viewport, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      const consoleErrors = [];

      page.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
      });
      page.on('pageerror', (e) => consoleErrors.push('PAGE: ' + e.message.slice(0, 200)));

      for (const r of PAGES) {
        if (ONLY && r.name !== ONLY.replace(/^\.\//, '')) continue;
        consoleErrors.length = 0;
        await page
          .goto(`http://127.0.0.1:${WEB_PORT}/${r.hash}`, { waitUntil: 'networkidle', timeout: 20000 })
          .catch(() => {});
        await page.waitForTimeout(900);

        const file = path.join(OUT, `${vp.tag}-${r.name}.png`);
        await page.screenshot({ path: file, fullPage: vp.tag === 'desktop' });

        const audit = await page.evaluate(auditPage);
        report.push({
          viewport: vp.tag,
          route: r.name,
          file: path.basename(file),
          consoleErrors: [...consoleErrors],
          ...audit,
        });
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    await vite.close();
    api.close();
  }

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));

  for (const r of report) {
    const issues = [];
    if (r.consoleErrors.length) issues.push(`${r.consoleErrors.length} console err`);
    if (r.overflow.length) issues.push(`overflow x${r.overflow.length}`);
    if (r.covered && r.covered.length) issues.push(`covered x${r.covered.length}`);
    if (r.tinyText.length) issues.push(`tiny text x${r.tinyText.length}`);
    if (r.unstyled.length) issues.push(`unstyled x${r.unstyled.length}`);
    console.log(`${(r.viewport + '/' + r.route).padEnd(26)} ${issues.length ? issues.join(', ') : 'clean'}`);
  }
  console.log(`\n→ ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
