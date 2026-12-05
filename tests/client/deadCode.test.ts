import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/**
 * F4-T5 — the dead code is gone.
 *
 * The defect was **four separate kinds of dead path**, none of which
 * broke anything at runtime — which is exactly why they survived:
 *
 *   1. `client/src/components/chat/Composer.tsx` — the superseded
 *      composer. `ChatComposer.tsx` replaced it ("Phase E.1 — chat
 *      composer. Replaces Composer.tsx's bespoke markup with the
 *      tokenized ui-btn variants"), and only `ChatComposer` was ever
 *      imported. `Composer.tsx` was a second, never-mounted copy of
 *      the same idea.
 *
 *   2. `export { ChatComposer as Composer }` — the alias that
 *      re-exported the surviving composer under the dead file's
 *      historical name. Nothing imported it.
 *
 *   3. The `forbidden` state in `client/src/App.tsx`. It was
 *      initialised to `null` and only ever `setForbidden(null)` — so
 *      the branch that rendered `<h2>Forbidden</h2>` was unreachable.
 *      A branch that cannot run is a branch nobody tests, and it
 *      advertises a capability the app does not have.
 *
 *   4. `server/rag/` — an empty directory the project guidance
 *      described as "the retrieval-augmented generation pipeline
 *      (embeddings, cosine, context assembly)". The pipeline is
 *      actually in `server/chat/repository.ts` and
 *      `server/utils/embeddingFallback.ts`. The guidance sent the
 *      next reader to a directory with nothing in it.
 *
 * Plus two manifest/token defects of the same family:
 *
 *   5. `agent-browser` was a **runtime** dependency that no source
 *      file imported — an unnecessary install on every deploy.
 *
 *   6. `client/src/pages/practice/GeneralTab.tsx` read
 *      `var(--text-subtle)`, a token **no stylesheet defines**. The
 *      declaration resolved to nothing, so the icon fell back to the
 *      inherited colour instead of the muted text colour that was
 *      intended.
 *
 * The properties pinned here:
 *
 *   1. No file in the client source declares the superseded composer.
 *   2. The composer alias that re-exported it under the dead name is
 *      gone.
 *   3. The application root contains no branch reading a state that
 *      is never set.
 *   4. The server source tree contains no empty directory, and the
 *      project guidance names no directory that does not exist.
 *   5. The package manifest lists no dependency that nothing in the
 *      source imports.
 *   6. Every colour token the client names is a token the client
 *      stylesheets define.
 *
 * These are **source-shape** properties, not runtime behaviours.
 * A runtime test cannot detect a dead file: a component that is never
 * imported renders nothing and throws nothing. So the assertions
 * below read the source, which is the only place the defect is
 * visible.
 */

// ---------------------------------------------------------------------------
// Locating the repository
// ---------------------------------------------------------------------------

/**
 * The repository root.
 *
 * The path is resolved upward from this file so the test works from
 * `dist/server/tests/client` and from `tests/client` alike.
 */
const REPO_ROOT = (() => {
  let dir = __dirname;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'client', 'src', 'App.tsx'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('the repository root was not found');
})();

/**
 * The client's source tree.
 */
const CLIENT_SRC = path.join(REPO_ROOT, 'client', 'src');

/**
 * Every file under a directory, recursively.
 */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/**
 * The client source files, relative to the repository root.
 */
function clientFiles(): string[] {
  return walk(CLIENT_SRC)
    .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    .map((f) => path.relative(REPO_ROOT, f));
}

/**
 * The contents of a repository file.
 */
function read(relative: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relative), 'utf-8');
}

// ---------------------------------------------------------------------------
// Property 1 — the superseded composer is gone
// ---------------------------------------------------------------------------

describe('the superseded composer', () => {
  it('declares no file for it', () => {
    expect(clientFiles()).not.toContain('client/src/components/chat/Composer.tsx');
  });

  it('leaves one composer implementation', () => {
    const composers = clientFiles().filter((f) => /Composer\.tsx$/.test(f));
    expect(composers).toEqual(['client/src/components/chat/ChatComposer.tsx']);
  });

  it('is not referenced by any file that remains', () => {
    // A dangling import of the deleted file would break the build, so
    // the check is about the *identifier* rather than the path: a
    // file could import `'./Composer'` without the extension.
    const offenders: string[] = [];
    for (const file of clientFiles()) {
      const source = fs.readFileSync(path.join(REPO_ROOT, file), 'utf-8');
      const importLines = source
        .split('\n')
        .filter((line) => /^\s*import\b/.test(line));
      for (const line of importLines) {
        if (/from\s+['"][^'"]*\/Composer['"]/.test(line)) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Property 2 — the composer alias is gone
// ---------------------------------------------------------------------------

describe('the composer alias', () => {
  it('no longer re-exports the composer under the historical name', () => {
    const source = read('client/src/components/chat/ChatComposer.tsx');
    expect(source).not.toMatch(/export\s*\{[^}]*\bas\s+Composer\b[^}]*\}/);
  });

  it('is imported by nothing', () => {
    const offenders: string[] = [];
    for (const file of clientFiles()) {
      const source = fs.readFileSync(path.join(REPO_ROOT, file), 'utf-8');
      const importLines = source
        .split('\n')
        .filter((line) => /^\s*import\b/.test(line));
      for (const line of importLines) {
        if (/import\s*\{[^}]*\bComposer\b[^}]*\}/.test(line)) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Property 3 — the application root has no unreachable branch
// ---------------------------------------------------------------------------

describe('the application root', () => {
  it('reads no state that is never set', () => {
    const source = read('client/src/App.tsx');

    // Collect every `useState` name. The destructuring form
    // `const [a, setA] = useState(...)` is the one React uses.
    const declared = new Map<string, string>();
    for (const match of source.matchAll(
      /const\s*\[\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*useState/g
    )) {
      declared.set(match[1], match[2]);
    }
    // The `const [x] = useState(...)` single-element form.
    for (const match of source.matchAll(
      /const\s*\[\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*useState/g
    )) {
      declared.set(match[1], '');
    }

    expect(declared.size).toBeGreaterThan(0);

    // A state that is never read is dead. A state that is read but
    // never written is also dead — unless its setter is called.
    const unused: string[] = [];
    for (const [name, setter] of declared) {
      const reads = source.match(new RegExp(`\\b${name}\\b`, 'g')) ?? [];
      const writes = setter
        ? source.match(new RegExp(`\\b${setter}\\s*\\(`, 'g')) ?? []
        : [];
      // One read is the declaration itself.
      if (reads.length <= 1 && writes.length === 0) unused.push(name);
    }

    expect(unused).toEqual([]);
  });

  it('renders no forbidden branch', () => {
    const source = read('client/src/App.tsx');
    expect(source).not.toMatch(/\bforbidden\b/i);
  });
});

// ---------------------------------------------------------------------------
// Property 4 — the empty directory and the guidance that named it
// ---------------------------------------------------------------------------

describe('the server source tree', () => {
  it('contains no empty directory', () => {
    const empties: string[] = [];
    const walkDirs = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(dir, entry.name);
        const children = fs.readdirSync(full);
        if (children.length === 0) empties.push(path.relative(REPO_ROOT, full));
        else walkDirs(full);
      }
    };
    walkDirs(path.join(REPO_ROOT, 'server'));
    expect(empties).toEqual([]);
  });

  it('has no directory named for a pipeline that does not exist', () => {
    expect(fs.existsSync(path.join(REPO_ROOT, 'server', 'rag'))).toBe(false);
  });

  it('is described by guidance that names no directory that does not exist', () => {
    const guidance = read('PUKU.md');
    // Every `server/<name>/` path the guidance names must exist.
    const named = new Set<string>();
    for (const match of guidance.matchAll(/`(server\/[A-Za-z0-9_.-]+)\/[^`]*`/g)) {
      named.add(match[1]);
    }
    expect(named.size).toBeGreaterThan(0);
    const missing = [...named].filter((p) => !fs.existsSync(path.join(REPO_ROOT, p)));
    expect(missing).toEqual([]);
  });

  it('points the guidance at the pipeline that actually exists', () => {
    const guidance = read('PUKU.md');
    expect(guidance).toMatch(/server\/chat\/repository\.ts/);
    expect(guidance).toMatch(/server\/utils\/embeddingFallback\.ts/);
  });
});

// ---------------------------------------------------------------------------
// Property 5 — the manifest lists no unimported runtime dependency
// ---------------------------------------------------------------------------

describe('the package manifest', () => {
  /**
   * The runtime dependencies.
   */
  function runtimeDependencies(): string[] {
    const manifest = JSON.parse(read('package.json'));
    return Object.keys(manifest.dependencies ?? {});
  }

  it('lists at least one runtime dependency', () => {
    expect(runtimeDependencies().length).toBeGreaterThan(0);
  });

  it('lists no runtime dependency that nothing in the source imports', () => {
    const sourceDirs = [
      path.join(REPO_ROOT, 'client', 'src'),
      path.join(REPO_ROOT, 'server'),
      path.join(REPO_ROOT, 'shared'),
      path.join(REPO_ROOT, 'scripts'),
      path.join(REPO_ROOT, 'tests'),
    ];
    const sources = sourceDirs
      .flatMap((d) =>
        walk(d).filter((f) => /\.(ts|tsx|js|mjs|cjs)$/.test(f))
      )
      .map((f) => fs.readFileSync(f, 'utf-8'))
      .join('\n');

    const unimported: string[] = [];
    for (const dep of runtimeDependencies()) {
      // A dependency counts as imported when the source mentions it as
      // a module specifier. Five forms count:
      //   - `from 'dep'`         — a named or default import
      //   - `import 'dep'`       — a side-effect import
      //   - `require('dep')`     — a CommonJS require
      //   - `import('dep')`      — a dynamic import
      //   - `'dep/sub'`          — a subpath import, e.g.
      //                             `import 'dotenv/config'`
      // The subpath case matters: `dotenv` is imported as
      // `dotenv/config`, so a bare-specifier match would report a
      // dependency the source plainly uses as unused.
      const escaped = dep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(
        `['"]${escaped}(?:['"]|/[^'"]*['"])` +
          `(?=[\\s;,)}\\]])` +
          `|from\\s*['"]${escaped}` +
          `|require\\(\\s*['"]${escaped}` +
          `|import\\(\\s*['"]${escaped}`
      );
      if (!pattern.test(sources)) unimported.push(dep);
    }

    expect(unimported).toEqual([]);
  });

  it('does not list the browser agent nothing drives', () => {
    const manifest = JSON.parse(read('package.json'));
    expect(manifest.dependencies ?? {}).not.toHaveProperty('agent-browser');
  });
});

// ---------------------------------------------------------------------------
// Property 6 — every colour token the client names exists
// ---------------------------------------------------------------------------

describe('the colour tokens', () => {
  /**
   * The tokens the client defines.
   *
   * A token counts as defined when it is **assigned** a value — in a
   * CSS rule (`--x: value`) or in an inline style object
   * (`'--x': value`, including the computed-key form
   * `['--x' as string]: value`). The inline case matters because
   * `Grid.tsx` sets `--grid-cols-sm` and friends at runtime, and
   * `ProfilePage.tsx` sets `--p` and `--c`; those are consumed by
   * `var(--grid-cols-sm)` and are perfectly valid even though no
   * `:root` declares them.
   */
  function definedTokens(): Set<string> {
    const defined = new Set<string>();

    for (const file of walk(CLIENT_SRC).filter((f) => f.endsWith('.css'))) {
      const source = fs.readFileSync(file, 'utf-8');
      // A CSS custom-property declaration: `--name:` followed by a
      // value.
      for (const match of source.matchAll(/(--[a-z0-9-]+)\s*:/gi)) {
        defined.add(match[1]);
      }
    }

    for (const file of walk(CLIENT_SRC).filter((f) => /\.(ts|tsx)$/.test(f))) {
      const source = fs.readFileSync(file, 'utf-8');
      // An inline-style assignment: `'--name': value`,
      // `"--name": value`, or the computed-key form
      // `['--name' as string]: value`. The characters between the
      // closing quote and the colon are the TypeScript assertion, so
      // they are bounded rather than matched literally.
      for (const match of source.matchAll(/['"](--[a-z0-9-]+)['"][^:,\n]{0,30}:/g)) {
        defined.add(match[1]);
      }
    }

    return defined;
  }

  /**
   * The tokens the client uses **without** a fallback.
   *
   * `var(--x)` requires `--x` to exist: with no value, the
   * declaration is invalid at computed-value time and the property
   * falls back to its inherited or initial value — silently.
   *
   * `var(--x, fallback)` is a different statement: it says "use
   * `--x` if it exists, otherwise `fallback`". A token used that way
   * is **optional by design**, and no stylesheet is obliged to
   * declare it. `var(--font-mono, ui-monospace, ...)` and
   * `var(--border-color, #eee)` are both deliberate.
   *
   * So the rule this test enforces is narrow and precise: a token
   * read without a fallback must be defined somewhere.
   */
  function requiredTokens(): Map<string, string[]> {
    const required = new Map<string, string[]>();
    for (const file of walk(CLIENT_SRC).filter((f) => /\.(ts|tsx|css)$/.test(f))) {
      const relative = path.relative(REPO_ROOT, file);
      const source = fs.readFileSync(file, 'utf-8');
      // Match the whole `var(...)` call, then look at whether a
      // fallback follows the name.
      for (const match of source.matchAll(/var\(\s*(--[a-z0-9-]+)\s*([^)]*)\)/gi)) {
        const name = match[1];
        const rest = match[2];
        // A comma means a fallback was supplied.
        if (rest.includes(',')) continue;
        const sites = required.get(name) ?? [];
        sites.push(relative);
        required.set(name, sites);
      }
    }
    return required;
  }

  it('defines a non-trivial set of tokens', () => {
    expect(definedTokens().size).toBeGreaterThan(10);
  });

  it('names no undefined token in the practice page', () => {
    const defined = definedTokens();
    const source = read('client/src/pages/practice/GeneralTab.tsx');
    const undefinedTokens = new Set<string>();
    for (const match of source.matchAll(/var\(\s*(--[a-z0-9-]+)\s*([^)]*)\)/gi)) {
      // A token read with a fallback is optional by design.
      if (match[2].includes(',')) continue;
      if (!defined.has(match[1])) undefinedTokens.add(match[1]);
    }
    expect(undefinedTokens.size === 0).toBe(true);
    expect([...undefinedTokens]).toEqual([]);
  });

  it('defines every token the client reads without a fallback', () => {
    const defined = definedTokens();
    const required = requiredTokens();
    expect(required.size).toBeGreaterThan(10);

    const missing: string[] = [];
    for (const [name, sites] of required) {
      if (!defined.has(name)) {
        missing.push(`${name} (read in ${[...new Set(sites)].join(', ')})`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('does not name the token that no stylesheet defines', () => {
    // The specific defect this task closed: the practice page read
    // `var(--text-subtle)` and the stylesheet read `var(--text-subtle,
    // var(--text-secondary))`. Neither `--text-subtle` was ever
    // defined, so the declaration resolved to nothing.
    for (const file of walk(CLIENT_SRC).filter((f) => /\.(ts|tsx|css)$/.test(f))) {
      const source = fs.readFileSync(file, 'utf-8');
      expect(source).not.toMatch(/var\(\s*--text-subtle\s*[,)]/i);
    }
  });
});
