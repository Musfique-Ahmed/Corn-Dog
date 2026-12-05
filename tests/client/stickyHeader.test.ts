import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The mobile page header must not paint over the content below it.
 *
 * The defect: on a phone the page header was `position: sticky` with
 * `top: 56px`, on the assumption that the mobile top bar floats over
 * the page and the header had to clear it. It does not — the top bar
 * (`.mobile-top-bar`) is a *sibling* of the page content inside
 * `<main>`, in normal flow, so the page already begins below it. The
 * 56px offset was a second count of a gap that had already been
 * accounted for.
 *
 * The cost was a 44px overlap on every page. The header's opaque
 * `background: var(--bg)` painted over the first 44px of the page's
 * content:
 *
 *   - Settings: the whole tab strip. The five section tabs were laid
 *     out, reachable by keyboard, and completely invisible — a reader
 *     could not discover that Appearance, Preferences, AI Preferences
 *     and Data & Export existed.
 *   - Resources and Profile: the top of the first card.
 *   - Practice: the whole tab strip.
 *
 * The reason this survived a visual pass is that the content was not
 * *hidden* — it was laid out correctly, present in the accessibility
 * tree, and of the right size. Every layout assertion passed. Only a
 * *paint* assertion catches it: the question is not "is the element
 * there?" but "is the element the thing you see?"
 *
 * jsdom has no layout and no paint, so this cannot be measured in the
 * unit suite the way it was measured in the browser (with
 * `document.elementFromPoint` over the strip's own box, which returned
 * the header rather than the tab). What *can* be pinned here is the
 * rule that caused it — the sticky offset — and the invariant behind
 * it: the header's sticky offset must not be a hard-coded distance
 * meant to clear a bar that is already in flow.
 */

/**
 * The repository root.
 */
const REPO_ROOT = (() => {
  let dir = __dirname;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'client', 'src', 'styles', 'global.css'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('the repository root was not found');
})();

const UI_CSS = fs.readFileSync(
  path.join(REPO_ROOT, 'client', 'src', 'components', 'ui', 'styles.css'),
  'utf-8'
);

const LAYOUT_CSS = fs.readFileSync(
  path.join(REPO_ROOT, 'client', 'src', 'components', 'layout', 'styles.css'),
  'utf-8'
);

/**
 * The body of the rule whose selector list contains `selector`.
 *
 * A selector list is split on commas, so `.a, .b { … }` is one rule
 * with two selectors.
 */
function ruleBody(css: string, selector: string): string | null {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const selectors = m[1]
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (selectors.includes(selector)) return m[2];
  }
  return null;
}

/**
 * The mobile media query's block for one selector.
 */
function mobileRule(selector: string): string | null {
  const re = /@media\s*\(max-width:\s*759px\)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(UI_CSS)) !== null) {
    // The block ends at the first closing brace that balances the
    // media query's own. Nested braces are counted.
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < UI_CSS.length && depth > 0) {
      const c = UI_CSS[i];
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      i += 1;
    }
    const block = UI_CSS.slice(start, i - 1);
    const body = ruleBody(block, selector);
    if (body !== null) return body;
  }
  return null;
}

describe('the mobile page header', () => {
  it('is sticky on mobile', () => {
    // The sticky behaviour is deliberate: the title stays visible while
    // the page scrolls. What is broken is the *offset*, not the
    // stickiness.
    const body = mobileRule('.page-header');
    expect(body, 'the mobile .page-header rule was not found').not.toBeNull();
    expect(body!).toMatch(/position\s*:\s*sticky/);
  });

  it('sticks to the top of the scrollport, not to a hard-coded offset', () => {
    // `top: 56px` was the defect: the mobile top bar is a sibling in
    // normal flow, so the page already begins below it, and the offset
    // pushed the header down over its own next sibling.
    const body = mobileRule('.page-header');
    expect(body, 'the mobile .page-header rule was not found').not.toBeNull();
    expect(body!).toMatch(/top\s*:\s*0\s*;/);
    expect(body!).not.toMatch(/top\s*:\s*56px\s*;/);
  });

  it('does not reserve space for a bar that is already in flow', () => {
    // A pixel offset equal to the top bar's height is the shape of the
    // bug, whatever number that height happens to be. If the top bar's
    // height changes, a hard-coded offset would silently drift again.
    const body = mobileRule('.page-header');
    const top = body!.match(/top\s*:\s*([^;]+);/);
    expect(top).not.toBeNull();
    expect(top![1].trim()).toBe('0');
  });

  it('has an opaque background, so an overlap would hide the content', () => {
    // This is why the overlap was so destructive: the header is
    // painted over the content, not blended with it. The assertion is
    // here to make the consequence explicit — the background is not
    // accidental, so the offset must be right.
    const body = mobileRule('.page-header');
    expect(body!).toMatch(/background\s*:/);
  });

  it('keeps the mobile top bar in flow, so it needs no clearing offset', () => {
    // The premise of the fix: the top bar occupies its own space in
    // the flow, so the page content starts below it already. If the
    // top bar were ever taken out of flow (made `fixed`, say), the
    // offset would have to come back — and this assertion is what
    // would notice.
    expect(LAYOUT_CSS).toMatch(/\.mobile-top-bar\s*\{[^}]*position\s*:\s*sticky/);
    expect(LAYOUT_CSS).not.toMatch(/\.mobile-top-bar\s*\{[^}]*position\s*:\s*fixed/);
  });

  it('puts the mobile top bar outside the page content, as a sibling', () => {
    // The top bar and the page are both children of `<main>`, so the
    // top bar's height pushes the page down rather than overlaying
    // it. This is the structural fact the offset depends on.
    const shell = fs.readFileSync(
      path.join(REPO_ROOT, 'client', 'src', 'components', 'layout', 'AppShell.tsx'),
      'utf-8'
    );
    expect(shell).toMatch(/<main className="main">/);
    expect(shell).toMatch(/<MobileTopBar\b/);
    // The top bar is rendered inside `<main>`, before `{children}`.
    const main = shell.slice(shell.indexOf('<main className="main">'));
    const barAt = main.indexOf('<MobileTopBar');
    const childrenAt = main.indexOf('{children}');
    expect(barAt).toBeGreaterThan(-1);
    expect(childrenAt).toBeGreaterThan(-1);
    expect(barAt).toBeLessThan(childrenAt);
  });
});
