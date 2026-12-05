import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The word-space correction has to reach the form controls.
 *
 * The root sets `word-spacing: var(--word-space)` so that every
 * element inherits the correction — including the ones that set their
 * own tracking.
 *
 * But the user-agent stylesheet resets `word-spacing` (and
 * `letter-spacing`) to `normal` on `<button>`, `<select>`, `<input>`
 * and `<textarea>`. Those are *author-level* declarations in the UA
 * sheet, so they beat an inherited value: the root's correction never
 * reaches a button.
 *
 * The consequence was that every button and every dropdown rendered its
 * label with the font's bare space advance. Plus Jakarta Sans's space
 * is 0.143em — less than half what a standard UI font provides — so
 * "Add Resources" read as "AddResources" and "All types" read as
 * "Alltypes". The prose around them was fine, which is why the defect
 * survived a screenshot pass: the labels only looked wrong when they
 * were put side by side with the correctly-spaced prose.
 *
 * These assertions pin the correction. They read the stylesheet
 * rather than measuring a rendered control, because jsdom has no
 * layout: `getComputedStyle` in jsdom resolves the cascade but never
 * computes a font advance, so the defect — a *rendering* difference —
 * cannot be observed there at all.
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

const CSS = fs.readFileSync(
  path.join(REPO_ROOT, 'client', 'src', 'styles', 'global.css'),
  'utf-8'
);

/**
 * Every rule in the stylesheet, as its selector list and body.
 *
 * The selector list is split on commas, so a rule that covers several
 * elements is seen as several selectors.
 */
function rules(): { selectors: string[]; body: string }[] {
  const out: { selectors: string[]; body: string }[] = [];
  // A rule body contains no braces, so this cannot run past the end of
  // a rule into the next one. The selector part is taken from the
  // text after the previous rule's closing brace, so that a rule's
  // *preceding comment* — which is where this stylesheet explains
  // itself — is not swallowed into the selector list.
  const re = /\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  let from = 0;
  while ((m = re.exec(CSS)) !== null) {
    const head = CSS.slice(from, m.index);
    from = m.index + m[0].length;
    // The part of the head after the last `}` or `{` is the selector
    // list; anything before that is a comment or a previous rule.
    const cut = Math.max(head.lastIndexOf('}'), head.lastIndexOf('{'));
    const selectorText = head.slice(cut + 1);
    // Strip the comments out of the selector text.
    const cleaned = selectorText.replace(/\/\*[\s\S]*?\*\//g, ' ').trim();
    if (!cleaned) continue;
    out.push({
      selectors: cleaned
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      body: m[1],
    });
  }
  return out;
}

/**
 * The selectors of the rules that set `word-spacing` to `inherit`.
 */
function inheritSelectors(): string[] {
  const out: string[] = [];
  for (const rule of rules()) {
    if (!/(^|;|\s)word-spacing\s*:\s*inherit\s*;/.test(rule.body)) continue;
    out.push(...rule.selectors);
  }
  return out;
}

describe('the word-space correction', () => {
  it('is set on the root, so every element inherits it', () => {
    expect(CSS).toMatch(/word-spacing\s*:\s*var\(\s*--word-space\s*\)/);
  });

  it('declares a --word-space token', () => {
    // Without the token the root's declaration would resolve to
    // nothing and the correction would silently do nothing.
    expect(CSS).toMatch(/--word-space\s*:\s*[^;]+;/);
  });

  it('restores the correction on the form controls', () => {
    // The controls the UA stylesheet resets. `button` and `select`
    // are the two the application uses most heavily — every toolbar
    // action is a `<button>`, and every filter is a native `<select>`.
    const selectors = inheritSelectors();
    for (const required of ['button', 'select', 'input', 'textarea']) {
      expect(selectors, `${required} does not inherit the word-space`).toContain(
        required
      );
    }
  });

  it('restores the correction on the options inside a select', () => {
    // An `<option>` is rendered by the browser, not by the page's
    // cascade in the usual sense, but it still inherits — and the UA
    // stylesheet resets it there too. A dropdown whose options read
    // "Alltypes" is the same defect as a button that reads
    // "AddResources".
    const selectors = inheritSelectors();
    expect(selectors).toContain('option');
  });

  it('applies the correction to the elements, not to a class', () => {
    // A class would miss the controls that are not built from a
    // primitive — a bare `<button>` in a feature, a native `<select>`
    // in a form nobody touched. The rule has to name the elements.
    const selectors = inheritSelectors();
    for (const selector of selectors) {
      expect(selector.startsWith('.'), `"${selector}" targets a class`).toBe(
        false
      );
    }
  });
});
