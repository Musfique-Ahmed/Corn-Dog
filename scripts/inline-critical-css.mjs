/**
 * Inline the critical stylesheet into the document head and defer the rest.
 *
 * ## What this does
 *
 * A `<link rel="stylesheet">` is **render-blocking**: the browser will not
 * paint until the sheet has been fetched and parsed. The full stylesheet was
 * 114KB, and on a throttled mobile connection that blocked the first paint
 * for ~1.6s.
 *
 * This plugin rewrites the built HTML so that:
 *
 * 1. The contents of `critical.css` are inlined into a `<style>` in the
 *    head. It is available the moment the document parses, with no extra
 *    request.
 * 2. The full stylesheet's `<link>` is turned into a non-render-blocking
 *    load, so it downloads in parallel and applies when it arrives.
 *
 * The full sheet is still linked and still applied — nothing is dropped.
 * The critical sheet only makes the first paint earlier.
 *
 * ## Why the link is not simply removed
 *
 * Removing it would leave the page unstyled once the inlined critical rules
 * ran out. The deferred link is what eventually styles every component.
 *
 * ## Why the link is not `rel="preload"`
 *
 * `preload` fetches with high priority but still blocks rendering. The
 * `media="print"` → `onload` swap is the standard pattern that makes a
 * stylesheet genuinely non-blocking: the browser fetches it at low priority
 * without waiting for it to paint.
 *
 * ## Why there is no inline `onload` attribute here
 *
 * The textbook pattern pairs `media="print"` with
 * `onload="this.media='all'"`. That is an **inline event handler**, and this
 * application serves a Content-Security-Policy with `script-src 'self'` —
 * no `'unsafe-inline'`. The browser refuses to run the handler, so `media`
 * stays `"print"` and the stylesheet is **never applied**.
 *
 * The result is a page with no application CSS: headings at the browser
 * default 32px, no grid, no theme. It is silent — no console error — and it
 * is invisible to any check that reads the HTML rather than the rendered
 * document, because the markup is exactly what the pattern asks for.
 *
 * So the swap is done by a small inline script that the server stamps with
 * the response's nonce. See `scripts/document-scripts.mjs`.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { MEDIA_TOGGLE_SCRIPT } from './document-scripts.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CRITICAL_CSS_PATH = resolve(ROOT, 'client/src/styles/critical.css');

/**
 * @param {import('vite').Plugin} [options]
 * @returns {import('vite').Plugin}
 */
export function inlineCriticalCss(options = {}) {
  const criticalPath = options.criticalPath || CRITICAL_CSS_PATH;

  return {
    name: 'trustcal:inline-critical-css',
    enforce: 'post',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        if (!existsSync(criticalPath)) {
          this.warn(
            `inline-critical-css: ${criticalPath} not found — the document will ` +
              'keep its render-blocking stylesheet. Run `node scripts/gen-critical-css.cjs`.',
          );
          return html;
        }

        const criticalCssSource = readFileSync(criticalPath, 'utf8').trim();
        if (!criticalCssSource) {
          this.warn('inline-critical-css: critical.css is empty — skipping inline.');
          return html;
        }

        /*
         * The comments are stripped before the sheet is inlined.
         *
         * The generated sheet carries the reasoning for every rule it
         * holds — why the bottom navigation is critical, what the
         * mobile-hide lock does, which selectors were measured and what
         * they measured. That reasoning belongs in the source file, and
         * it belongs in the repository, where the next person can read
         * it. It does not belong in the bytes every visitor downloads:
         * the comments were half the sheet.
         *
         * A comment has no effect on how a stylesheet renders, so
         * removing them cannot change a single pixel. It removes about
         * 14KB from a 39KB document — the document has to arrive before
         * the browser can start painting, so its size is time.
         *
         * The source file keeps its comments. Only the copy that is
         * inlined is stripped, so the drift check still compares the
         * sheet against its documented source.
         */
        const criticalCss = criticalCssSource
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim();

        /*
         * Find the stylesheet link Vite emitted for the entry CSS chunk.
         *
         * The HTML template carries an explanatory comment that *mentions*
         * `<link rel="stylesheet">` and `<style id="critical-css">` in prose.
         * A plain regex over the whole document matches those mentions
         * first — inside the comment — and the critical `<style>` tag then
         * gets inserted **inside the comment**, where it is inert. The page
         * renders with the deferred stylesheet's rules alone, which is
         * exactly the layout the critical sheet exists to prevent.
         *
         * So the comments have to be masked out first. Every `<!-- ... -->`
         * span is replaced with spaces of the same length, the real work
         * happens on the masked document, and the comments are restored
         * afterwards. Spaces keep every offset valid.
         */
        const comments = [];
        let masked = html.replace(/<!--[\s\S]*?-->/g, (m) => {
          comments.push(m);
          return ' '.repeat(m.length);
        });

        // Vite emits it as `<link rel="stylesheet" crossorigin href="/assets/...">`.
        const linkRe =
          /<link\s+rel="stylesheet"([^>]*?)href="([^"]+)"([^>]*?)\/?>/gi;
        let match;
        let replaced = false;

        while ((match = linkRe.exec(masked)) !== null) {
          const [full, before, href, after] = match;
          /*
           * Only the entry stylesheet is deferred.
           *
           * The sheet to defer is the one Vite built, which is always
           * served from `/assets/`. Matching on "any `.css` link" is
           * wrong: the document also links a stylesheet of its own —
           * `/fonts/fallback.css`, the font fallback sheet — and that one
           * appears *earlier* in the head.
           *
           * When this loop deferred the first `.css` link it found, it
           * deferred the fallback sheet and left the **app stylesheet**
           * render-blocking. Lighthouse then reported the app stylesheet
           * as a render-blocking resource costing 885ms, and the first
           * contentful paint went from 1.9s to 2.8s — a regression that
           * looked like a font problem and was a link-selection problem.
           *
           * The app sheet is the one under `/assets/`, and it is the only
           * one this plugin has any business touching: the critical rules
           * are extracted from the same source tree and are meant to be a
           * subset of it.
           */
          if (!/^\/assets\/.*\.css(\?.*)?$/.test(href)) continue;

          /*
           * `media="print"` makes the fetch non-blocking. An inline
           * `onload` attribute cannot be used to switch it back on: it is
           * an inline event handler, and the Content-Security-Policy
           * permits inline script only with a per-response nonce, so the
           * handler would be blocked and the sheet would never apply.
           * The inline toggle below does the switch instead.
           */
          const deferred = [
            `<link rel="stylesheet"${before}href="${href}"${after}`,
            'media="print"',
            '/>',
            '<noscript>',
            `<link rel="stylesheet"${before}href="${href}"${after}/>`,
            '</noscript>',
          ].join(' ');

          /*
           * The toggle comes immediately after the deferred link, so that it
           * finds the link in the DOM as it parses. It is inline rather than
           * an external file because a classic `<script src>` in the head is
           * parser-blocking — Lighthouse measured the external version at
           * 736ms of wasted time, which would have cost more than the
           * deferred stylesheet ever saved.
           *
           * `nonce="__CSP_NONCE__"` is a placeholder. The server replaces it
           * with the response's nonce, because the Content-Security-Policy
           * permits inline script only when it carries that nonce.
           */
          const toggle = [
            '<script nonce="__CSP_NONCE__" id="trustcal:media-toggle">',
            MEDIA_TOGGLE_SCRIPT,
            '</script>',
          ].join('');

          masked = masked.replace(full, deferred + ' ' + toggle);
          replaced = true;
          break;
        }

        if (!replaced) {
          this.warn(
            'inline-critical-css: no entry stylesheet link found in the built HTML — ' +
              'the document keeps its render-blocking stylesheet.',
          );
          return html;
        }

        const inlineTag = `<style id="critical-css">${criticalCss}</style>`;
        /*
         * Where the critical rules go.
         *
         * The critical rules are the *first* sheet the document applies, so
         * the earliest correct position is the best one: they must precede
         * the deferred app stylesheet (otherwise the full sheet would win
         * the cascade and override them the moment it arrived) and they must
         * precede the module script (which Vite emits into the head, and
         * whose execution begins the app's own work — the sooner the
         * critical geometry is in place, the sooner the first paint has the
         * right layout to paint).
         *
         * So the anchor is the top of the head, before any `<script>` or
         * `<link>`. If the head cannot be located the rules fall back to
         * just before the deferred app stylesheet, which at least keeps the
         * cascade order right.
         */
        const headOpen = masked.search(/<head[^>]*>/i);
        if (headOpen >= 0) {
          const at = masked.indexOf('>', headOpen) + 1;
          masked = masked.slice(0, at) + '\n' + inlineTag + masked.slice(at);
        } else {
          const appLinkRe =
            /<link[^>]*href="\/assets\/[^"]*\.css"[^>]*media="print"[^>]*>/i;
          const appLink = masked.match(appLinkRe);
          const insertBefore = appLink
            ? appLink.index
            : masked.indexOf('<link rel="stylesheet"');
          if (insertBefore < 0) {
            masked = masked.replace('</head>', `${inlineTag}\n</head>`);
          } else {
            masked =
              masked.slice(0, insertBefore) + inlineTag + '\n' + masked.slice(insertBefore);
          }
        }

        // Restore the comments, in order.
        let ci = 0;
        return masked.replace(/<!--[\s\S]*?-->/g, () => comments[ci++] ?? '');
      },
    },
  };
}

export default inlineCriticalCss;
