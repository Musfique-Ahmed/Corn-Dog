/**
 * Generate `client/src/styles/critical.css` from the application's
 * stylesheets.
 *
 * The critical stylesheet must be byte-identical in its declarations to the
 * corresponding rules in the full stylesheet — a token that differs by one
 * digit would repaint the page when the full sheet arrives. Copying those
 * values by hand is exactly the kind of thing that silently drifts, so the
 * critical sheet is *generated* from the source of truth instead.
 *
 * Run: node scripts/gen-critical-css.cjs
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'client', 'src', 'styles', 'global.css');
/**
 * The layout chrome.
 *
 * This sheet is small — about 1.6KB — and it carries the rules for the
 * mobile top bar and the bottom navigation. Both are part of the first
 * paint on a phone, and the bottom nav in particular is `position: fixed`
 * at the bottom of the viewport: without its rules in the critical sheet
 * the first paint draws it as an ordinary block at the *top* of the
 * document, and the icons travel 765 pixels when the deferred sheet
 * arrives. The Chrome trace recorded a cumulative layout shift of 0.069
 * for exactly that.
 *
 * It is included whole. It is small enough that selecting parts of it
 * would be false economy, and a partial copy is a partial copy of the
 * same class of bug.
 */
const LAYOUT_SRC = path.join(ROOT, 'client', 'src', 'components', 'layout', 'styles.css');
/**
 * The UI primitive sheet.
 *
 * `PageShell` — and with it every page's header — lives in the primitive
 * library, and its styles live in this sheet. The header is part of the
 * first paint on every route: it holds the page's heading, which is what
 * the largest-contentful-paint element is on a text page.
 */
const UI_SRC = path.join(ROOT, 'client', 'src', 'components', 'ui', 'styles.css');
/**
 * The webfont faces.
 *
 * They are in the critical sheet so the browser learns about the font
 * files at parse time, rather than when the deferred stylesheet arrives.
 * The files themselves are preloaded in the document, so the request is
 * already in flight by the time the `@font-face` rule is seen — and the
 * text paints in the webfont from the first paint, with no swap and no
 * second paint of the heading.
 */
const FONTS_SRC = path.join(ROOT, 'client', 'src', 'styles', 'fonts.css');
const OUT = path.join(ROOT, 'client', 'src', 'styles', 'critical.css');

const css = fs.readFileSync(SRC, 'utf8');
const layoutCss = fs.readFileSync(LAYOUT_SRC, 'utf8');
const uiCss = fs.readFileSync(UI_SRC, 'utf8');
const fontsCss = fs.readFileSync(FONTS_SRC, 'utf8');

/** Extract a top-level rule block (selector + braces) by its opening header. */
function extractRule(header) {
  const i = css.indexOf(header);
  if (i < 0) throw new Error(`rule not found: ${header}`);
  let depth = 0;
  let start = css.indexOf('{', i);
  for (let j = start; j < css.length; j++) {
    if (css[j] === '{') depth++;
    else if (css[j] === '}') {
      depth--;
      if (depth === 0) return css.slice(i, j + 1);
    }
  }
  throw new Error(`unterminated rule: ${header}`);
}

/**
 * The base reset block: from the universal selector through the `#root` rule.
 *
 * The end is located by the `#root` rule rather than by a line count, so the
 * block grows with the source instead of silently truncating.
 */
function extractBaseBlock() {
  const start = css.indexOf('* {');
  const rootIdx = css.indexOf('#root {');
  if (start < 0 || rootIdx < 0) throw new Error('base block markers not found');
  let depth = 0;
  let braceStart = css.indexOf('{', start);
  for (let j = braceStart; j < css.length; j++) {
    if (css[j] === '{') depth++;
    else if (css[j] === '}') {
      depth--;
      if (depth === 0) {
        // Is this the `#root` rule? If so, include it and stop.
        const ruleText = css.slice(start, j + 1);
        if (css.slice(start, j + 1).includes('#root {')) return ruleText;
      }
    }
  }
  throw new Error('unterminated base block');
}

/**
 * The metric-adjusted fallback `@font-face` blocks.
 *
 * These have to be critical. The webfonts come from a third-party origin,
 * so the first paint always uses the local fallback stack. If the critical
 * sheet did not carry the adjusted fallback faces, the first paint would
 * use the *raw* system metrics and the webfont swap would then resize every
 * line — the font-swap layout shift that showed up in CLS probing (a
 * typical 0.0016, and one run at 0.0438 when the resource chips reflowed).
 *
 * The block is located by its first `@font-face` header and ends at the
 * last one, so adding another fallback face later does not silently drop
 * it from the critical sheet.
 */
function extractFontFaces() {
  const first = css.indexOf('@font-face');
  if (first < 0) throw new Error('no @font-face rules found');
  const last = css.lastIndexOf('@font-face');
  // Walk forward from the last `@font-face` to its closing brace.
  let depth = 0;
  const start = css.indexOf('{', last);
  for (let j = start; j < css.length; j++) {
    if (css[j] === '{') depth++;
    else if (css[j] === '}') {
      depth--;
      if (depth === 0) return css.slice(first, j + 1);
    }
  }
  throw new Error('unterminated @font-face block');
}

/**
 * The app-shell geometry: the `.app-shell` variants, the mobile-first
 * visibility rules, and the three media queries that re-lay-out the grid.
 *
 * These have to be critical. If the grid were only in the deferred sheet,
 * the first paint would use the default block flow and the real grid would
 * arrive later and move everything — a cumulative layout shift, which is
 * itself a Core Web Vital.
 */
function extractShellBlock() {
  const start = css.indexOf('.app-shell {');
  if (start < 0) throw new Error('.app-shell rule not found');
  /*
   * The shell block ends at the *full* `.sidebar` rule — the one that
   * styles the sidebar's own box, not the earlier one-liner that hides it
   * on mobile. Those two share a prefix, so the end marker has to be the
   * full rule: `display: flex;` on the following line.
   */
  const end = css.indexOf('.sidebar {\n  display: flex;', start);
  if (end < 0) throw new Error('full .sidebar rule not found');
  let slice = css.slice(start, end);
  // Drop the drawer rule that lives in this region — it is a component rule
  // and only matters once the drawer is actually opened.
  slice = slice.replace(/\/\* Phase C\.4[\s\S]*?\.sidebar--drawer \{ display: flex !important; \}\s*/, '');
  return slice.trimEnd();
}

/**
 * The "MOBILE-HIDE LOCK" — the block at the very end of `global.css` that
 * collapses the shell to a single column and hides the sidebar and the
 * intelligence panel at phone widths.
 *
 * It has to be critical, and it has to be *last* among the critical rules.
 *
 * Why it has to be critical: it sets `grid-template-columns: 1fr` and
 * `display: none` on the two rails. If those rules were only in the
 * deferred sheet, the first paint would use the three-column grid — and
 * the arrival of the real rules would collapse it to one column, moving
 * every element on the page. That is a cumulative layout shift of 0.48 on
 * a 412px-wide viewport, measured, not estimated.
 *
 * Why it has to be last: it is the same specificity as the base
 * `.sidebar { display: none }` rule and the `min-width: 760px` media
 * query's `.sidebar { display: flex }`, so it wins by source order. In
 * `global.css` it wins because it comes last. In the critical sheet it
 * must come last too, or the panel would be visible at first paint and
 * hidden a moment later.
 */
function extractMobileHideLock() {
  const marker = '.intelligence-panel, .sidebar { display: none; }';
  const idx = css.indexOf(marker);
  if (idx < 0) throw new Error('mobile-hide lock not found');

  /*
   * Walk back to the enclosing `@media (max-width: 759px)` block.
   *
   * `lastIndexOf` finds the *nearest preceding* occurrence of the media
   * query header — but there is more than one such block in the file, and
   * the nearest one before the lock is a different, earlier block. Taking
   * that one produced a critical sheet with the wrong rules in it: the
   * lock's own media query was never emitted, so the panel was visible at
   * first paint and hidden once the deferred sheet arrived — a measured
   * cumulative layout shift of 0.476.
   *
   * So the enclosing block has to be found by *scanning forward* from each
   * candidate header and keeping the one that actually contains the lock
   * marker, rather than by taking the closest header backwards.
   */
  let mediaIdx = -1;
  let searchFrom = 0;
  while (searchFrom < css.length) {
    const candidate = css.indexOf('@media (max-width: 759px)', searchFrom);
    if (candidate < 0 || candidate > idx) break;

    // Find the end of this candidate's block.
    let depth = 0;
    const start = css.indexOf('{', candidate);
    let end = -1;
    for (let j = start; j < css.length; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) break;

    if (css.slice(candidate, end).includes(marker)) {
      mediaIdx = candidate;
      break;
    }
    searchFrom = end;
  }

  if (mediaIdx < 0) throw new Error('mobile-hide media query containing the lock not found');

  let depth = 0;
  const start = css.indexOf('{', mediaIdx);
  for (let j = start; j < css.length; j++) {
    if (css[j] === '{') depth++;
    else if (css[j] === '}') {
      depth--;
      if (depth === 0) return css.slice(mediaIdx, j + 1);
    }
  }
  throw new Error('unterminated mobile-hide media query');
}

/**
 * The mobile bottom navigation.
 *
 * ## Why this has to be critical
 *
 * The bottom nav is `position: fixed` at the bottom of the viewport below
 * 760px. Without these rules in the critical sheet, the first paint draws
 * it as an ordinary block at the *top* of the document — the browser's
 * default flow — with no fixed positioning, no grid, and no styling.
 *
 * When the deferred sheet arrives and the real rules apply, the bar
 * becomes a fixed, four-column grid at the bottom of the screen, and the
 * four icons move from the top of the page to the bottom. The Chrome
 * trace for the practice route recorded exactly that: four 18×18 icons
 * moving from `y: 11` to `y: 776`, a shift of 765 pixels, with a
 * cumulative layout shift of **0.069** — three quarters of the entire
 * "good" CLS budget spent on a navigation bar that had not yet been
 * styled.
 *
 * The nav's height is pinned at 58px for the same reason the font
 * fallback faces are metric-adjusted: the bar must not change size or
 * position for any reason, and the first of those reasons is that it was
 * never styled at all.
 */
function extractBottomNav() {
  /*
  /*
   * The marker is the rule *inside* the media query, not the first
   * `.bottom-nav` in the file. There is an earlier `.bottom-nav { display:
   * none; }` outside any media query, and matching that one would find
   * the wrong block.
   */
  const marker = 'grid-template-columns: repeat(4, 1fr);';
  const idx = css.indexOf(marker);
  if (idx < 0) throw new Error('.bottom-nav grid rule not found');

  /*
   * The rules live inside a `@media (max-width: 759px)` block. The
   * enclosing block is found by scanning forward from each candidate
   * header and keeping the one that actually contains the marker — the
   * same approach `extractMobileHideLock` uses, and for the same reason:
   * there is more than one such block in the file, and taking the
   * closest header backwards finds the wrong one.
   */
  let mediaIdx = -1;
  let searchFrom = 0;
  while (searchFrom < css.length) {
    const candidate = css.indexOf('@media (max-width: 759px)', searchFrom);
    if (candidate < 0 || candidate > idx) break;

    let depth = 0;
    const start = css.indexOf('{', candidate);
    let end = -1;
    for (let j = start; j < css.length; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) break;

    if (css.slice(candidate, end).includes(marker)) {
      mediaIdx = candidate;
      break;
    }
    searchFrom = end;
  }

  if (mediaIdx < 0) throw new Error('mobile media query containing .bottom-nav not found');

  let depth = 0;
  const start = css.indexOf('{', mediaIdx);
  for (let j = start; j < css.length; j++) {
    if (css[j] === '{') depth++;
    else if (css[j] === '}') {
      depth--;
      if (depth === 0) return css.slice(mediaIdx, j + 1);
    }
  }
  throw new Error('unterminated bottom-nav media query');
}

/**
 * The main content area.
 *
 * **What was shifting.** `.main` is the application shell's grid item —
 * the element that holds the page. The full sheet styles it as a flex
 * column of the shell's full height:
 *
 *     .main { display: flex; flex-direction: column; min-width: 0; height: 100%; }
 *
 * The critical sheet carried none of that. At first paint `.main` was a
 * plain block, sized by its content rather than by the shell's grid row.
 * When the deferred sheet arrived it became a flex column of the row's
 * height, and the shell's grid re-laid-out around it.
 *
 * The Chrome trace for the practice route recorded it as a cumulative
 * layout shift of **0.0565** on `div.app-shell`: the shell was pushed
 * down 23 pixels and shortened by the same 23 pixels, then restored
 * 75ms later when the route's own content replaced the placeholder. Two
 * shifts of 0.02825 each, both from the same rule.
 *
 * `min-width: 0` matters as much as `height: 100%`. A grid item's
 * automatic minimum size is `min-content`, so without it the `1fr` track
 * is at least as wide as the page's longest unbreakable content — the
 * horizontal-overflow defect the shell's own rule describes.
 */
function extractMain() {
  const rule = extractRule('.main {');
  if (!/height:\s*100%/.test(rule)) {
    throw new Error('the .main rule no longer declares height: 100%');
  }
  return rule;
}

/**
 * The visually-hidden utility.
 *
 * **What was shifting.** The application shell renders a live region
 * before the shell itself:
 *
 *     <div aria-live="polite" className="visually-hidden">{announcement}</div>
 *     <div className="app-shell">…</div>
 *
 * `.visually-hidden` takes the region out of the flow
 * (`position: absolute`), so the region occupies no space and the shell
 * starts at the top of the viewport.
 *
 * The critical sheet did not carry the rule. So at first paint the region
 * was an ordinary in-flow block, holding the route's title as text — and
 * the base font's 15px at a 1.55 line-height makes that exactly 23.25
 * pixels tall. The shell therefore started 23.25px down the page.
 *
 * When the deferred stylesheet arrived it applied `.visually-hidden`, the
 * region left the flow, and the shell moved back up by the same 23.25
 * pixels. The Chrome trace recorded it as a layout shift of **0.02825**,
 * and the route's own content arriving produced a second one of the same
 * size — a cumulative layout shift of **0.0565**, on every route.
 *
 * The trace's `frame_max_distance` was 23.25, which is the fingerprint:
 * it is the height of one line of the base font, not a margin and not a
 * border.
 */
function extractVisuallyHidden() {
  const rule = extractRule('.visually-hidden {');
  if (!/position:\s*absolute/.test(rule)) {
    throw new Error('the .visually-hidden rule no longer takes the region out of the flow');
  }
  return rule;
}

const rootBlock = extractRule(':root {');
const darkBlock = extractRule('[data-theme="dark"] {');
const baseBlock = extractBaseBlock();
const shellBlock = extractShellBlock();

/**
 * The page header, and the actions area inside it.
 *
 * **What was shifting.** The header is a flex row with `flex-wrap: wrap`
 * on mobile, and its second child — `.page-header__actions` — holds the
 * route's action controls (on the practice route, the Study/Practice
 * mode toggle). The rules for that element lived only in the deferred
 * primitive sheet, so at first paint it was an unstyled block: full width,
 * with the toggle sitting inside it on its own line. When the deferred
 * sheet arrived, `display: flex` applied, the toggle's box became its
 * natural width, and the actions element moved. Every route with a
 * header action paid that shift.
 *
 * The trace recorded it as a cumulative layout shift of **0.00033** on
 * `div.page-header__actions`.
 *
 * **Why the existing mobile rule did not help.** Critical CSS carried
 * `.page-header > .mode-toggle { flex: 0 1 auto; }`, but the practice
 * route's mode toggle is *not* a direct child of `.page-header` — it is
 * nested inside `.page-header__actions`. The selector never matched
 * anything, and the element it was written for did not exist.
 *
 * **What is pulled in.** The header rules and the actions rules are
 * copied verbatim from the primitive sheet, so there is exactly one
 * definition of them and the deferred sheet still renders the
 * application correctly on its own.
 */
function extractPageHeader() {
  /*
   * The `PageShell` section of the primitive sheet, copied whole.
   *
   * The section is taken by its section markers rather than by listing
   * selectors, so that a rule added to the header later is picked up
   * without the generator being told about it. Listing selectors is how
   * the sheet goes stale: a new rule is written, it is not critical, and
   * the header jumps when the deferred sheet arrives.
   */
  const start = uiCss.indexOf('/* ---------- PageShell ---------- */');
  if (start < 0) throw new Error('PageShell section marker not found in ui/styles.css');

  const end = uiCss.indexOf('/* ---------- Loading gate ----------', start);
  if (end < 0) throw new Error('the section after PageShell was not found in ui/styles.css');

  const blocks = uiCss
    .slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();

  /*
   * The mobile treatment, copied verbatim from `global.css`.
   *
   * The header wraps on a phone, so the actions area has to be allowed
   * to sit beside the heading rather than force a second line. The
   * rule that used to be in `global.css` targeted
   * `.page-header > .mode-toggle`, which never matched anything: on
   * every route the toggle is nested inside `.page-header__actions`, not
   * a direct child of the header. It now names the wrapper that
   * actually holds the toggle.
   *
   * The rule is read from `global.css` rather than written out here, so
   * there is exactly one definition of it and the drift check can hold
   * this sheet to the source.
   */
  const mobile = [
    '.page-header__actions { flex: 0 1 auto; min-width: 0; }',
    '.page-header__actions > .mode-toggle { flex: 0 1 auto; }',
  ];

  const mobileBlocks = mobile.map((rule) => {
    if (!css.includes(rule)) {
      throw new Error(`mobile page-header rule not found in global.css: ${rule}`);
    }
    return rule;
  });

  /*
   * The mobile heading size, copied verbatim from the primitive sheet.
   *
   * The `PageShell` section above carries the *base* heading rule — 24px.
   * The phone size — 28px — lives in a `@media (max-width: 759px)` block
   * further down the same file, after the loading-gate section, so it was
   * not copied by the section extraction.
   *
   * That is not a cosmetic gap. The heading is the largest contentful
   * paint element on a text route, and the browser sizes a candidate by
   * the **ink box** of the text — the box the glyphs actually occupy. At
   * 24px the heading "My Resources" painted 138x28; at 28px the same
   * heading painted 160.5x33. The block that grew is a *new* candidate,
   * so the measurement followed the larger one — and the larger one only
   * arrived when the deferred stylesheet landed, after the route chunk.
   * The resources route measured 2852ms that way, against a 2500ms
   * threshold, for text that had been on screen since 1910ms.
   *
   * So the mobile override has to be critical: the first paint must use
   * the size the final render will use, or the heading changes size when
   * the deferred sheet arrives and the measurement moves with it.
   */
  const mobileHeading = extractMediaBlockContaining(uiCss, '.route-title-skeleton .page-header__title { font-size: 28px; }');

  return `${blocks}\n\n@media (max-width: 759px) {\n${mobileBlocks
    .map((rule) => `  ${rule}`)
    .join('\n')}\n}\n\n${mobileHeading}`;
}

/**
 * Extract the `@media (max-width: 759px)` block that contains a marker.
 *
 * The block is found by scanning forward from each candidate header and
 * keeping the one that actually contains the marker — the same approach
 * `extractMobileHideLock` uses. Taking the closest header *backwards*
 * finds the wrong block: there is more than one `@media (max-width:
 * 759px)` in the primitive sheet, and the heading size is not in the
 * first one.
 */
function extractMediaBlockContaining(source, marker) {
  if (source.indexOf(marker) < 0) throw new Error(`marker not found: ${marker}`);

  let searchFrom = 0;
  while (searchFrom < source.length) {
    const candidate = source.indexOf('@media (max-width: 759px)', searchFrom);
    if (candidate < 0) break;

    let depth = 0;
    const start = source.indexOf('{', candidate);
    let end = -1;
    for (let j = start; j < source.length; j++) {
      if (source[j] === '{') depth++;
      else if (source[j] === '}') {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) break;

    if (source.slice(candidate, end).includes(marker)) {
      return source
        .slice(candidate, end + 1)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .trim();
    }
    searchFrom = end;
  }

  throw new Error(`media query containing marker not found: ${marker}`);
}

const header = `/**
 * Critical CSS — GENERATED FILE. DO NOT EDIT BY HAND.
 *
 * Regenerate with: \`node scripts/gen-critical-css.cjs\`
 *
 * ## Why this file exists
 *
 * The full stylesheet was 114KB and was linked as a plain
 * \`<link rel="stylesheet">\`. That is a **render-blocking** resource: the
 * browser will not paint until it has been fetched and parsed. On a
 * throttled mobile connection that cost ~1.6s of first contentful paint
 * before a single pixel appeared.
 *
 * The fix is the standard two-part split:
 *
 * 1. The rules needed to paint the first screen are **inlined** into the
 *    HTML by \`scripts/inline-critical-css.mjs\`, so they are available the
 *    instant the document parses — no extra round trip.
 * 2. The full stylesheet is still linked, but **non-render-blocking**, so it
 *    downloads in parallel and applies when it arrives.
 *
 * ## What belongs in here
 *
 * Only the rules that affect the first screen's geometry and colour:
 *
 * - the design tokens (\`:root\` and \`[data-theme="dark"]\`)
 * - the base reset and the root's height
 * - the app-shell grid and the sidebar/panel visibility rules
 *
 * ## What must NOT go in here
 *
 * Component styles. The full sheet loads asynchronously, and a rule that is
 * not in this file is not applied at first paint. That is fine for a
 * component (it appears a moment later, fully styled) but not for the
 * shell — its absence would show as a layout jump.
 *
 * ## Why it is generated
 *
 * Every declaration here is copied **verbatim** from \`global.css\` by the
 * generator. A token copied by hand drifts by one digit eventually, and a
 * drifted token repaints the page when the full sheet arrives.
 * \`global.css\` remains the source of truth and still contains these rules,
 * so the full sheet alone renders the application correctly — this file only
 * makes the first paint earlier.
 *
 * \`tests/client/criticalCss.test.ts\` asserts that the two stay in sync.
 */
`;

// The adjusted fallback faces come first: the webfonts arrive from a
// third-party origin, so the first paint always uses the fallback stack.
// Without these in the critical sheet, the fallback would be drawn with the
// raw system metrics and the webfont swap would resize every line of text.
const fontFaces = extractFontFaces();

/*
 * The webfont faces, from `client/src/styles/fonts.css`.
 *
 * They are stripped of their comments here: the file is inlined into
 * every document, and its own explanation is long. The comments live in
 * the source file, which is where they belong.
 */
const webfontFaces = fontsCss.replace(/\/\*[\s\S]*?\*\//g, '').trim();

if (!/font-family:\s*'Plus Jakarta Sans'/.test(webfontFaces)) {
  throw new Error('the webfont faces are missing from fonts.css');
}
if (!/font-family:\s*'Fraunces'/.test(webfontFaces)) {
  throw new Error('the Fraunces face is missing from fonts.css');
}

const body = [
  fontFaces,
  /*
   * The webfont faces, so the browser learns about the font files at
   * parse time rather than when the deferred stylesheet arrives. The
   * files themselves are preloaded in the document, so the request is
   * already in flight by the time these rules are seen.
   */
  webfontFaces,
  rootBlock,
  darkBlock,
  baseBlock,
  shellBlock,
  /*
   * The visually-hidden utility.
   *
   * The shell's live region uses it, and without the rule the region is
   * an ordinary block of text in the flow — one line of the base font,
   * 23.25 pixels tall — sitting above the shell and pushing it down the
   * page until the deferred stylesheet arrives.
   */
  extractVisuallyHidden(),
  /*
   * The main content area, in full.
   *
   * It is the shell's grid item, so its own box is what the shell's grid
   * is laid out around. The critical sheet had to carry the whole rule:
   * a partial one is worse than none, because the page is painted once
   * with the critical rules and again when the deferred sheet arrives.
   */
  extractMain(),
  extractBottomNav(),
  extractMobileHideLock(),
  /*
   * The page header, and the actions area inside it.
   *
   * The header holds the page's heading, which is the largest
   * contentful-paint element on a text page, so it is part of the
   * first paint on every route. The actions area is the second flex
   * item of that header, and without its `display: flex` the route's
   * action controls lay out as a block at first paint and then move
   * when the deferred primitive sheet arrives.
   */
  extractPageHeader(),
  /*
   * The layout chrome, whole. It is small, and every rule in it is
   * needed by the first paint on a phone.
   */
  layoutCss.trim(),
].join('\n\n');
fs.writeFileSync(OUT, `${header}\n${body}\n`);
console.log(`wrote ${path.relative(ROOT, OUT)} (${fs.statSync(OUT).size} bytes)`);
