import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * The route-prefetch script in the built document.
 *
 * ## Why this exists
 *
 * The route chunk and its shared dependencies are preloaded from an
 * inline script in the document head, so they download alongside the
 * entry chunk instead of after it.
 *
 * They are preloaded at **low** priority, and that priority is load-
 * bearing. The preloads and the entry chunk are requested at the same
 * moment and compete for the same link. The entry chunk is on the
 * critical path of the first paint from the first byte; the route chunk
 * cannot render until the entry chunk has been downloaded, parsed and
 * executed, so it is not on the critical path *before* that point.
 *
 * Measured on the practice route:
 *
 *   - dependencies at `low`    → entry chunk 1119 ms, first paint 1903 ms
 *   - dependencies at `auto`   → entry chunk 1892 ms, first paint 2777 ms
 *
 * The bytes were identical. Only the scheduling changed.
 *
 * ## The defect this test catches
 *
 * The priority reached the document through a placeholder, and
 * `String.prototype.replace` with a *string* pattern replaces only the
 * **first** occurrence. The placeholder appeared twice — once as the
 * fallback inside the `preload()` helper and once at the call site that
 * passes the dependency priority — so the second one survived the
 * substitution.
 *
 * The dependency preloads were therefore created with
 * `fetchPriority = '__PREFETCH_PRIORITY__'`, which is not a valid
 * priority. The browser ignored it and gave those requests the default
 * priority, which is the slow case above.
 *
 * The failure is invisible in the source and visible only in the
 * network, so it is pinned here: no placeholder may survive into the
 * built document, and every preload must carry a real priority.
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
 * The source of the route-prefetch script, taken from the document.
 */
function prefetchSource(html: string): string {
  const m = /<script[^>]*id="trustcal:route-prefetch"[^>]*>([\s\S]*?)<\/script>/i.exec(
    html
  );
  expect(m, 'the built document has no route-prefetch script').not.toBeNull();
  return m![1];
}

describe('the route prefetch in the built document', () => {
  beforeAll(() => {
    execFileSync(
      process.execPath,
      [
        path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
        'build',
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

  it('leaves no unsubstituted placeholder behind', () => {
    const source = prefetchSource(builtHtml());

    // Every placeholder the build substitutes. A survivor of any of them
    // is a value the document was never meant to carry.
    const placeholders = [
      '__ROUTE_CHUNK_MAP__',
      '__ROUTE_CHUNK_DEPS__',
      '__PREFETCH_PRIORITY__',
      '__ROUTE_CHUNK_PRIORITY__',
    ];

    for (const placeholder of placeholders) {
      expect(
        source.includes(placeholder),
        `the route-prefetch script still contains ${placeholder}; a substitution was missed`
      ).toBe(false);
    }
  });

  it('gives every preload a real priority', () => {
    const source = prefetchSource(builtHtml());

    // The priorities the browser accepts. Anything else is ignored, and
    // an ignored priority means the default one — which is the slow case.
    const valid = ['high', 'low', 'auto'];

    const assignments = source.match(/fetchPriority\s*=\s*([^;]+);/g) ?? [];
    expect(
      assignments.length,
      'the prefetch script never sets a fetch priority'
    ).toBeGreaterThan(0);

    for (const assignment of assignments) {
      const value = assignment.replace(/^fetchPriority\s*=\s*/, '').replace(/;\s*$/, '');
      // The value is either a literal priority or a variable that was
      // already substituted with one. Either way it has to be a real
      // priority by the time it reaches the browser.
      if (/^[a-z]+$/.test(value)) {
        expect(
          valid,
          `the prefetch script assigns the invalid priority "${value}"`
        ).toContain(value);
      }
    }
  });

  it('does not give the route chunk a higher priority than its dependencies', () => {
    const source = prefetchSource(builtHtml());

    /*
     * The route chunk is the page, so raising its priority looks like the
     * obvious move. It was measured and it is worse: the entry chunk is on
     * the critical path of *every* route, and taking the link from it
     * delays the point at which the route chunk can even be requested.
     *
     * The route chunk may be raised on its own, but only if the
     * dependencies are raised with it — otherwise the dependencies, which
     * the route chunk needs before it can render, are the ones that lose
     * the link.
     */
    const depPriority = /preload\(deps\[i\],\s*'([^']+)'\)/.exec(source)?.[1];
    const routePriority = /preload\(MAP\[route\],\s*'([^']+)'\)/.exec(source)?.[1];

    expect(depPriority, 'the dependency priority is not set at the call site').toBeDefined();
    expect(routePriority, 'the route chunk priority is not set at the call site').toBeDefined();

    const rank: Record<string, number> = { high: 3, auto: 2, low: 1 };
    expect(
      rank[routePriority as string] <= rank[depPriority as string],
      `the route chunk is preloaded at "${routePriority}" while its dependencies are at ` +
        `"${depPriority}"; the chunk that needs the dependencies would be waiting for them`
    ).toBe(true);
  });

  it('preloads the dependencies before the route chunk', () => {
    const source = prefetchSource(builtHtml());

    // The dependencies are needed *before* the route chunk can render, so
    // they are asked for first. The order sets the queue order within a
    // queue that is already waiting.
    const depIndex = source.indexOf('preload(deps[i]');
    const routeIndex = source.indexOf('preload(MAP[route]');

    expect(depIndex, 'the dependencies are not preloaded').toBeGreaterThanOrEqual(0);
    expect(routeIndex, 'the route chunk is not preloaded').toBeGreaterThanOrEqual(0);
    expect(depIndex).toBeLessThan(routeIndex);
  });
});
