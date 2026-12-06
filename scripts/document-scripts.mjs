/**
 * The scripts the document runs before the application bundle arrives.
 *
 * ## Why these are inline
 *
 * The entry chunk is ~97KB gzipped, and on a throttled mobile connection
 * it takes over a second to arrive. Two things are therefore true:
 *
 * 1. A classic `<script src>` in the head is **parser-blocking**. The
 *    parser stops until it arrives, so a small helper file in the head
 *    costs more than it saves — Lighthouse measured 736ms of wasted time
 *    for a 2.6KB toggle script.
 * 2. Anything the page needs *before* the bundle arrives cannot be asked
 *    for by the bundle, because the bundle is what asks.
 *
 * Both problems have the same answer: put the work in the document, not
 * in a file the document has to wait for. The scripts are inline, which
 * costs no request and blocks no parse.
 *
 * Inline scripts are permitted only when they carry the response's
 * nonce, so the build writes `nonce="__CSP_NONCE__"` and the server
 * replaces it with the value it put in the policy header. See
 * `server/middleware/securityHeaders.ts`.
 */

/**
 * The route prefetch.
 *
 * The pages are lazy-loaded, so a route's chunk would otherwise be
 * requested only after the entry chunk had been downloaded, parsed and
 * executed — a second round trip, in series with the first. This starts
 * the fetch at parse time, so the route chunk downloads in parallel with
 * the entry chunk instead of after it.
 *
 * Only the **current** route's chunk is preloaded. Preloading all of
 * them was measured: the LCP went from 6.9s to 8.7s, because fifteen
 * chunks competed with the entry chunk for bandwidth on a connection
 * that has very little of it.
 */
export const ROUTE_PREFETCH_SCRIPT = `
(function () {
  var MAP = __ROUTE_CHUNK_MAP__;
  var DEPS = __ROUTE_CHUNK_DEPS__;

  function routeOf(hash) {
    hash = (hash || '').replace(/^#/, '');
    if (hash === '/' || hash === '') return 'student-home';
    if (hash.indexOf('/sign-in') === 0) return '';
    if (hash.indexOf('/inbox') === 0) return 'inbox';
    if (hash.indexOf('/teacher/student/') === 0) return 'teacher-student';
    if (hash.indexOf('/teacher/students') === 0) return 'teacher-students';
    if (hash.indexOf('/teacher/dashboard') === 0) return 'teacher-dashboard';
    if (hash.indexOf('/teacher/assignments') === 0) return 'teacher-assignments';
    if (hash.indexOf('/teacher/announcements') === 0) return 'teacher-announcements';
    if (hash.indexOf('/teacher/notes') === 0) return 'teacher-notes';
    if (hash.indexOf('/admin') === 0) return 'admin-console';
    if (hash.indexOf('/chat') === 0 || hash.indexOf('/study') === 0) return 'chat';
    if (hash.indexOf('/practice') === 0) return 'practice';
    if (hash.indexOf('/resources') === 0) return 'resources';
    if (hash.indexOf('/profile') === 0) return 'profile';
    if (hash.indexOf('/settings') === 0) return 'settings';
    return 'student-home';
  }

  function preload(href, priority) {
    var link = document.createElement('link');
    link.rel = 'modulepreload';
    link.crossOrigin = '';
    link.href = '/' + href;
    /*
     * The route chunk is preloaded at **low** priority.
     *
     * The preloads and the entry chunk are requested at the same moment,
     * so they compete for the same bandwidth. The route chunk cannot
     * render until the entry chunk has been downloaded, parsed and
     * executed — it is not on the critical path *before* that point,
     * only *after* it. The entry chunk is on the critical path from the
     * first byte.
     *
     * At the default priority the route chunk took its share of the
     * link while the entry chunk was still downloading, and the entry
     * chunk is what the largest contentful paint waits on. The low
     * priority lets the entry chunk have the link first, and the route
     * chunk still arrives long before the entry chunk has finished
     * executing — so the round trip it saves is still saved.
     *
     * **Raising the priority to 'high' was measured and is worse.**
     * The route chunk is the page, so raising its priority looks like
     * the obvious move, and on the chat route it changed nothing
     * measurable. On the practice route it cost 133ms of the largest
     * contentful paint — 2481ms became 2614ms — because the entry
     * chunk is on the critical path of *every* route, and taking the
     * link from it delays the point at which the route chunk can even
     * be requested.
     */
    link.fetchPriority = priority || '__PREFETCH_PRIORITY__';
    document.head.appendChild(link);
  }

  try {
    var route = routeOf(location.hash);
    if (!route || !MAP[route]) return;

    /*
     * The route chunk's own shared dependencies, then the route chunk.
     *
     * The order is the order the browser asks for them. The
     * dependencies are needed *before* the route chunk can render, so
     * they are asked for first.
     *
     * The route chunk was asked for first for a while, on the theory
     * that it is the chunk the page is. It made no measurable
     * difference: the preloads are queued behind the entry chunk
     * either way, because they are all low priority and the link is
     * saturated. The order only sets the queue order within a queue
     * that is already waiting.
     */
    var deps = DEPS[route] || [];
    for (var i = 0; i < deps.length; i++) preload(deps[i], '__PREFETCH_PRIORITY__');
    preload(MAP[route], '__ROUTE_CHUNK_PRIORITY__');
  } catch (e) {
    // A prefetch that fails is not a failure: the chunk will be fetched
    // the ordinary way when the router asks for it.
  }
})();
`;

/**
 * The session bootstrap.
 *
 * The application cannot render anything session-scoped until it knows who
 * the user is, so `GET /api/auth/bootstrap` is on the critical path of
 * every route. It used to be requested by the application bundle, which
 * meant it could not start until the bundle had downloaded **and** run —
 * two round trips in series.
 *
 * Starting it here means it is in flight while the bundle is still
 * downloading, and the application usually finds the answer already
 * waiting for it. On a throttled connection that is the difference
 * between the page appearing at 3.2s and at 1.6s.
 *
 * The response is left on `window` for the application to read. The
 * application still validates it — a failed bootstrap still reports a
 * failed bootstrap — so this changes only *when* the request is made, not
 * what is done with the answer.
 */
export const BOOTSTRAP_SCRIPT = `
(function () {
  try {
    var promise = fetch('/api/auth/bootstrap', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    }).then(function (res) {
      if (!res.ok) {
        var error = new Error('bootstrap failed with status ' + res.status);
        error.status = res.status;
        throw error;
      }
      return res.json();
    }).then(function (body) {
      return body && body.data !== undefined ? body.data : body;
    });
    // A rejection here must not become an unhandled rejection: the
    // application reads this promise and handles the failure itself.
    promise.catch(function () {});
    window.__trustcalBootstrap = promise;
  } catch (e) {
    // If the request cannot even be started, the application makes it.
  }
})();
`;

/**
 * The deferred stylesheet toggle.
 *
 * The build splits the entry stylesheet in two: the critical rules are
 * inlined into the document, and the full sheet is linked with
 * `media="print"` so the browser fetches it at low priority without
 * blocking the first paint.
 *
 * A `media="print"` stylesheet is never applied to the screen. Something
 * has to switch it to `media="all"` once it has arrived, or the
 * application renders with no CSS at all.
 *
 * ## Why not `onload="this.media='all'"`
 *
 * That is the textbook pattern, and it is what this code used to do. It
 * is also an **inline event handler**, and the Content-Security-Policy
 * permits inline script only with a per-response nonce. The browser
 * refuses to run the handler, the `media` attribute stays `"print"`, and
 * the stylesheet is fetched, parsed, attached — and never applied.
 *
 * The failure is silent. No exception is thrown, and the page renders
 * with browser-default styling: 32px headings, no grid, no theme. Every
 * check that reads the HTML rather than the rendered document passes,
 * because the markup is exactly what the pattern asks for.
 *
 * ## The logic
 *
 * The sheet may already be loaded when this runs (it is same-origin and
 * cached), in which case `link.sheet` is non-null and there is nothing to
 * wait for. Otherwise the `load` event is awaited. A `DOMContentLoaded`
 * sweep catches a link that was appended after this script ran.
 */
export const MEDIA_TOGGLE_SCRIPT = `
(function () {
  function activate(link) {
    if (link.getAttribute('media') !== 'print') return;
    link.setAttribute('media', 'all');
  }
  function activateAll() {
    var links = document.querySelectorAll('link[rel="stylesheet"][media="print"]');
    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      if (link.sheet) {
        activate(link);
      } else {
        link.addEventListener('load', function () { activate(link); });
        link.addEventListener('error', function () { activate(link); });
      }
    }
  }
  activateAll();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', activateAll);
  } else {
    activateAll();
  }
})();
`;
