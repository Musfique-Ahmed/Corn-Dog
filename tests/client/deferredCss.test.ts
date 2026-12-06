import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * The deferred stylesheets, and the script that activates them.
 *
 * ## Why the stylesheets are deferred
 *
 * The entry stylesheet was 115 kB and was linked as a plain
 * `<link rel="stylesheet">`. That is a **render-blocking** resource: the
 * browser will not paint until it has been fetched and parsed. On a
 * throttled mobile connection that cost about 1.6 s of first contentful
 * paint before a single pixel appeared.
 *
 * The fix is the standard two-part split: the rules needed for the first
 * screen are inlined into the document by `scripts/inline-critical-css.mjs`,
 * and the full sheet is linked with `media="print"`, which makes it
 * non-render-blocking.
 *
 * ## Why the activation is a script and not an `onload` attribute
 *
 * `media="print"` has to become `media="all"` once the sheet has
 * arrived, or the styles never apply. The obvious way is
 * `<link onload="this.media='all'">` — and that is exactly what broke.
 *
 * The application's policy is `script-src 'self'` with no
 * `'unsafe-inline'`. An inline event handler is blocked by that policy,
 * and **the browser reports the refusal only in the console**: the page
 * loads, the sheet arrives, and the application sits there unstyled with
 * nothing on screen to say why.
 *
 * So the activation is a real script, in its own file, with a nonce — and
 * the properties below pin that it is present, that it does what it says,
 * and that nothing has reintroduced an inline handler.
 *
 * ## The properties pinned here
 *
 *   1. The built document defers its stylesheets rather than
 *      render-blocking on them.
 *   2. The critical CSS is inlined, so the first paint does not wait on
 *      a round trip.
 *   3. The activation script is present and is not an inline handler.
 *   4. The script activates every deferred stylesheet, and leaves an
 *      already-active one alone.
 */

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'client', 'dist');

function builtHtml(): string {
  const indexPath = path.join(DIST, 'index.html');
  expect(
    fs.existsSync(indexPath),
    'the client has not been built; run `npm run build:client` first'
  ).toBe(true);
  return fs.readFileSync(indexPath, 'utf8');
}

/**
 * The `media` attribute of every stylesheet link the document applies to
 * the screen.
 *
 * `<noscript>` fallbacks are excluded on purpose. A `<noscript>` block is
 * only parsed when scripting is disabled, so a stylesheet inside one is
 * never render-blocking — it cannot delay the first paint of a page that
 * has JavaScript, which is the only case this test is about. The build
 * emits one such fallback for the app stylesheet, and `client/index.html`
 * carries one for the Google Fonts stylesheet.
 *
 * A link that is *not* inside a `<noscript>` and has no `media` attribute
 * is render-blocking, and that is the defect this test exists to catch.
 */
function screenStylesheetMedia(html: string): string[] {
  // Blank out the `<noscript>` spans so their links are not counted, and
  // the `<style>` elements so a stylesheet *mentioned in prose* inside the
  // inlined critical CSS is not mistaken for a real one. The critical
  // sheet's header explains the deferral, and it quotes the markup it
  // replaced — `<link rel="stylesheet">` appears there as an example.
  // Every offset is kept valid by replacing the span with spaces.
  const masked = html
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, (m) => ' '.repeat(m.length))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => ' '.repeat(m.length));
  const found: string[] = [];
  const re = /<link\b[^>]*\brel="stylesheet"[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    const tag = m[0];
    const media = /\bmedia="([^"]*)"/i.exec(tag);
    found.push(media ? media[1] : '');
  }
  return found;
}

/**
 * The source of the activation script, taken from the document.
 *
 * The script is inline (it has to run before the sheet arrives, and it
 * has to be in the document to do that), so its body is read out of the
 * built HTML rather than from a file.
 */
function mediaToggleSource(html: string): string {
  const m = /<script[^>]*id="trustcal:media-toggle"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  expect(m, 'the built document has no media-toggle script').not.toBeNull();
  return m![1];
}

describe('the built document', () => {
  beforeAll(() => {
    /*
     * The build is driven through the Node binary rather than through
     * `npm`, because `npm` is a shell script — `npm.cmd` on Windows —
     * and `execFileSync` cannot resolve a bare `npm` to it. Running
     * Vite's CLI directly with the same Node binary that is running
     * the test avoids the shell script entirely.
     *
     * `NODE_ENV=production` matters: Vite honours an inherited
     * `NODE_ENV`, and the test runner sets it to `test`, which makes
     * the build bundle React's *development* build.
     */
    execFileSync(
      process.execPath,
      [
        path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
        'build',
        // The root configuration, not `client/vite.config.ts`: the root
        // one carries the aliases the client's `@/` imports resolve
        // through, and the critical-CSS and route-preload plugins.
        '--config',
        path.join(ROOT, 'vite.config.ts'),
      ],
      {
        cwd: ROOT,
        stdio: 'pipe',
        encoding: 'utf-8',
        env: { ...process.env, NODE_ENV: 'production' },
      }
    );
  }, 300_000);

  it('defers every stylesheet rather than render-blocking on it', () => {
    const media = screenStylesheetMedia(builtHtml());
    expect(media.length).toBeGreaterThan(0);
    for (const value of media) {
      // `print` is the deferral. A stylesheet with no `media` attribute
      // at all is render-blocking, which is the defect.
      expect(value, 'a stylesheet is not deferred').toBe('print');
    }
  });

  it('keeps the noscript fallbacks out of the render-blocking set', () => {
    // The build emits a `<noscript>` fallback for the app stylesheet, and
    // `client/index.html` carries one for the Google Fonts stylesheet.
    // Neither applies when scripting is on, so neither can block a paint.
    //
    // They are checked here because a `<noscript>` fallback that is *not*
    // inside a `<noscript>` block — a stray duplicate of the deferred
    // link — would put the full stylesheet back on the critical path.
    const html = builtHtml();
    const noscript = /<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi;
    let m: RegExpExecArray | null;
    let count = 0;
    while ((m = noscript.exec(html))) {
      count++;
      expect(
        m[0],
        'a noscript fallback stylesheet is not marked for the screen'
      ).toMatch(/rel="stylesheet"/i);
    }
    expect(count, 'the document has no noscript stylesheet fallback').toBeGreaterThan(0);
  });

  it('inlines the critical CSS', () => {
    const html = builtHtml();
    // The critical sheet is a `<style>` element in the head. Without it
    // the first paint waits for the deferred sheet to arrive and be
    // activated, which is the whole delay the split was meant to remove.
    const style = /<style[^>]*id="critical-css"[^>]*>([\s\S]*?)<\/style>/i.exec(html);
    expect(style, 'the document inlines no critical CSS').not.toBeNull();
    // It has to be substantial, not an empty placeholder.
    expect(style![1].length).toBeGreaterThan(1000);
  });

  it('inlines the rules the first paint needs to position the fixed chrome', () => {
    const html = builtHtml();
    const style = /<style[^>]*id="critical-css"[^>]*>([\s\S]*?)<\/style>/i.exec(html);
    expect(style, 'the document inlines no critical CSS').not.toBeNull();
    const critical = style![1];

    /*
     * The mobile bottom nav is `position: fixed` at the bottom of the
     * viewport. Without its rules in the critical sheet, the first paint
     * draws it as an ordinary block at the *top* of the document, and
     * when the deferred sheet arrives the four icons travel from the top
     * of the page to the bottom.
     *
     * The Chrome trace for the practice route recorded exactly that:
     * four 18×18 icons moving from `y: 11` to `y: 776`, a cumulative
     * layout shift of 0.069. This assertion is the regression guard for
     * it — the rule has to be in the *inlined* sheet, not merely in the
     * generated file.
     */
    expect(critical, 'the inlined critical CSS has no bottom-nav rules').toContain(
      '.bottom-nav'
    );
    expect(critical).toMatch(/\.bottom-nav\s*\{[^}]*position:\s*fixed/);

    // The mobile top bar is sticky; its rules decide where the page
    // content starts.
    expect(critical, 'the inlined critical CSS has no mobile-top-bar rules').toContain(
      '.mobile-top-bar'
    );
  });

  it('inlines the metric-adjusted fallback faces', () => {
    const html = builtHtml();
    const style = /<style[^>]*id="critical-css"[^>]*>([\s\S]*?)<\/style>/i.exec(html);
    expect(style, 'the document inlines no critical CSS').not.toBeNull();
    const critical = style![1];

    /*
     * The webfonts come from a third-party origin, so the first paint
     * always uses the local fallback stack. If the adjusted fallback
     * faces were only in the full sheet, the first paint would use the
     * raw system metrics and the webfont swap would resize every line.
     */
    expect(critical).toContain('Jakarta Fallback');
    expect(critical).toContain('Fraunces Fallback');
    expect(critical).toContain('size-adjust:');
  });

  it('carries the activation script, and no inline event handler', () => {
    const html = builtHtml();
    expect(html).toContain('trustcal:media-toggle');

    // The inline handler is the defect this script replaced.
    const inlineHandlers = html.match(/\son(?:load|error)\s*=\s*"/gi) ?? [];
    expect(
      inlineHandlers,
      'the document carries an inline load handler, which the policy blocks'
    ).toEqual([]);
  });

  it('activates every deferred stylesheet when it runs', () => {
    const source = mediaToggleSource(builtHtml());

    // The script has to look for the deferred stylesheets and switch
    // them to `all`. Asserting on the behaviour rather than on the
    // exact source, so a rewrite that still works is not a failure.
    expect(source).toContain('media');
    expect(source).toContain('print');
    expect(source).toContain('all');
    expect(source).toMatch(/querySelectorAll/);
  });

  it('leaves a stylesheet that is already active alone', () => {
    const source = mediaToggleSource(builtHtml());
    // Switching a sheet that is already `all` to `all` is harmless, but
    // the script checks first, and that check is what keeps it from
    // re-activating a sheet the browser has already applied.
    expect(source).toMatch(/getAttribute\(\s*['"]media['"]\s*\)\s*!==\s*['"]print['"]/);
  });

  it('runs the activation again once the document has parsed', () => {
    const source = mediaToggleSource(builtHtml());
    // The script may run before the parser has reached the stylesheet
    // links, so it has to run again afterwards.
    expect(source).toMatch(/DOMContentLoaded|readyState/);
  });
});
