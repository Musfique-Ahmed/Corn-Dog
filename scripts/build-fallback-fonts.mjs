/**
 * Fetch the third-party font stylesheet and rewrite it.
 *
 * ## What this does
 *
 * The application serves the Latin subsets of its two families from this
 * origin. The third-party sheet is still needed for the other subsets —
 * user-generated content can contain characters outside the Latin range —
 * but it must not declare the Latin faces, because a later-declared
 * `@font-face` with the same family, style, weight and `unicode-range`
 * **overrides** an earlier one, and the third-party sheet is activated
 * after the critical sheet.
 *
 * So the sheet is fetched here, at build time, and the Latin blocks are
 * removed from it. What is written to `client/public/` is a static file on
 * this origin: no DNS lookup, no TLS handshake on a second origin, and it
 * can be preloaded.
 *
 * See `scripts/strip-latin-faces.mjs` for the reasoning about the cascade.
 *
 * ## Why the fetch is allowed to fail
 *
 * The build must not depend on the network. If the fetch fails — no
 * connectivity, Google unreachable, a transient failure — the previously
 * written file is kept if there is one, and the build continues. The
 * failure is reported, because a stale sheet is better than no sheet but
 * not better than a fresh one, and silence would hide it.
 *
 * The sheet is only a fallback for non-Latin characters. The Latin text
 * the application actually renders comes from the local files, so a missing
 * sheet costs correct rendering of nothing and correct rendering of
 * non-Latin user content.
 */

import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { stripLatinFaces } from './strip-latin-faces.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

/**
 * The upstream stylesheet.
 *
 * The URL is the same one `client/index.html` used to link. The `display=swap`
 * parameter matters: without it the browser hides the text until the font
 * arrives, which is a blank page on a slow connection.
 */
export const GOOGLE_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Fraunces:ital,opsz,wght@0,9..144,400;0,9..144,500;0,9..144,600;0,9..144,700;1,9..144,500&display=swap';

/**
 * Where the rewritten sheet is written.
 *
 * `client/public/` is Vite's public directory, so the file is copied into
 * the build output verbatim and served at `/fonts/fallback.css`.
 */
export const FALLBACK_CSS_PATH = resolve(ROOT, 'client/public/fonts/fallback.css');

/**
 * Fetch the upstream sheet.
 *
 * A browser User-Agent is sent because Google Fonts serves a different
 * sheet to unknown agents: without one it returns a sheet with **no subset
 * comments** and only the base subsets, so the Latin blocks cannot be
 * identified and removed. With a modern browser's User-Agent it returns
 * the full sheet, with a `latin` and a `latin-ext` block per face.
 *
 * @param {string} url
 * @param {number} timeoutMs
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<string>}
 */
async function fetchStylesheet(url, timeoutMs, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        /*
         * The sheet is written to a file that every visitor downloads, so
         * it must be the sheet a modern browser would get — not the
         * fallback for an unknown agent.
         */
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/css,*/*;q=0.1',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Declare each face once, over the same weight range as the local Latin file.
 *
 * Upstream repeats one variable file for every weight. A face declared at
 * exactly 700 beats one declared at 400–800, and a browser that picks it does
 * not go back for the letters it lacks: it moves on to the next *family*. So
 * with single weights here, no Latin text was ever drawn in either webfont.
 *
 * @param {string} css
 * @returns {string}
 */
export function mergeWeights(css) {
  const seen = new Set();
  return css.replace(/\/\*[^*]*\*\/\s*@font-face\s*\{[^}]*\}\n?/g, (block) => {
    if (/font-style:\s*italic/.test(block)) return block;
    const range = block.includes('Plus Jakarta Sans') ? '400 800' : '400 700';
    const merged = block.replace(/font-weight:\s*\d+;/, `font-weight: ${range};`);
    if (seen.has(merged)) return '';
    seen.add(merged);
    return merged;
  });
}

/**
 * Rewrite the sheet and write it out.
 *
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, removed: number, kept: number, bytes: number, reason?: string }>}
 */
export async function buildFallbackStylesheet(options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? 15000;

  let upstream;
  try {
    upstream = await fetchStylesheet(GOOGLE_FONTS_URL, timeoutMs, fetchImpl);
  } catch (err) {
    return {
      ok: false,
      removed: 0,
      kept: 0,
      bytes: 0,
      reason: `could not fetch the upstream stylesheet: ${err.message}`,
    };
  }

  const { css: stripped, removed } = stripLatinFaces(upstream);
  const css = mergeWeights(stripped);
  const kept = css.split('@font-face').length - 1;

  if (removed === 0) {
    /*
     * Nothing was removed, which means the upstream sheet did not parse the
     * way this script expects. Writing it unchanged would restore the
     * duplicate download, so the previous file is kept instead and the
     * reason is reported.
     */
    return {
      ok: false,
      removed,
      kept,
      bytes: 0,
      reason:
        'the upstream stylesheet had no recognisable Latin blocks — ' +
        'the previous file was kept',
    };
  }

  mkdirSync(dirname(FALLBACK_CSS_PATH), { recursive: true });
  writeFileSync(FALLBACK_CSS_PATH, css, 'utf8');

  return { ok: true, removed, kept, bytes: Buffer.byteLength(css, 'utf8') };
}

/**
 * Run the step, reporting the outcome.
 *
 * @returns {Promise<void>}
 */
export async function main() {
  const result = await buildFallbackStylesheet();

  if (result.ok) {
    console.log(
      `[build:fonts] fallback stylesheet written — ${result.removed} Latin ` +
        `block(s) removed, ${result.kept} kept, ${result.bytes} bytes`,
    );
    return;
  }

  if (existsSync(FALLBACK_CSS_PATH)) {
    console.warn(
      `[build:fonts] ${result.reason}; keeping the existing ` +
        `${FALLBACK_CSS_PATH}`,
    );
    return;
  }

  console.warn(
    `[build:fonts] ${result.reason}; there is no existing stylesheet to keep. ` +
      'Non-Latin characters will render in the fallback stack.',
  );
}

// Only run when invoked directly, so the step can be imported by tests.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(`[build:fonts] failed: ${err.message}`);
    process.exit(1);
  });
}

export default buildFallbackStylesheet;
