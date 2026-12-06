/**
 * Route-chunk prefetching.
 *
 * ## The problem
 *
 * The pages are lazy-loaded, so a route's code is fetched only when it is
 * visited. That is what keeps the entry chunk small — but it also puts the
 * route chunk *behind* the entry chunk in the network queue:
 *
 *     entry.js  ──►  PracticePage.js  ──►  /api/practice/stats  ──►  render
 *
 * Each arrow is a fresh round trip that cannot start until the previous one
 * has finished. On a throttled mobile connection that chain was measured at
 * 6.8s before the largest contentful paint appeared.
 *
 * ## What this does
 *
 * The route chunk is requested **as soon as the route is known**, in
 * parallel with the entry chunk's own execution — so the browser can
 * download it while the entry is still being parsed, rather than after.
 *
 * The API call cannot be moved earlier: it needs the session, and the
 * session needs the entry chunk. But the *code* can, and the code is the
 * long pole.
 */

/**
 * The route name → its module loader.
 *
 * `App.tsx` owns the real `lazy()` calls. This map exists so the prefetch
 * can trigger the same import the route will use — the browser's module
 * cache then serves the route instantly when `lazy()` resolves, because it
 * is the same URL.
 */
type RouteLoader = () => Promise<unknown>;

const loaders: Record<string, RouteLoader> = {
  chat: () => import('@/pages/ChatPage'),
  practice: () => import('@/pages/PracticePage'),
  resources: () => import('@/pages/ResourcesPage'),
  profile: () => import('@/pages/ProfilePage'),
  settings: () => import('@/pages/SettingsPage'),
  'student-home': () => import('@/pages/student/StudentHomePage'),
  inbox: () => import('@/pages/InboxPage'),
  'teacher-dashboard': () => import('@/pages/teacher/TeacherDashboard'),
  'teacher-students': () => import('@/pages/teacher/StudentsPage'),
  'teacher-student': () => import('@/pages/teacher/StudentDetailPage'),
  'teacher-assignments': () => import('@/pages/teacher/AssignmentsPage'),
  'teacher-announcements': () => import('@/pages/teacher/AnnouncementsPage'),
  'teacher-notes': () => import('@/pages/teacher/NotesPage'),
  'admin-console': () => import('@/pages/admin/AdminPage'),
};

const started = new Set<string>();

/**
 * Start fetching the code for a route.
 *
 * Safe to call repeatedly and for the same route — the second call is a
 * no-op, and the browser's module cache means the import itself resolves
 * from cache rather than the network.
 */
export function prefetchRoute(routeName: string): void {
  if (started.has(routeName)) return;
  const loader = loaders[routeName];
  if (!loader) return;
  started.add(routeName);
  // The rejection is ignored on purpose: a failed prefetch must not
  // surface as an unhandled rejection. If the route is then visited, the
  // `lazy()` import retries and reports the failure normally.
  void Promise.resolve()
    .then(loader)
    .catch(() => undefined);
}

/**
 * The route name for a hash, without importing `App.tsx`.
 *
 * `parseHash()` lives in `App.tsx`, which imports the whole application —
 * importing it from the prefetch would defeat the purpose. The mapping is
 * duplicated here on purpose, and the two are kept in step by
 * `tests/client/routePrefetch.test.ts`.
 */
export function routeNameForHash(hash: string): string | null {
  const h = (hash || '').replace(/^#/, '');
  if (h === '/' || h === '') return 'student-home';
  if (h.startsWith('/sign-in')) return null; // statically imported
  if (h.startsWith('/inbox')) return 'inbox';
  if (h.startsWith('/teacher/student/')) return 'teacher-student';
  if (h.startsWith('/teacher/students')) return 'teacher-students';
  if (h.startsWith('/teacher/dashboard')) return 'teacher-dashboard';
  if (h.startsWith('/teacher/assignments')) return 'teacher-assignments';
  if (h.startsWith('/teacher/announcements')) return 'teacher-announcements';
  if (h.startsWith('/teacher/notes')) return 'teacher-notes';
  if (h.startsWith('/admin')) return 'admin-console';
  if (h.startsWith('/chat') || h.startsWith('/study')) return 'chat';
  if (h.startsWith('/practice')) return 'practice';
  if (h.startsWith('/resources')) return 'resources';
  if (h.startsWith('/profile')) return 'profile';
  if (h.startsWith('/settings')) return 'settings';
  return 'student-home';
}

/**
 * Prefetch the route the browser is currently on.
 *
 * Called once, as early as possible — before React renders — so the fetch
 * overlaps with the entry chunk's own download and parse.
 */
export function prefetchCurrentRoute(): void {
  if (typeof window === 'undefined') return;
  const name = routeNameForHash(window.location.hash);
  if (name) prefetchRoute(name);
}
