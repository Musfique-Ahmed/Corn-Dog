/**
 * Inject a `<link rel="modulepreload">` for the **current route's** chunk.
 *
 * ## The problem this solves
 *
 * The pages are lazy-loaded, so the browser only learns a route chunk's
 * URL after the entry chunk has been downloaded, parsed and executed. The
 * request for the route chunk therefore follows the entry chunk instead of
 * overlapping with it:
 *
 *     entry.js ──► route.js ──► /api/... ──► paint
 *
 * On a throttled mobile connection that chain was measured at 6.8s before
 * the largest contentful paint appeared.
 *
 * ## Why a preload and not a runtime `import()`
 *
 * A runtime prefetch cannot work: the entry chunk is what has to download
 * and execute before any of its code can run, so a prefetch issued from the
 * entry chunk is still issued *after* the entry chunk has landed. Measured:
 * the runtime prefetch moved the LCP by nothing.
 *
 * ## Why the route is resolved in the document, not at build time
 *
 * The route is named by the URL's **hash** (`/#/practice`). The server
 * never sees a hash — the browser sends only `/` — so the build cannot know
 * which route a visitor will open, and a hash change does not reload the
 * document.
 *
 * A tiny inline script in the head reads `location.hash` and injects the
 * preload for that one chunk. It runs before the entry chunk is even
 * requested, so the route chunk downloads in parallel with the entry.
 *
 * ## Why only ONE chunk is preloaded
 *
 * Preloading every route chunk was measured and it made things worse: the
 * LCP went from 6.9s to 8.7s, because fifteen chunks competed with the
 * entry chunk for bandwidth on a connection that has very little of it.
 * One chunk is a small, targeted win; fifteen are a crowd.
 *
 * ## Why the route chunk's own dependencies are preloaded too
 *
 * A route chunk statically imports the shared components it uses — the
 * page shell, the tabs, the table. Vite puts those in their own chunk,
 * and the browser only learns the chunk's URL when the route chunk has
 * been downloaded, parsed and executed. The shared chunk therefore
 * followed the route chunk instead of overlapping with it, and the page
 * could not render until the last of them had arrived:
 *
 *     entry.js ──► route.js ──► PageShell.js ──► paint
 *
 * Preloading the dependencies alongside the route chunk removes that
 * step. They are a handful of small chunks, they are needed by the route
 * chunk that was already being preloaded, and they would otherwise have
 * been fetched in series with it.
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BOOTSTRAP_SCRIPT, ROUTE_PREFETCH_SCRIPT } from './document-scripts.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

/**
 * Route name → the chunk file pattern Vite emitted for it.
 *
 * The page's source file name is used as the pattern because Vite names a
 * chunk after the module it contains: `PracticePage.tsx` becomes
 * `PracticePage-<hash>.js`.
 */
const ROUTE_CHUNKS = {
  chat: 'ChatPage',
  practice: 'PracticePage',
  resources: 'ResourcesPage',
  profile: 'ProfilePage',
  settings: 'SettingsPage',
  'student-home': 'StudentHomePage',
  inbox: 'InboxPage',
  'teacher-dashboard': 'TeacherDashboard',
  'teacher-students': 'StudentsPage',
  'teacher-student': 'StudentDetailPage',
  'teacher-assignments': 'AssignmentsPage',
  'teacher-announcements': 'AnnouncementsPage',
  'teacher-notes': 'NotesPage',
  'admin-console': 'AdminPage',
};

/**
 * The `fetchpriority` given to the preload links.
 *
 * The route chunk and the chunks it depends on are wanted *before* the
 * page paints — the route cannot render without them. But they are not
 * wanted more than the entry chunk is: the entry chunk has to download
 * and execute before the route chunk can even be asked for, so it is
 * first in line for a saturated connection.
 *
 * `low` therefore marks the route chunks as speculative. The browser
 * gives them whatever bandwidth is left over after the entry chunk has
 * been served.
 *
 * The value is overridable so the choice can be measured rather than
 * argued about: `PREFETCH_PRIORITY=auto npm run build:client` builds a
 * variant whose priority is `auto` instead.
 */
function prefetchPriority() {
  const raw = (process.env.PREFETCH_PRIORITY || 'low').trim().toLowerCase();
  if (raw === 'auto' || raw === 'high' || raw === 'low') return raw;
  return 'low';
}

/**
 * The `fetchpriority` given to the route chunk itself, as opposed to the
 * chunks it depends on.
 *
 * The route chunk is a different kind of request from its dependencies:
 * the dependencies are needed *before* the route chunk can run, so they
 * are all wanted at the same moment and the entry chunk is first in line.
 * The route chunk is the thing the page is, and the largest contentful
 * paint waits on it arriving.
 *
 * Giving it a different priority from its dependencies is worth measuring
 * rather than assuming: `PREFETCH_PRIORITY` sets the dependencies and
 * `ROUTE_CHUNK_PRIORITY` sets the route chunk.
 */
function routeChunkPriority() {
  const raw = (process.env.ROUTE_CHUNK_PRIORITY || prefetchPriority()).trim().toLowerCase();
  if (raw === 'auto' || raw === 'high' || raw === 'low') return raw;
  return 'low';
}

/**
 * @param {import('vite').Plugin} [options]
 * @returns {import('vite').Plugin}
 */
export function prefetchRouteChunks(options = {}) {
  return {
    name: 'trustcal:prefetch-route-chunks',
    enforce: 'post',
    apply: 'build',
    generateBundle(_options, bundle) {
      // The chunk file names are not known until the bundle is written, so
      // they are collected here and used by `closeBundle`.
      const map = {};
      for (const name of Object.keys(bundle)) {
        const base = name.split('/').pop() || '';
        if (!base.endsWith('.js')) continue;
        for (const [route, pattern] of Object.entries(ROUTE_CHUNKS)) {
          if (base.startsWith(`${pattern}-`)) map[route] = name;
        }
      }
      options.collected = map;

      /*
       * The chunks each route chunk statically imports. Vite records these
       * in the bundle's import graph, and they are the chunks that would
       * otherwise be requested only after the route chunk had landed.
       */
      const deps = {};
      /*
       * The entry chunk is loaded by the document itself. Preloading it
       * again from the inline script would ask for the same bytes twice,
       * which the browser satisfies from its cache — harmless, but it
       * makes the map misleading about what is actually being fetched.
       */
      const entryName = Object.keys(bundle).find((name) => {
        const base = name.split('/').pop() || '';
        return base.startsWith('index-') && base.endsWith('.js');
      });
      for (const [route, name] of Object.entries(map)) {
        const chunk = bundle[name];
        if (!chunk || !chunk.imports) continue;
        deps[route] = chunk.imports.filter(
          (dep) => dep.endsWith('.js') && dep !== entryName
        );
      }

      options.collectedDeps = deps;
    },
    closeBundle() {
      const map = options.collected || {};
      const deps = options.collectedDeps || {};
      if (!Object.keys(map).length) return;

      const indexPath = join(resolve(ROOT, 'client', 'dist'), 'index.html');
      if (!existsSync(indexPath)) return;

      let html = readFileSync(indexPath, 'utf8');
      if (html.includes('trustcal:route-prefetch')) return;

      // The map is embedded as JSON so the inline script needs no lookup
      // table of its own.
      const mapJson = JSON.stringify(map);
      const depsJson = JSON.stringify(deps);

      const script = [
        '<script nonce="__CSP_NONCE__" id="trustcal:route-prefetch">',
        /*
         * `replaceAll`, not `replace`.
         *
         * `String.prototype.replace` with a *string* pattern replaces only
         * the first occurrence. `__PREFETCH_PRIORITY__` appears twice in
         * the template — once as the fallback in `preload()` and once at
         * the call site that passes the dependency priority — so a single
         * `replace` left the second one in place.
         *
         * The effect was invisible in the source and very visible in the
         * network: the dependency preloads were created with
         * `fetchPriority = '__PREFETCH_PRIORITY__'`, which is not a valid
         * priority. The browser ignored it and gave those requests the
         * **default** priority instead of `low`, so seven dependency
         * chunks competed with the entry chunk for the link — and the
         * entry chunk is what the first contentful paint waits on.
         *
         * Measured on the practice route: the entry chunk took 1119ms
         * when the dependencies were deprioritised and 1892ms when they
         * were not, and the first contentful paint moved from 1903ms to
         * 2777ms. The bytes were identical; only the scheduling changed.
         */
        ROUTE_PREFETCH_SCRIPT.replaceAll('__ROUTE_CHUNK_MAP__', mapJson)
          .replaceAll('__ROUTE_CHUNK_DEPS__', depsJson)
          .replaceAll('__PREFETCH_PRIORITY__', prefetchPriority())
          .replaceAll('__ROUTE_CHUNK_PRIORITY__', routeChunkPriority()),
        '</script>',
      ].join('\n');

      /*
       * The session bootstrap.
       *
       * The application cannot render anything session-scoped until it
       * knows who the user is, so the bootstrap request is on the critical
       * path of every route. Requested by the bundle it could not start
       * until the bundle had downloaded **and** run — two round trips in
       * series. Requested here it is in flight while the bundle is still
       * downloading.
       */
      const bootstrap = [
        '<script nonce="__CSP_NONCE__" id="trustcal:bootstrap">',
        BOOTSTRAP_SCRIPT,
        '</script>',
      ].join('\n');

      // The script goes at the very top of the head, before the stylesheet
      // links, so the preload is requested as early as possible.
      const headOpen = html.indexOf('<head>');
      if (headOpen < 0) return;

      html =
        html.slice(0, headOpen + 6) +
        '\n    ' +
        script +
        '\n    ' +
        bootstrap +
        html.slice(headOpen + 6);
      writeFileSync(indexPath, html);
    },
  };
}

export default prefetchRouteChunks;
