import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * F4-T6 — every token the interface renders as text meets the
 * threshold against the surfaces it sits on.
 *
 * The defect: four evidence chips and one text token failed the
 * 4.5:1 threshold for body text in the light theme.
 *
 *   --evidence-paraphrase  2.74:1   (the amber accent)
 *   --evidence-secondary   3.82:1   (the warning token)
 *   --evidence-synthesis   4.16:1
 *   --evidence-direct      4.35:1
 *   --text-tertiary        4.32:1   on --surface-secondary (both themes)
 *
 * The chips' backgrounds are translucent — a 10%-alpha tint of the
 * chip's own colour over the page — so the effective background is
 * the tint composited over `--bg`. The ratio is computed against
 * **that**, not against the tint's nominal colour: a tint at 10%
 * alpha is very close to the page behind it, and measuring against
 * the un-composited value would overstate the contrast.
 *
 * A chip that fails at 4.35:1 is a chip whose label a reader with
 * low vision cannot read. The chip is the *only* thing that says
 * whether the material was quoted or paraphrased, so a chip that
 * cannot be read is an attribution the reader cannot check.
 *
 * The properties pinned here:
 *
 *   1. The paraphrase chip's text measures at least 4.5:1 against its
 *      own background in the light theme.
 *   2. The secondary and synthesis chips' text each measure at least
 *      4.5:1 against their own backgrounds in the light theme.
 *   3. The direct chip's text measures at least 4.5:1 too — it was
 *      failing by a margin too small to leave alone.
 *   4. The low-emphasis text token measures at least 4.5:1 against
 *      the secondary surface in both themes.
 *   5. Every token checked still passes against the *other* surface
 *      it is used on — correcting one pairing must not break
 *      another.
 */

// ---------------------------------------------------------------------------
// Colour maths
// ---------------------------------------------------------------------------

/**
 * A colour, with an alpha channel.
 */
interface Color {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * Parses `#rgb`, `#rrggbb`, `rgb(...)` and `rgba(...)`.
 */
function parseColor(value: string): Color | null {
  const v = value.trim();
  if (v.startsWith('#')) {
    const hex = v.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }
  const m = v.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1].split(',').map((p) => p.trim());
  return {
    r: parseFloat(parts[0]),
    g: parseFloat(parts[1]),
    b: parseFloat(parts[2]),
    a: parts.length > 3 ? parseFloat(parts[3]) : 1,
  };
}

/**
 * The relative luminance of a colour.
 */
function luminance(c: Color): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b)
  );
}

/**
 * The contrast ratio between two opaque colours.
 */
function contrastRatio(a: Color, b: Color): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Composites a translucent colour over an opaque one.
 */
function composite(fg: Color, bg: Color): Color {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

// ---------------------------------------------------------------------------
// Reading the stylesheet
// ---------------------------------------------------------------------------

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
 * The token declarations in one `:root`/theme block.
 */
function declarationsIn(block: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    out.set(m[1], m[2].trim());
  }
  return out;
}

/**
 * The light theme's tokens — the first `:root { … }` block.
 */
function lightTokens(): Map<string, string> {
  const start = CSS.indexOf(':root {');
  const end = CSS.indexOf('\n}', start);
  expect(start).toBeGreaterThanOrEqual(0);
  return declarationsIn(CSS.slice(start, end));
}

/**
 * The dark theme's tokens — the block that sets `--bg` for the dark
 * theme.
 */
function darkTokens(): Map<string, string> {
  const match = CSS.match(
    /(?:\[data-theme=['"]dark['"]\]|:root\[data-theme=['"]dark['"]\])\s*\{[\s\S]*?\n\}/
  );
  expect(match).not.toBeNull();
  return declarationsIn(match![0]);
}

/**
 * Resolves a token to an opaque colour in one theme, following
 * aliases and compositing translucent values over the theme's base
 * surface.
 */
function resolve(
  name: string,
  table: Map<string, string>,
  base: Color,
  seen = new Set<string>()
): Color | null {
  if (seen.has(name)) return null;
  seen.add(name);
  const raw = table.get(name);
  if (raw === undefined) return null;

  const alias = raw.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/i);
  if (alias) return resolve(alias[1], table, base, seen);

  const color = parseColor(raw);
  if (!color) return null;
  return color.a >= 1 ? color : composite(color, base);
}

/**
 * The theme's base surface.
 */
function baseOf(table: Map<string, string>): Color {
  const bg = table.get('--bg');
  expect(bg).toBeDefined();
  const parsed = parseColor(bg!);
  expect(parsed).not.toBeNull();
  return parsed!;
}

/**
 * The contrast between a text token and the surface it sits on.
 *
 * When the surface is one of the translucent `*-subtle` tints, it is
 * composited over the theme's base first — a 10%-alpha tint is
 * almost the page behind it, and measuring against the tint's
 * nominal colour would overstate the contrast.
 */
function ratioBetween(
  textToken: string,
  surfaceToken: string,
  table: Map<string, string>,
  base: Color
): number {
  const fg = resolve(textToken, table, base);
  expect(fg, `${textToken} does not resolve`).not.toBeNull();

  const surfaceRaw = table.get(surfaceToken);
  expect(surfaceRaw, `${surfaceToken} is not declared`).toBeDefined();
  const surface = parseColor(surfaceRaw!);
  expect(surface, `${surfaceToken} does not parse`).not.toBeNull();
  const composed = surface!.a >= 1 ? surface! : composite(surface!, base);

  return contrastRatio(fg!, composed);
}

/**
 * The threshold for body text.
 */
const THRESHOLD = 4.5;

// ---------------------------------------------------------------------------
// The evidence chips
// ---------------------------------------------------------------------------

describe('the evidence chips', () => {
  it('renders the paraphrase chip at or above the threshold in the light theme', () => {
    const table = lightTokens();
    const ratio = ratioBetween(
      '--evidence-paraphrase',
      '--evidence-paraphrase-subtle',
      table,
      baseOf(table)
    );
    expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
  });

  it('renders the secondary chip at or above the threshold in the light theme', () => {
    const table = lightTokens();
    const ratio = ratioBetween(
      '--evidence-secondary',
      '--evidence-secondary-subtle',
      table,
      baseOf(table)
    );
    expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
  });

  it('renders the synthesis chip at or above the threshold in the light theme', () => {
    const table = lightTokens();
    const ratio = ratioBetween(
      '--evidence-synthesis',
      '--evidence-synthesis-subtle',
      table,
      baseOf(table)
    );
    expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
  });

  it('renders the direct chip at or above the threshold in the light theme', () => {
    const table = lightTokens();
    const ratio = ratioBetween(
      '--evidence-direct',
      '--evidence-direct-subtle',
      table,
      baseOf(table)
    );
    expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
  });

  it('renders every chip at or above the threshold in the dark theme', () => {
    const table = darkTokens();
    const base = baseOf(table);
    const chips = [
      '--evidence-paraphrase',
      '--evidence-secondary',
      '--evidence-synthesis',
      '--evidence-direct',
    ];
    for (const chip of chips) {
      const ratio = ratioBetween(chip, `${chip}-subtle`, table, base);
      expect(ratio, `${chip} in the dark theme`).toBeGreaterThanOrEqual(THRESHOLD);
    }
  });
});

// ---------------------------------------------------------------------------
// The low-emphasis text token
// ---------------------------------------------------------------------------

describe('the low-emphasis text token', () => {
  it('measures at or above the threshold against the secondary surface in the light theme', () => {
    const table = lightTokens();
    const ratio = ratioBetween('--text-tertiary', '--surface-secondary', table, baseOf(table));
    expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
  });

  it('measures at or above the threshold against the secondary surface in the dark theme', () => {
    const table = darkTokens();
    const ratio = ratioBetween('--text-tertiary', '--surface-secondary', table, baseOf(table));
    expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
  });

  it('still measures at or above the threshold against the page in both themes', () => {
    // Correcting the pairing with the secondary surface must not
    // break the pairing with the page.
    for (const table of [lightTokens(), darkTokens()]) {
      const ratio = ratioBetween('--text-tertiary', '--bg', table, baseOf(table));
      expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
    }
  });
});

// ---------------------------------------------------------------------------
// The tokens the correction must not break
// ---------------------------------------------------------------------------

describe('the accent token', () => {
  it('is left alone, because it already meets the threshold', () => {
    // The task named the accent as one of the tokens to darken, and
    // then said the accent already meets the threshold. This is the
    // assertion that keeps those two statements apart: the accent is
    // checked, and it passes, and so a future contributor does not
    // "fix" it a second time.
    for (const table of [lightTokens(), darkTokens()]) {
      const ratio = ratioBetween('--accent', '--surface', table, baseOf(table));
      expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
    }
  });

  it('keeps the value it had before the correction', () => {
    // "Left alone" has to mean left alone, not merely "still passing".
    //
    // A threshold assertion cannot enforce that on its own: on a light
    // surface, *darkening* a colour raises its contrast, so a second
    // "fix" that made `--accent` darker would still pass every ratio
    // check while changing a brand colour nobody asked to change. The
    // value is pinned so that change is caught.
    //
    // `--accent` is a different token from `--accent-ai`: the former is
    // the indigo-slate brand primary, the latter the amber AI axis. The
    // task corrected the amber and left the brand primary alone.
    expect(lightTokens().get('--accent')).toBe('#3D4E6B');
    expect(darkTokens().get('--accent')).toBe('#8AA0C0');
  });
});

describe('the tokens the correction must not break', () => {
  it('keeps the secondary text token passing on the secondary surface', () => {
    for (const table of [lightTokens(), darkTokens()]) {
      const ratio = ratioBetween(
        '--text-secondary',
        '--surface-secondary',
        table,
        baseOf(table)
      );
      expect(ratio).toBeGreaterThanOrEqual(THRESHOLD);
    }
  });

  it('keeps the primary text token passing on every surface', () => {
    for (const table of [lightTokens(), darkTokens()]) {
      for (const surface of ['--bg', '--surface', '--surface-secondary']) {
        const ratio = ratioBetween('--text-primary', surface, table, baseOf(table));
        expect(ratio, `--text-primary on ${surface}`).toBeGreaterThanOrEqual(THRESHOLD);
      }
    }
  });

  it('keeps the corrected tokens passing on every other surface they sit on', () => {

    // Correcting a token against the surface it failed on must not
    // break it on the surfaces it already passed on. These are the
    // pairings the stylesheet actually uses.
    const surfaces: Record<string, string[]> = {
      '--accent-ai': ['--bg', '--surface', '--surface-secondary'],
      '--warning': ['--bg', '--surface', '--surface-secondary', '--warning-subtle'],
      '--success': ['--bg', '--surface', '--success-subtle'],
      '--text-tertiary': ['--bg', '--surface', '--surface-secondary'],
    };
    for (const table of [lightTokens(), darkTokens()]) {
      const base = baseOf(table);
      for (const [token, list] of Object.entries(surfaces)) {
        for (const surface of list) {
          const ratio = ratioBetween(token, surface, table, base);
          expect(ratio, `${token} on ${surface}`).toBeGreaterThanOrEqual(THRESHOLD);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Text painted on an accent-filled surface
// ---------------------------------------------------------------------------

/**
 * A rule that fills a surface with `--accent` and paints a *literal*
 * white on it is a defect the token matrix cannot see, because the
 * matrix only checks declared token pairings. `color: #fff` on
 * `background: var(--accent)` is invisible to `--primary-text`'s
 * ratios — and the two rules that did it (`.audiobook-toggle.active`
 * and `.listen-button.is-playing`) measured 2.67:1 in the dark theme,
 * where the accent inverts to a light blue-grey.
 *
 * Two assertions close this:
 *
 *   1. `--primary-text` on `--accent` meets the threshold in *both*
 *      themes. This is the pairing the fixed rules use.
 *   2. No rule in either stylesheet paints a literal white on an
 *      accent-filled surface. This catches the defect at its source,
 *      so a future rule cannot reintroduce it in a class the matrix
 *      has never heard of.
 */
describe('text on an accent-filled surface', () => {
  it('renders the primary-on-accent pairing at or above the threshold in both themes', () => {
    for (const table of [lightTokens(), darkTokens()]) {
      const ratio = ratioBetween('--primary-text', '--accent', table, baseOf(table));
      expect(ratio, '--primary-text on --accent').toBeGreaterThanOrEqual(THRESHOLD);
    }
  });

  it('would fail if the accent and the text were paired by literal colour', () => {
    // The defect's shape, pinned so the fix is not "the accent is
    // dark enough that white works". A literal white on the dark
    // theme's accent is *not* readable — which is why the rule must
    // use a token that inverts with the theme.
    const table = darkTokens();
    const base = baseOf(table);
    const accent = resolve('--accent', table, base);
    const white = parseColor('#fff');
    expect(accent).not.toBeNull();
    expect(white).not.toBeNull();
    expect(contrastRatio(white!, accent!)).toBeLessThan(THRESHOLD);
  });

  it('never paints a literal white on an accent-filled surface', () => {
    // Every stylesheet the client imports.
    const stylesheets = [
      path.join(REPO_ROOT, 'client', 'src', 'styles', 'global.css'),
      path.join(REPO_ROOT, 'client', 'src', 'components', 'ui', 'styles.css'),
    ];

    // A rule body, with its selectors.
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    let checked = 0;

    for (const file of stylesheets) {
      if (!fs.existsSync(file)) continue;
      const source = fs.readFileSync(file, 'utf-8');
      while ((m = ruleRe.exec(source)) !== null) {
        const selector = m[1].trim();
        const body = m[2];
        // Only the rules that fill the surface with the accent.
        if (!/background\s*:\s*var\(\s*--accent\s*\)/.test(body)) continue;
        checked += 1;
        expect(
          /color\s*:\s*#(?:fff|ffffff|FFF|FFFFFF)\s*;/.test(body),
          `${selector} paints a literal white on --accent`
        ).toBe(false);
        expect(
          /color\s*:\s*white\s*;/.test(body),
          `${selector} paints a literal white on --accent`
        ).toBe(false);
      }
    }

    // The two rules this exists for must still be found — otherwise
    // the assertion above would pass vacuously.
    expect(checked).toBeGreaterThanOrEqual(2);
  });
});

