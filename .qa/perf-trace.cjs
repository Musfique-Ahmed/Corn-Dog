/**
 * Mobile Lighthouse trace for TrustCal.
 *
 * Runs Lighthouse (mobile emulation, simulated throttling) against the local
 * production server and prints the Core Web Vitals alongside the diagnostics
 * that explain a failing metric.
 *
 * Usage: node .qa/perf-trace.cjs [--routes=hash1,hash2] [--out=dir]
 */
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.PERF_BASE || 'http://127.0.0.1:3060/';

const args = process.argv.slice(2);
const getArg = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};

const ROUTES = getArg('routes', '#/practice,#/profile,#/resources')
  .split(',')
  .map((r) => r.trim())
  .filter(Boolean);
const OUT_DIR = path.resolve(__dirname, getArg('out', 'perf-trace'));
fs.mkdirSync(OUT_DIR, { recursive: true });

// Lighthouse score thresholds per Core Web Vitals "good" band.
const CWV = {
  lcp: { good: 2500, label: 'LCP' },
  cls: { good: 0.1, label: 'CLS' },
  inp: { good: 200, label: 'INP' },
  fcp: { good: 1800, label: 'FCP' },
  ttfb: { good: 800, label: 'TTFB' },
  si: { good: 3400, label: 'Speed Index' },
};

function lighthouseFor(url) {
  const raw = execFileSync(
    'node',
    [
      path.resolve(__dirname, '..', 'node_modules', 'lighthouse', 'cli', 'index.js'),
      url,
      '--output=json',
      '--output-path=stdout',
      '--chrome-path=' + CHROME,
      '--chrome-flags=--headless=new --no-sandbox --disable-dev-shm-usage',
      '--preset=perf',
      '--quiet',
    ],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  return JSON.parse(raw);
}

function audit(lhr, id) {
  return lhr.audits[id];
}

function num(lhr, id) {
  const a = audit(lhr, id);
  return a && typeof a.numericValue === 'number' ? a.numericValue : null;
}

function score(lhr, id) {
  const a = audit(lhr, id);
  return a && typeof a.score === 'number' ? a.score : null;
}

/**
 * Lighthouse 13 exposes the Core Web Vitals through "insight" audits
 * rather than the legacy numeric audits (`largest-contentful-paint`,
 * `cumulative-layout-shift`, `interaction-to-next-paint`). The legacy IDs
 * still exist but carry no `numericValue`, so a harness that reads them
 * reports "n/a" for every metric.
 *
 * The insights are read in two shapes:
 *
 * - `lcp-breakdown-insight` — a list whose first item is a table of
 *   subparts; the LCP is the sum of the subpart durations.
 * - `cls-culprits-insight` — a list of tables naming the elements that
 *   shifted.
 */
function lcpFromInsight(lhr) {
  const a = audit(lhr, 'lcp-breakdown-insight');
  if (!a || !a.details) return null;
  for (const item of a.details.items || []) {
    if (item.type === 'table' && Array.isArray(item.items)) {
      const total = item.items.reduce((sum, row) => sum + (row.duration || 0), 0);
      if (total > 0) return total;
    }
  }
  return null;
}

function clsFromInsight(lhr) {
  const legacy = num(lhr, 'cumulative-layout-shift');
  if (legacy !== null) return legacy;
  const a = audit(lhr, 'cls-culprits-insight');
  if (!a || !a.details) return null;
  let max = 0;
  for (const item of a.details.items || []) {
    if (item.type === 'table' && Array.isArray(item.items)) {
      for (const row of item.items) {
        if (typeof row.score === 'number') max = Math.max(max, row.score);
        if (typeof row.impact === 'number') max = Math.max(max, row.impact);
      }
    }
  }
  return max || null;
}

function inpFromInsight(lhr) {
  const legacy = num(lhr, 'interaction-to-next-paint');
  if (legacy !== null) return legacy;
  const a = audit(lhr, 'inp-breakdown-insight');
  if (!a || !a.details) return null;
  for (const item of a.details.items || []) {
    if (item.type === 'table' && Array.isArray(item.items)) {
      const total = item.items.reduce((sum, row) => sum + (row.duration || 0), 0);
      if (total > 0) return total;
    }
  }
  return null;
}

const results = [];

for (const route of ROUTES) {
  const url = BASE + route;
  process.stdout.write(`\n=== ${route} ===\n`);
  let lhr;
  try {
    lhr = lighthouseFor(url);
  } catch (err) {
    console.error(`FAILED ${route}: ${err.message}`);
    results.push({ route, error: err.message });
    continue;
  }

  const file = path.join(OUT_DIR, route.replace(/[^\w]+/g, '_') + '.json');
  fs.writeFileSync(file, JSON.stringify(lhr, null, 2));

  const row = { route, url };
  for (const [key, meta] of Object.entries(CWV)) {
    let value = num(lhr, key);
    if (value === null) {
      if (key === 'lcp') value = lcpFromInsight(lhr);
      else if (key === 'cls') value = clsFromInsight(lhr);
      else if (key === 'inp') value = inpFromInsight(lhr);
    }
    row[key] = { value, good: meta.good, pass: value !== null && value <= meta.good };
  }

  console.log(
    `${'metric'.padEnd(14)}${'value'.padEnd(14)}${'good<='.padEnd(12)}status`,
  );
  for (const [key, meta] of Object.entries(CWV)) {
    const { value, pass } = row[key];
    console.log(
      `${meta.label.padEnd(14)}${(value === null ? 'n/a' : value.toFixed(1)).padEnd(14)}${String(meta.good).padEnd(12)}${
        pass ? 'PASS' : value === null ? 'N/A' : 'FAIL'
      }`,
    );
  }

  // Extra diagnostics that explain a failing metric.
  const diags = [
    'first-contentful-paint',
    'largest-contentful-paint-element',
    'layout-shift-elements',
    'interactive',
    'speed-index',
    'total-blocking-time',
    'server-response-time',
    'render-blocking-resources',
    'unused-javascript',
    'unused-css-rules',
    'mainthread-work-breakdown',
    'bootup-time',
    'network-requests',
    'resource-summary',
    'long-tasks',
    'third-party-summary',
    'font-display',
    'uses-rel-preconnect',
    'uses-long-cache-ttl',
    'total-byte-weight',
    'dom-size',
    'critical-request-chains',
    'lcp-lazy-loaded',
    'non-composited-animations',
    'forced-reflow-insight',
    'cls-culprits-insight',
    'image-delivery-insight',
  ];
  const detail = {};
  for (const id of diags) {
    const a = audit(lhr, id);
    if (!a) continue;
    if (a.score !== null && a.score !== undefined && a.score >= 1) continue;
    detail[id] = {
      score: a.score,
      display: a.displayValue,
      details: a.details,
    };
  }
  row.diagnostics = detail;
  results.push(row);

  console.log(`\n-- perf opportunities (score < 1) --`);
  for (const [id, a] of Object.entries(lhr.audits)) {
    if (a.score !== null && a.score !== undefined && a.score < 1 && a.scoreDisplayMode !== 'notApplicable') {
      if (a.details && a.details.type === 'opportunity' && a.details.overallSavingsMs < 50) continue;
      console.log(`  ${id}: score=${a.score} ${a.displayValue || ''}`);
    }
  }
}

fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(results, null, 2));
console.log(`\nReports written to ${OUT_DIR}`);
