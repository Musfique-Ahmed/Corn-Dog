// One-off probe: compare /analytics/insights against its siblings for both
// range shapes (days window vs explicit from/to) to isolate the 500.
const BASE = process.env.TRUSTCAL_BASE || 'http://127.0.0.1:3060';

const CASES = [
  ['insights', 'days=7'],
  ['insights', 'from=2026-09-25&to=2026-10-01'],
  ['usage', 'days=7'],
  ['usage', 'from=2026-09-25&to=2026-10-01'],
  ['learning-balance', 'days=7'],
  ['learning-balance', 'from=2026-09-25&to=2026-10-01'],
];

(async () => {
  for (const [path, qs] of CASES) {
    try {
      const r = await fetch(`${BASE}/api/analytics/${path}?${qs}`);
      const t = await r.text();
      console.log(`${path}?${qs} -> ${r.status} ${t.slice(0, 160)}`);
    } catch (e) {
      console.log(`${path}?${qs} -> FETCH ERR ${e.message}`);
    }
  }
})();
