#!/usr/bin/env node
/**
 * A contrast calculator for the client's tokens.
 *
 * Reads the token values out of `client/src/styles/global.css` for both
 * themes, resolves the aliases, composites the translucent backgrounds
 * over their base surface, and reports the contrast ratio of each
 * text token against each surface it is used on.
 *
 * This is a **reporting tool**: the assertions live in
 * `tests/client/contrast.test.ts`, which computes the same ratios.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CSS = fs.readFileSync(
  path.join(ROOT, 'client', 'src', 'styles', 'global.css'),
  'utf-8'
);

// ---------------------------------------------------------------------------
// Colour maths
// ---------------------------------------------------------------------------

/**
 * Parses `#rgb`, `#rrggbb`, `rgb(...)` and `rgba(...)`.
 */
function parseColor(value) {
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
function luminance(c) {
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b)
  );
}

/**
 * Composites a translucent colour over an opaque one.
 */
function over(fg, bg) {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

/**
 * The contrast ratio between two opaque colours.
 */
function ratio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

// ---------------------------------------------------------------------------
// Reading the stylesheet
// ---------------------------------------------------------------------------

/**
 * The `:root` block and the dark theme's block.
 */
function blocks() {
  // The light theme's tokens are the ones in the first `:root { … }`.
  const rootStart = CSS.indexOf(':root {');
  const rootEnd = CSS.indexOf('\n}', rootStart);
  const light = CSS.slice(rootStart, rootEnd);

  // The dark theme's tokens are in a block that also sets `--bg`.
  const darkMatch = CSS.match(
    /(?:\[data-theme=['"]dark['"]\]|:root\[data-theme=['"]dark['"]\])\s*\{[\s\S]*?\n\}/
  );
  const dark = darkMatch ? darkMatch[0] : '';

  return { light, dark };
}

/**
 * The token values in one block.
 */
function tokens(block) {
  const out = new Map();
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(block)) !== null) {
    out.set(m[1], m[2].trim());
  }
  return out;
}

/**
 * Resolves a token to an opaque colour, following aliases and
 * compositing translucent values over the base surface.
 */
function resolve(name, table, base, seen = new Set()) {
  if (seen.has(name)) return null;
  seen.add(name);
  const raw = table.get(name);
  if (raw === undefined) return null;

  // An alias: `var(--other)`.
  const alias = raw.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/i);
  if (alias) return resolve(alias[1], table, base, seen);

  const color = parseColor(raw);
  if (!color) return null;
  if (color.a >= 1) return color;
  return over(color, base);
}

/**
 * The colour of a token in one theme.
 */
function tokenColor(name, table, base) {
  return resolve(name, table, base);
}

const { light, dark } = blocks();
const lightTokens = tokens(light);
const darkTokens = tokens(dark);

const lightBase = parseColor(lightTokens.get('--bg'));
const darkBase = parseColor(darkTokens.get('--bg'));

/**
 * The pairs to report: the text colour against the background it sits
 * on.
 *
 * The four evidence chips are listed first because they are the pairs
 * F4-T6 corrected. The rest are the other surfaces the same tokens are
 * used on — correcting one pairing must not break another.
 */
const PAIRS = [
  ['--evidence-paraphrase', '--evidence-paraphrase-subtle'],
  ['--evidence-secondary', '--evidence-secondary-subtle'],
  ['--evidence-synthesis', '--evidence-synthesis-subtle'],
  ['--evidence-direct', '--evidence-direct-subtle'],
  ['--text-tertiary', '--surface-secondary'],
  ['--text-secondary', '--surface-secondary'],
  ['--text-tertiary', '--bg'],
  ['--text-tertiary', '--surface'],
  ['--accent-ai', '--bg'],
  ['--accent-ai', '--surface'],
  ['--accent-ai', '--surface-secondary'],
  ['--warning', '--bg'],
  ['--warning', '--surface'],
  ['--warning', '--surface-secondary'],
  ['--warning', '--warning-subtle'],
  ['--success', '--bg'],
  ['--success', '--surface'],
  ['--success', '--success-subtle'],
  ['--accent', '--surface'],
  ['--accent', '--accent-soft'],
  ['--accent', '--accent-subtle'],
  ['--danger', '--bg'],
  ['--text-primary', '--bg'],
  ['--text-primary', '--surface'],
  ['--text-primary', '--surface-secondary'],
];

function report(themeName, table, base) {
  console.log(`\n=== ${themeName} ===`);
  let failures = 0;
  for (const [fgName, bgName] of PAIRS) {
    const fg = tokenColor(fgName, table, base);
    // The chip's background is the subtle colour over the page.
    const bgRaw = table.get(bgName);
    if (!fg || !bgRaw) {
      console.log(`  ${fgName} on ${bgName}: (not resolvable)`);
      failures += 1;
      continue;
    }
    const bgColor = parseColor(bgRaw);
    const composed = bgColor.a >= 1 ? bgColor : over(bgColor, base);
    const r = ratio(fg, composed);
    const ok = r >= 4.5 ? 'PASS' : 'FAIL';
    if (!ok) failures += 1;
    console.log(
      `  ${fgName.padEnd(24)} on ${bgName.padEnd(28)} = ${r.toFixed(2)}:1  ${ok}`
    );
  }
  return failures;
}

const lightFailures = report('light', lightTokens, lightBase);
const darkFailures = report('dark', darkTokens, darkBase);

console.log(
  `\n${lightFailures + darkFailures === 0 ? 'All pairs pass.' : `${lightFailures + darkFailures} pair(s) below 4.5:1.`}`
);

process.exit(lightFailures + darkFailures === 0 ? 0 : 1);
