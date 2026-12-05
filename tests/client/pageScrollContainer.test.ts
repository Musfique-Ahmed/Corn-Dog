import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Every page must have its own scroll container.
 *
 * The defect: the student home page rendered a bare `<PageBody>`
 * where every other page renders `<div className="page scrollarea">`.
 * `<main>` is `height: 100%` with `overflow-y: visible`, so a page
 * with no scroll container of its own *overflows* `<main>` instead of
 * scrolling inside it — and `<main>`'s `padding-bottom: 64px` (there
 * to clear the fixed bottom nav) sits behind that overflow rather than
 * pushing the content up.
 *
 * The consequence on a phone: the last card on the student home page
 * ended 30px underneath the bottom navigation bar, and the page could
 * not be scrolled to bring it clear. The card's bottom border was
 * clipped by the nav, and the "Start practicing" / "Open chat" buttons
 * at the foot of the page were half-hidden.
 *
 * The property pinned here: the pages that render a scrolling region
 * all use the same scroll container, so a page cannot quietly opt out
 * of it and land its last element under the nav.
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

/**
 * The source of a page, read from the repository.
 */
function read(...parts: string[]): string {
  return fs.readFileSync(path.join(REPO_ROOT, ...parts), 'utf-8');
}

/**
 * The pages that render a scrolling region.
 *
 * Every one of these has to use the same container. The list is the
 * contract: if a page is added here and it does not use the container,
 * the test fails.
 */
const SCROLLING_PAGES: { file: string; label: string }[] = [
  { file: 'client/src/pages/student/StudentHomePage.tsx', label: 'the student home' },
  { file: 'client/src/pages/ResourcesPage.tsx', label: 'the resources page' },
  { file: 'client/src/pages/SettingsPage.tsx', label: 'the settings page' },
  { file: 'client/src/pages/ProfilePage.tsx', label: 'the profile page' },
  { file: 'client/src/pages/PracticePage.tsx', label: 'the practice page' },
  { file: 'client/src/pages/InboxPage.tsx', label: 'the inbox page' },
];

describe('the pages that scroll', () => {
  for (const page of SCROLLING_PAGES) {
    it(`${page.label} has a scroll container`, () => {
      const source = read(page.file);
      expect(
        source,
        `${page.file} has no scroll container — the page will overflow <main> instead of scrolling inside it`
      ).toMatch(/className="page scrollarea[^"]*"/);
    });
  }

  it('the student home page is inside its scroll container, not beside it', () => {
    // The container has to *wrap* the page body. A `<PageBody>` that
    // is a sibling of the container would leave the content outside
    // the scrollport, which is the defect in another shape.
    const source = read('client/src/pages/student/StudentHomePage.tsx');
    const container = source.indexOf('className="page scrollarea"');
    const body = source.indexOf('<PageBody>');
    const bodyEnd = source.indexOf('</PageBody>');
    expect(container).toBeGreaterThan(-1);
    expect(body).toBeGreaterThan(container);
    expect(bodyEnd).toBeGreaterThan(body);
  });

  it('the main element has the bottom padding that clears the nav', () => {
    // The padding is what keeps the last element of a *short* page
    // above the bottom nav. The scroll container handles a long page;
    // this handles a short one.
    //
    // The rule lives in a `@media (max-width: 759px)` block, but not
    // the last one — the stylesheet has several mobile blocks, so the
    // search is over all of them rather than over the tail.
    const css = read('client/src/styles/global.css');
    const mobileBlocks = [
      ...css.matchAll(/@media\s*\(max-width:\s*759px\)\s*\{([\s\S]*?)\n\}/g),
    ].map((m) => m[1]);
    expect(mobileBlocks.length).toBeGreaterThan(0);
    const hasPadding = mobileBlocks.some((block) =>
      /\.main\s*\{[^}]*padding-bottom/.test(block)
    );
    expect(
      hasPadding,
      'no mobile block gives .main a padding-bottom to clear the bottom nav'
    ).toBe(true);
  });

  it('the bottom nav is fixed, so it needs the clearance', () => {
    // The premise of the padding: the bar is out of flow, so nothing
    // but explicit padding can keep content clear of it.
    const css = read('client/src/styles/global.css');
    expect(css).toMatch(/\.bottom-nav\s*\{[^}]*position:\s*fixed/);
  });
});
