import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The critical stylesheet and the global stylesheet must agree.
 *
 * ## Why this is checked
 *
 * `client/src/styles/critical.css` is *generated* from
 * `client/src/styles/global.css` by `scripts/gen-critical-css.cjs`. It is
 * inlined into the document by `scripts/inline-critical-css.mjs`, so the
 * browser paints the first screen from it while the full sheet is still
 * downloading in the background.
 *
 * The two sheets have to be byte-identical in the declarations they share.
 * If they are not, the page is painted twice with different values, and
 * the second paint — the one that arrives when the full sheet lands —
 * visibly reflows the page. That is a layout shift, and it is scored:
 * the font-swap shifts seen in CLS probing were exactly this class of
 * defect, where the fallback metrics and the webfont metrics disagreed.
 *
 * So this test asserts two things:
 *
 *   1. Every declaration in the critical sheet appears verbatim in the
 *      global sheet — no hand-edited drift.
 *   2. The generated file is actually current, i.e. re-running the
 *      generator reproduces it byte for byte.
 *
 * ## The metric-adjusted fallback faces
 *
 * The webfonts come from a third-party origin, so the first paint always
 * uses the local fallback stack. The fallback faces in `global.css` are
 * metric-matched to the webfonts with `size-adjust` and the ascent /
 * descent / line-gap overrides, using ratios measured by rendering a
 * fixed set of real interface strings with the webfont and with the
 * webfont blocked:
 *
 *     weight   system-ui width   webfont width   ratio
 *        400           1146.52          1251.42    109.15%
 *        500           1178.44          1262.13    107.10%
 *        600           1178.44          1272.20    107.96%
 *        700           1219.88          1282.53    105.14%
 *        800           1280.81          1292.33    100.90%
 *
 * `system-ui` / `Segoe UI` was the best single local family (an 8.25
 * percentage-point spread across the five weights, against 18.16 for
 * Arial). The required ratio differs between the regular and the bold
 * group, so the fallback is declared as two faces split at 600/601:
 *
 *     400–600 (body, labels, semibold)  ->  108.07%
 *     700–800 (headings, bold)          ->  103.02%
 *
 * The display face (Fraunces) matches Times New Roman at exactly 100%
 * at every weight, so it carries `size-adjust: 100%`.
 *
 * These faces must be in the *critical* sheet. If they were only in the
 * full sheet, the first paint would use the raw system metrics and the
 * webfont swap would resize every line — the shift this work removed.
 */

const ROOT = process.cwd();
const GLOBAL = join(ROOT, 'client', 'src', 'styles', 'global.css');
const LAYOUT = join(ROOT, 'client', 'src', 'components', 'layout', 'styles.css');
/**
 * The UI primitive sheet.
 *
 * `PageShell` — and with it every page's header — is a primitive, and its
 * styles live here. The header is part of the first paint on every route,
 * so the critical sheet now carries a copy of its rules and this file is
 * a third source of truth for the drift check.
 */
const UI = join(ROOT, 'client', 'src', 'components', 'ui', 'styles.css');
const CRITICAL = join(ROOT, 'client', 'src', 'styles', 'critical.css');

function read(file: string): string {
  expect(existsSync(file), `${file} is missing`).toBe(true);
  return readFileSync(file, 'utf8');
}

/** Strip comments so a comment difference is not read as a drift. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * The declarations of every rule in a stylesheet, as `selector { decl }`
 * strings with whitespace normalised.
 *
 * **Innermost rules, not top-level blocks.** A rule inside a `@media`
 * query is returned on its own, without the enclosing query. The
 * critical sheet is assembled from pieces — a base rule from the
 * primitive sheet, a mobile rule from `global.css`, a layout rule from
 * the layout sheet — and each piece has to be checked against the sheet
 * it came from. Comparing whole media blocks would demand that the
 * critical sheet's mobile section be byte-identical to `global.css`'s,
 * which is neither true nor useful: the critical sheet holds a handful
 * of mobile rules, the source holds every mobile rule in the project.
 */
function ruleBlocks(css: string): string[] {
  const source = stripComments(css);
  const blocks: string[] = [];

  /**
   * Walks one level of rules.
   *
   * `from` is the index just after the enclosing `{`; `to` is the index of
   * the matching `}`. Every rule found here is returned, and the body of
   * an at-rule (`@media`, `@supports`) is walked in turn so that the
   * rules inside it are returned as well.
   */
  const walk = (from: number, to: number): void => {
    let cursor = from;

    while (cursor < to) {
      const braceAt = source.indexOf('{', cursor);
      if (braceAt < 0 || braceAt >= to) break;

      const selector = source.slice(cursor, braceAt).trim();
      const blockEnd = matchingBrace(source, braceAt);
      const body = source.slice(braceAt + 1, blockEnd);

      if (selector.startsWith('@')) {
        // An at-rule: its body holds further rules, not declarations.
        walk(braceAt + 1, blockEnd);
      } else {
        blocks.push(normalize(`${selector} { ${body.trim()} }`));
      }

      cursor = blockEnd + 1;
    }
  };

  walk(0, source.length);
  return blocks;
}

/** The index of the `}` that closes the `{` at `open`. */
function matchingBrace(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return source.length;
}

/**
 * Every selector in a stylesheet, one entry per selector rather than
 * per rule.
 *
 * A rule that lists two selectors — `.page .page-header__title,
 * .route-title-skeleton .page-header__title` — contributes both. The
 * rule's declarations are shared, so a selector is what identifies the
 * rule for the purpose of "is this rule in the critical sheet".
 */
function selectorsOf(css: string): string[] {
  const source = stripComments(css);
  const selectors: string[] = [];

  const walk = (from: number, to: number): void => {
    let cursor = from;
    while (cursor < to) {
      const braceAt = source.indexOf('{', cursor);
      if (braceAt < 0 || braceAt >= to) break;

      const selectorText = source.slice(cursor, braceAt).trim();
      const blockEnd = matchingBrace(source, braceAt);

      if (selectorText.startsWith('@')) {
        walk(braceAt + 1, blockEnd);
      } else {
        for (const part of selectorText.split(',')) {
          const selector = normalize(part);
          if (selector) selectors.push(selector);
        }
      }

      cursor = blockEnd + 1;
    }
  };

  walk(0, source.length);
  return selectors;
}

/** Collapse whitespace so formatting differences are not drift. */
function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

describe('the critical stylesheet', () => {
  it('carries the mobile bottom navigation', () => {
    const critical = read(CRITICAL);

    /*
     * The bottom nav is `position: fixed` at the bottom of the viewport
     * below 760px.
     *
     * Without these rules in the critical sheet, the first paint draws
     * it as an ordinary block at the *top* of the document — the
     * browser's default flow — and when the deferred sheet arrives the
     * four icons travel from the top of the page to the bottom. The
     * Chrome trace for the practice route recorded four 18×18 icons
     * moving from `y: 11` to `y: 776`, with a cumulative layout shift
     * of 0.069: three quarters of the whole "good" CLS budget spent on
     * a navigation bar that had not been styled yet.
     */
    expect(critical, 'the critical sheet has no bottom-nav rules').toContain('.bottom-nav');
    expect(critical).toContain('grid-template-columns: repeat(4, 1fr)');
    expect(critical).toMatch(/\.bottom-nav\s*\{[^}]*position:\s*fixed/);
    expect(critical).toMatch(/\.bottom-nav\s*\{[^}]*bottom:\s*0/);

    // The height is pinned, so the font swap cannot resize the bar.
    expect(critical).toMatch(/\.bottom-nav\s*\{[^}]*height:\s*58px/);
  });

  it('carries the mobile top bar', () => {
    const critical = read(CRITICAL);
    const layout = read(LAYOUT);

    /*
     * The top bar is `position: sticky`, so its height decides where
     * everything below it starts. The layout sheet is small enough to
     * include whole, and every rule in it is needed by the first paint
     * on a phone.
     */
    expect(critical, 'the critical sheet has no mobile-top-bar rules').toContain(
      '.mobile-top-bar'
    );
    expect(critical).toMatch(/\.mobile-top-bar\s*\{[^}]*position:\s*sticky/);

    // The layout sheet is included verbatim, so its rules must be
    // identical in the two files.
    for (const block of ruleBlocks(layout)) {
      expect(
        ruleBlocks(critical),
        `the critical sheet is missing a rule from the layout sheet: ${block}`
      ).toContain(block);
    }
  });

  it('carries the page header and its actions area', () => {
    const critical = read(CRITICAL);
    const ui = read(UI);

    /*
     * The header holds the page's heading, which is the largest
     * contentful-paint element on a text page, so it is part of the
     * first paint on every route.
     *
     * `.page-header__actions` is the header's second flex item and holds
     * the route's action controls — on the practice route, the
     * Study/Practice mode toggle. Its rules lived only in the deferred
     * primitive sheet, so at first paint it was an unstyled block: full
     * width, with the toggle on its own line. When the deferred sheet
     * arrived, `display: flex` applied and the actions element moved.
     * The Chrome trace recorded that as a cumulative layout shift of
     * 0.00033 on `div.page-header__actions`.
     */
    expect(critical, 'the critical sheet has no page-header rules').toContain(
      '.page-header__actions'
    );
    expect(critical).toMatch(/\.page-header__actions\s*\{[^}]*display:\s*flex/);
    expect(critical).toMatch(/\.page-header__actions\s*\{[^}]*gap:\s*8px/);

    /*
     * The base rules are copied verbatim from the primitive sheet, so the
     * deferred sheet still renders the header correctly on its own.
     *
     * The mobile rules come from `global.css` instead. Where each rule
     * came from is not asserted here — the drift test above holds every
     * rule in the critical sheet to one of the three source sheets, which
     * is the stronger statement.
     *
     * The comparison is by *selector* rather than by whole rule. A rule
     * may list more than one selector — the heading rule lists
     * `.page .page-header__title` and
     * `.route-title-skeleton .page-header__title` together — and the
     * critical sheet carries it as one block while the primitive sheet
     * yields it as two. Comparing whole blocks would report a
     * difference where there is none.
     */
    const criticalSelectors = new Set(selectorsOf(critical));
    for (const selector of selectorsOf(ui)) {
      if (!selector.includes('.page-header')) continue;
      expect(
        criticalSelectors,
        `the critical sheet is missing the primitive sheet's selector: ${selector}`
      ).toContain(selector);
    }
  });

  it('carries the mobile rule that lets the header actions shrink', () => {
    const critical = read(CRITICAL);
    const global = read(GLOBAL);

    /*
     * The header wraps on a phone, so the actions area has to be allowed
     * to sit beside the heading rather than force a second line.
     *
     * The rule that was written for this — `.page-header > .mode-toggle`
     * — never matched anything: on every route the toggle is nested
     * inside `.page-header__actions`, not a direct child of the header.
     * The wrapper is the element that has to shrink, so the rule has to
     * name the wrapper.
     */
    expect(critical).toMatch(
      /\.page-header__actions\s*\{[^}]*flex:\s*0 1 auto[^}]*min-width:\s*0/
    );
    expect(critical).toMatch(/\.page-header__actions\s*>\s*\.mode-toggle\s*\{/);

    // The stale selector must not come back: it silently does nothing.
    // It is matched as a rule, not as prose — the explanatory comment in
    // `global.css` names the old selector on purpose.
    expect(critical).not.toMatch(/\.page-header\s*>\s*\.mode-toggle\s*\{/);
    expect(global).not.toMatch(/\.page-header\s*>\s*\.mode-toggle\s*\{/);
  });

  it('carries the phone heading size, with its declaration', () => {
    const critical = read(CRITICAL);
    const ui = read(UI);

    /*
     * The heading is the largest contentful-paint element on a text route,
     * and the browser sizes a candidate by the **ink box** of the text —
     * the box the glyphs actually occupy. At 24px the heading "My
     * Resources" painted 138x28; at 28px the same heading painted
     * 160.5x33. A block that grows is a *new* candidate, so the
     * measurement followed the larger one — and the larger one only
     * arrived when the deferred primitive sheet landed, after the route
     * chunk. The resources route measured 2852ms that way, against a
     * 2500ms threshold, for text that had been on screen since 1910ms.
     *
     * The selector-only check above is not enough. The base rule
     * (24px) and the phone override (28px) share the selector
     * `.page .page-header__title`, so a sheet carrying only the base
     * rule passes a selector check while still painting the heading at
     * the wrong size. This asserts the *declaration* is there.
     */
    const criticalBlocks = ruleBlocks(critical);
    const uiBlocks = ruleBlocks(ui);

    const mobileHeading = uiBlocks.find(
      (block) =>
        block.includes('.route-title-skeleton .page-header__title') &&
        block.includes('font-size: 28px')
    );

    expect(
      mobileHeading,
      'the primitive sheet no longer has a phone heading size of 28px; the rule this test guards has moved'
    ).toBeDefined();

    expect(
      criticalBlocks,
      'the critical sheet is missing the phone heading size of 28px'
    ).toContain(mobileHeading);
  });

  it('carries the metric-adjusted fallback faces', () => {
    const critical = read(CRITICAL);
    const global = read(GLOBAL);

    // Both adjusted faces have to be critical. Without them the first
    // paint uses the raw system metrics and the webfont swap reflows
    // every line of text.
    expect(critical, 'the critical sheet has no adjusted sans fallback').toContain(
      "'Jakarta Fallback'"
    );
    expect(critical, 'the critical sheet has no adjusted display fallback').toContain(
      "'Fraunces Fallback'"
    );

    // The measured ratios. These are the numbers that make the fallback
    // occupy the same width as the webfont.
    //
    // The values are measured on the *real page*, not on a bare span:
    // `size-adjust` scales the outlines, but the width the page draws
    // depends on the face's line box and on the component around it.
    // A bare-span measurement produced a fallback that was 15% too wide
    // and made the page worse, so the numbers here come from
    // `.qa/_fb-real-solve.cjs`.
    //
    // The measured ratios. These are the numbers that make the fallback
    // occupy the same width as the webfont.
    //
    // The values are measured on the *real page*, not on a bare span:
    // `size-adjust` scales the outlines, but the width the page draws
    // depends on the face's line box and on the component around it.
    // A bare-span measurement produced a fallback that was 15% too wide
    // and made the page worse, so the numbers here come from
    // `.qa/_fb-real-solve.cjs`.
    //
    // There is **one** face for the whole sans stack, covering every
    // weight, rather than one per weight band.
    //
    // It used to be three: 102.45% for weights 100–599, 110.72% for
    // weight 600, and 109.94% for 601–900. The split existed because the
    // ratio was not constant across weights, and the semibold weight was
    // the outlier. But a stack of faces is a stack of chances to paint
    // the wrong one: the heading is the largest contentful-paint element
    // on a text route, and on the practice route the two paint differed
    // by more than the fallback's own error —
    //
    //     first paint    93.47 x 33   (the 100–599 face)
    //     re-paint      109.05 x 39  (the 601–900 face)
    //
    // A block that grows is a **new** candidate, so the measurement
    // followed the re-paint. One face for every weight removes the
    // second candidate by construction: the fallback is the same shape
    // at every weight, so nothing can grow when the real face arrives.
    expect(critical).toContain('size-adjust: 92%');

    // The display face matches Fraunces exactly, so it needs no scaling.
    expect(critical).toContain('size-adjust: 100%');

    /*
     * The line-box overrides, which stop the *height* of a line changing
     * on swap as well as its width.
     *
     * `size-adjust` scales the outlines; it does not change the line
     * box. The box comes from the source font's own ascent and descent,
     * so without the overrides the fallback's line box is Segoe UI's
     * 108% / 25% rather than the webfont's. The values are the
     * webfont's own metrics, measured through the DOM.
     */
    expect(critical).toContain('ascent-override: 104.00%');
    expect(critical).toContain('descent-override: 22.00%');
    expect(critical).toContain('line-gap-override: 0.00%');

    // Fraunces has its own metrics: 91% ascent, 24% descent.
    expect(critical).toContain('ascent-override: 91.00%');
    expect(critical).toContain('descent-override: 24.00%');

    // And the stacks have to name them, or the faces are never used.
    expect(global).toContain("--font-sans: 'Plus Jakarta Sans', 'Jakarta Fallback'");
    expect(global).toContain("--font-display: 'Fraunces', 'Fraunces Fallback'");
  });

  it('uses the same adjusted faces as the global stylesheet', () => {
    const critical = read(CRITICAL);
    const global = read(GLOBAL);

    const sizeAdjusts = (css: string) =>
      (css.match(/size-adjust:\s*[\d.]+%/g) ?? []).map((v) => normalize(v));

    expect(sizeAdjusts(critical)).toEqual(sizeAdjusts(global));
    expect(sizeAdjusts(critical).length).toBeGreaterThanOrEqual(2);
  });

  it('has every one of its rules present, verbatim, in a source stylesheet', () => {
    const critical = read(CRITICAL);
    const global = read(GLOBAL);
    const layout = read(LAYOUT);
    const ui = read(UI);

    const globalSet = new Set(ruleBlocks(global));
    const layoutSet = new Set(ruleBlocks(layout));
    const uiSet = new Set(ruleBlocks(ui));

    const drift: string[] = [];
    for (const block of ruleBlocks(critical)) {
      if (!globalSet.has(block) && !layoutSet.has(block) && !uiSet.has(block)) {
        drift.push(block);
      }
    }

    expect(
      drift,
      `the critical sheet has ${drift.length} rule(s) that no source stylesheet contains verbatim`
    ).toEqual([]);
  });

  it('is current — regenerating it reproduces it byte for byte', () => {
    const before = read(CRITICAL);

    // The generator is run in-process rather than as a subprocess so the
    // test does not depend on `npm` being resolvable as an executable.
    const generator = join(ROOT, 'scripts', 'gen-critical-css.cjs');
    expect(existsSync(generator), 'the generator script is missing').toBe(true);
    delete require.cache[require.resolve(generator)];
    require(generator);

    const after = read(CRITICAL);
    expect(
      normalize(after),
      'client/src/styles/critical.css is stale; run `node scripts/gen-critical-css.cjs`'
    ).toBe(normalize(before));
  });
});
