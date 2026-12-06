/**
 * Strip the Latin `@font-face` rules out of a Google Fonts stylesheet.
 *
 * ## Why this exists
 *
 * The application serves Plus Jakarta Sans and Fraunces from this origin:
 * the Latin subsets are in `client/public/fonts/`, declared in
 * `client/src/styles/fonts.css`, and preloaded in `client/index.html`.
 *
 * The third-party stylesheet is still linked, because user-generated content
 * — notes, assignments, chat messages — can contain characters outside the
 * Latin range, and those subsets are still served by Google.
 *
 * **The problem is that both stylesheets declare the same faces.**
 *
 * Google's CSS and ours both declare `@font-face` for
 * `font-family: 'Plus Jakarta Sans'`, `font-style: normal`, the same
 * weights, and the *same* `unicode-range`. When two `@font-face` rules
 * match the same family, style, weight and range, the browser uses the
 * **last one declared** — the rule from the sheet that arrived last.
 *
 * The third-party sheet is fetched with `media="print"` and activated by
 * `MEDIA_TOGGLE_SCRIPT` once it has arrived, which is *after* the critical
 * sheet was parsed. So Google's Latin rule wins, and the browser downloads
 * Google's copy of the file — a second 27KB for Plus Jakarta Sans, fetched
 * from a third-party origin, competing with the entry chunk for a throttled
 * mobile link.
 *
 * That is exactly what the measurement showed: the local file arrived at
 * 1708ms and the third-party copy was requested at 2479ms and finished at
 * 3227ms, and the heading's repaint in the third-party face was the
 * largest contentful paint.
 *
 * ## What this does
 *
 * Removes the `@font-face` blocks whose subset comment is `latin`.
 * The remaining blocks — Vietnamese, Latin-Extended, Cyrillic, Greek —
 * cover the ranges the local files do not, and they keep their own
 * `unicode-range`, so a character outside the Latin range still falls
 * through to the third-party face.
 *
 * The Latin ranges are still covered: by the local files.
 *
 * ## Why it is a build step and not a runtime filter
 *
 * The browser cannot be told "ignore the Latin faces in this sheet". The
 * decision of which rule wins is made at parse time by declaration order,
 * and the only way to change it is to change what the sheet contains. So
 * the sheet has to be rewritten before the browser sees it.
 *
 * Fetching the sheet at build time also removes a runtime dependency: the
 * served stylesheet is a static file on this origin, so it costs no DNS
 * lookup and no TLS handshake on a second origin, and it can be preloaded.
 */

/**
 * The subset comment that marks a block as the Latin one.
 *
 * Google's CSS2 API emits exactly `latin` for the basic Latin subset
 * and `latin-ext` for the extended one — the space matters, because
 * `latin-ext` must not be mistaken for `latin`.
 */
const LATIN_COMMENT = 'latin';
const EXTENDED_COMMENT = 'latin-ext';

/**
 * Split a stylesheet into the comment + rule pairs it is made of.
 *
 * @param {string} css
 * @returns {Array<{ comment: string | null, rule: string }>}
 */
function splitRules(css) {
  const blocks = [];
  /*
   * A Google stylesheet is a flat sequence of `@font-face` blocks, each
   * preceded by a subset comment. The rules are matched as
   * whole `@font-face { ... }` spans rather than by brace counting,
   * because the only braces in the sheet are the ones that open and close
   * a rule — the declarations inside never contain a brace.
   */
  const ruleRe = /@font-face\s*\{[^}]*\}/g;
  let match;
  let cursor = 0;

  while ((match = ruleRe.exec(css)) !== null) {
    const before = css.slice(cursor, match.index);
    /*
     * The comment immediately preceding the rule, if there is one. The
     * gap between the previous rule and this one holds the comment.
     */
    const commentMatch = /\/\*\s*([^*]*?)\s*\*\/\s*$/.exec(before);
    blocks.push({
      comment: commentMatch ? commentMatch[1].trim() : null,
      rule: match[0],
    });
    cursor = match.index + match[0].length;
  }

  return blocks;
}

/**
 * Remove the Latin blocks from a Google Fonts stylesheet.
 *
 * @param {string} css
 * @returns {{ css: string, removed: number, kept: number }}
 */
export function stripLatinFaces(css) {
  const blocks = splitRules(css);
  const kept = [];

  for (const block of blocks) {
    const subset = block.comment;
    /*
     * Only the exact `latin` subset is removed. `latin-ext` is a different
     * subset with a different range, and it is kept — the local files do
     * not cover it.
     */
    if (subset === LATIN_COMMENT) continue;
    if (subset && subset.startsWith(EXTENDED_COMMENT)) {
      kept.push(block.rule);
      continue;
    }
    kept.push(block.rule);
  }

  const removed = blocks.length - kept.length;

  /*
   * The rewritten sheet keeps the subset comments, because they are the
   * only thing that documents which range each rule covers. A sheet with
   * no comments is unreviewable and impossible to diff against the
   * upstream one.
   */
  const rebuilt = kept
    .map((rule, index) => {
      const comment = blocks.find((b) => b.rule === rule)?.comment;
      return comment ? `/* ${comment} */\n${rule}` : rule;
    })
    .join('\n');

  return { css: rebuilt, removed, kept: kept.length };
}

export default stripLatinFaces;
