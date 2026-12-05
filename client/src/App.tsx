import { useCallback, useEffect, useState, Suspense, lazy } from 'react';
import { api } from './lib/api';
import type { User, UserPreferences, Resource } from '@shared/types';
import { AppShell } from './components/layout/AppShell';
import { LoadingGate } from './components/layout/LoadingGate';
import { ChatPage } from './pages/ChatPage';
import { PracticePage } from './pages/PracticePage';
import { ResourcesPage } from './pages/ResourcesPage';
import { ProfilePage } from './pages/ProfilePage';
import { SettingsPage } from './pages/SettingsPage';
import { SignInPage } from './pages/SignInPage';
import { Toaster, ToastProvider } from './components/common/Toaster';
import { Icons } from './components/common/Icon';
import { AudiobookProvider } from './components/audiobook/AudiobookContext';
import { AudiobookPlayer } from './components/audiobook/AudiobookPlayer';
import { SessionProvider, useSession } from './context/SessionContext';
import { CohortProvider } from './context/CohortContext';
import { NotificationProvider } from './context/NotificationContext';
import { TeacherDashboard } from './pages/teacher/TeacherDashboard';
import { StudentsPage } from './pages/teacher/StudentsPage';
import { StudentDetailPage } from './pages/teacher/StudentDetailPage';
import { AssignmentsPage } from './pages/teacher/AssignmentsPage';
import { AnnouncementsPage } from './pages/teacher/AnnouncementsPage';
import { NotesPage } from './pages/teacher/NotesPage';
import { StudentHomePage } from './pages/student/StudentHomePage';
import { InboxPage } from './pages/InboxPage';
import { Skeleton, Banner } from '@/components/ui';

// Phase 5 PR 15 — admin console is route-scoped and only used by admins
// (single role, single persona). Lazy-load it so its chunk (~50KB of
// tables, role-promotion, and admin endpoints) only lands on `#/admin`.
const AdminPage = lazy(() =>
  import('./pages/admin/AdminPage').then((m) => ({ default: m.AdminPage }))
);

export type Route =
  | { name: 'chat'; chatId?: string }
  | { name: 'practice'; chatId?: string; questionId?: string }
  | { name: 'resources' }
  | { name: 'profile' }
  | { name: 'settings'; section?: string }
  | { name: 'sign-in' }
  | { name: 'teacher-dashboard' }
  | { name: 'teacher-students' }
  | { name: 'teacher-student'; studentId: string }
  | { name: 'teacher-assignments' }
  | { name: 'teacher-announcements' }
  | { name: 'teacher-notes' }
  | { name: 'student-home' }
  | { name: 'inbox' }
  | { name: 'admin-console' };

export function parseHash(): Route {
  const h = (window.location.hash || '#/').replace(/^#/, '');
  if (h === '/' || h === '') return { name: 'student-home' };
  if (h.startsWith('/sign-in')) return { name: 'sign-in' };
  if (h.startsWith('/inbox')) return { name: 'inbox' };
  if (h.startsWith('/teacher/student/')) {
    const id = h.slice('/teacher/student/'.length).split(/[/?#]/)[0];
    if (id) return { name: 'teacher-student', studentId: id };
  }
  if (h.startsWith('/teacher/students')) return { name: 'teacher-students' };
  if (h.startsWith('/teacher/dashboard')) return { name: 'teacher-dashboard' };
  if (h.startsWith('/teacher/assignments')) return { name: 'teacher-assignments' };
  if (h.startsWith('/teacher/announcements')) return { name: 'teacher-announcements' };
  if (h.startsWith('/teacher/notes')) return { name: 'teacher-notes' };
  if (h.startsWith('/admin')) return { name: 'admin-console' };
  // `#/chat/<chatId>` and `#/study/<chatId>` are the same route — `/study`
  // is a chat-mode shorthand. The id has to survive the parse: ChatPage
  // loads the chat named by it, and AppShell hands that same id to the
  // intelligence panel so the panel attaches resources to *that* chat.
  //
  // The id used to be dropped here, which had three consequences that
  // only showed up together:
  //   - a deep link to a chat opened an empty "New Chat" instead of it;
  //   - the intelligence panel had no chat id, so its "Add Resources"
  //     saved the selection to nothing — the resources were never
  //     attached, and the chat's own strip kept saying "No resources";
  //   - the RAG pipeline retrieved no chunks, because retrieval is
  //     scoped to the chat's attached resources.
  for (const prefix of ['/chat', '/study']) {
    if (h === prefix) return { name: 'chat' };
    if (h.startsWith(`${prefix}/`)) {
      const id = h.slice(prefix.length + 1).split(/[/?#]/)[0];
      // `#/chat/` is the bare route with a trailing slash, not an
      // unknown page — it must not fall through to the home page.
      if (id) return { name: 'chat', chatId: id };
      return { name: 'chat' };
    }
  }
  if (h.startsWith('/practice')) {
    // `#/practice/<questionId>` is a deep link into a single assigned
    // question. It used to collapse to `{ name: 'practice' }`, so the
    // id was thrown away and the user landed on the practice shell
    // with no indication of which question they had clicked.
    const id = h.slice('/practice/'.length).split(/[/?#]/)[0];
    if (id) return { name: 'practice', questionId: id };
    return { name: 'practice' };
  }
  if (h.startsWith('/resources')) return { name: 'resources' };
  if (h.startsWith('/profile')) return { name: 'profile' };
  if (h.startsWith('/settings')) return { name: 'settings' };
  return { name: 'student-home' };
}

/**
 * Phase 6 — gated inner app. Wraps everything that depends on session
 * + user/prefs. Renders SignInPage when no user is signed in.
 *
 * F4-T17 — exported so a test can mount the gate on its own and assert
 * the **order** of the branches: an anonymous visitor must reach the
 * sign-in form, not the init failure card. Mounting the whole
 * application root would pull in the shell and its providers, which
 * say nothing about the gate.
 */
export function AppInner() {
  const {
    user: sessionUser,
    role,
    loading: sessionLoading,
    sessionError,
  } = useSession();
  const [route, setRoute] = useState<Route>(parseHash());
  const [user, setUser] = useState<User | null>(null);
  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [systemStatus, setSystemStatus] = useState<{
    ollama_reachable: boolean;
    chat_model: string;
    vision_model: string;
    embed_model: string;
    available_models: string[];
    ai_backend?: 'ollama' | 'lmstudio' | 'puku';
    ai_runtime?: string;
  } | null>(null);
  const [resources, setResources] = useState<Resource[]>([]);
  const [initError, setInitError] = useState<string | null>(null);
  /**
   * F4-T18 — the chat the chat page actually resolved.
   *
   * The intelligence panel attaches resources to a chat, and it used to
   * be given the chat id **straight out of the URL**. The URL's id is a
   * request, not a fact: a link to a chat in another account, or an id
   * left in the address bar after a persona switch, names a chat this
   * session cannot read, and the server answers 404 — so the panel
   * requested the resources of a chat that was not there.
   *
   * The chat page reports the id it resolved instead, and the panel is
   * given that.
   *
   * The report is **keyed by the route id that produced it**, so a
   * resolution is only ever used for the route it was made for. That
   * matters while the page is navigating from one chat to another: the
   * previous chat's resolution is not the new chat's, and using it
   * would attach resources to the wrong conversation.
   */
  const [resolvedChat, setResolvedChat] = useState<{
    forRouteId: string | null;
    chatId: string;
  } | null>(null);

  /**
   * F4-T18 — the resources attached to the chat on screen.
   *
   * The chat page loads them when it resolves the chat. The
   * intelligence panel used to load them **again** for itself, and the
   * two copies could disagree — they were taken at different moments,
   * and the panel's copy was taken against a chat id that might not
   * have been readable at all.
   */
  const [activeChatResources, setActiveChatResources] = useState<{
    forRouteId: string | null;
    resourceIds: string[];
  } | null>(null);

  /**
   * The chat id the intelligence panel should work with, or `null` when
   * there is none.
   *
   * `null` is the truth in two situations, and both are real:
   *
   *   - no chat has been resolved yet (the page is still loading);
   *   - the route is not the chat route, so no chat is on screen.
   *
   * Either way the panel has no chat to attach resources to, and saying
   * so is better than naming a chat that does not exist.
   */
  const activeChatId =
    route.name === 'chat' &&
    resolvedChat &&
    resolvedChat.forRouteId === (route.chatId ?? null)
      ? resolvedChat.chatId
      : null;

  /**
   * The attached resources of the chat on screen, or `undefined` when
   * there is no chat.
   *
   * `undefined` — rather than an empty array — means "the panel has to
   * ask for itself". An empty array is a real answer ("this chat has
   * no resources"), and the panel must not mistake it for "not known
   * yet".
   */
  const activeChatResourceIds =
    route.name === 'chat' &&
    activeChatResources &&
    activeChatResources.forRouteId === (route.chatId ?? null)
      ? activeChatResources.resourceIds
      : undefined;

  /**
   * Records the chat the chat page resolved, against the route it was
   * resolved for.
   *
   * `useCallback` with a stable identity matters here: the chat page's
   * effect depends on nothing of the sort, but a fresh identity on
   * every render would make the panel's effect re-run on every render
   * of the application — and the panel's effect is a network request.
   */
  const handleResolvedChatId = useCallback(
    (forRouteId: string | null, chatId: string) => {
      setResolvedChat({ forRouteId, chatId });
    },
    []
  );

  const handleChatResourcesChanged = useCallback(
    (forRouteId: string | null, resourceIds: string[]) => {
      setActiveChatResources({ forRouteId, resourceIds });
    },
    []
  );

  useEffect(() => {
    const onHash = () => {
      setRoute(parseHash());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  /**
   * F4-T17 — the init fetch waits for a session.
   *
   * The profile, the preferences and the resource list are all
   * **session-scoped**: the server answers `/api/profile` and
   * `/api/preferences` with 401 when there is no session. So running
   * them before the session lookup settles meant that an anonymous
   * visitor — which is exactly what a real deployment shows on the
   * first visit — got:
   *
   *     Could not load TrustCal
   *     authentication required
   *     [ Try again ]
   *
   * instead of the **sign-in form**. The sign-in form was unreachable:
   * the init failure was reported *before* the "no user → show the
   * sign-in page" branch was ever reached, so the only thing on screen
   * was an error card and a retry button that fetched the same
   * unauthorized endpoints and failed again. The application could not
   * be signed into at all.
   *
   * The init fetch now runs only once there is a session, so an
   * anonymous visitor reaches the sign-in form, and a signed-in user
   * gets the profile and preferences as before.
   *
   * The session's user id is the trigger, not the session's *object*:
   * `refresh()` replaces the user object on every successful lookup,
   * and re-running the whole init on each refresh would refetch the
   * profile and the resource list every time. The id is stable for as
   * long as the session is.
   */
  const sessionUserId = sessionUser?.id ?? null;

  useEffect(() => {
    // No session yet — the sign-in form is on screen, and the
    // session-scoped endpoints would only answer 401.
    if (!sessionUserId) {
      setUser(null);
      setPrefs(null);
      setInitError(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [u, p, s, r] = await Promise.all([
          api.getProfile(),
          api.getPreferences(),
          api.systemStatus().catch(() => null),
          api.listResources().catch(() => [] as Resource[]),
        ]);
        if (cancelled) return;
        setUser(u);
        setPrefs(p);
        if (s) setSystemStatus(s);
        setResources(r);
        setInitError(null);
      } catch (err) {
        console.error('init failed', err);
        // The gate below renders a spinner while `user`/`prefs` are
        // null. If the init request FAILED, those two stay null
        // forever and the spinner spins forever — the app looks like
        // it is loading, with no error and no way forward. Record the
        // failure so the gate can show it instead.
        if (!cancelled) setInitError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionUserId]);

  useEffect(() => {
    if (!prefs) return;
    const t = prefs.theme;
    const effective = t === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : t;
    document.documentElement.setAttribute('data-theme', effective);
  }, [prefs?.theme]);

  // Phase 6 — route gating.
  //
  // The gate has three states: loading, loaded, and failed. The
  // failure state is the one that used to be missing — when the init
  // request failed, `user`/`prefs` stayed null and the spinner spun
  // forever.
  //
  // F4-T17 — the sign-in form comes FIRST.
  //
  // The init gate used to be checked before the "no signed-in session"
  // branch, so an anonymous visitor was shown the init **error card**
  // ("Could not load TrustCal — authentication required") instead of
  // the sign-in form. The session-scoped endpoints answer 401 when
  // there is no session, so the init fetch could only ever fail for
  // an anonymous visitor — and the failure was reported before the
  // sign-in form was ever reached. The application could not be
  // signed into.
  //
  // The order now is: while the session lookup is in flight, show the
  // loading gate; once it has settled and there is **no user**, show
  // the sign-in form; only a signed-in user reaches the init gate,
  // where a genuine init failure is reported.
  if (sessionLoading) {
    return <LoadingGate loading user={null} prefs={null} error={null} />;
  }

  // No signed-in session → SignInPage.
  if (!sessionUser) {
    return <SignInPage />;
  }

  // The session exists, so the session-scoped init fetch is expected
  // to succeed. A failure here is a real failure and is reported.
  if (!user || !prefs || initError) {
    return (
      <LoadingGate
        loading={false}
        user={user}
        prefs={prefs}
        error={initError}
      />
    );
  }

  // Teacher routes require teacher/admin role.
  const isTeacherRoute =
    route.name === 'teacher-dashboard' ||
    route.name === 'teacher-students' ||
    route.name === 'teacher-student' ||
    route.name === 'teacher-assignments' ||
    route.name === 'teacher-announcements' ||
    route.name === 'teacher-notes';
  if (isTeacherRoute && role !== 'teacher' && role !== 'admin') {
    return (
      <div className="teacher-page">
        <div className="card error-card">
          <h2>Not authorized</h2>
          <p>This page is for teachers. Sign in with a teacher persona to access it.</p>
          <button className="btn" onClick={() => (window.location.hash = '#/practice')}>
            Go to Practice
          </button>
        </div>
      </div>
    );
  }

  // Admin route requires admin role.
  if (route.name === 'admin-console' && role !== 'admin') {
    return (
      <div className="teacher-page">
        <div className="card error-card">
          <h2>Not authorized</h2>
          <p>The admin console is restricted to system administrators.</p>
          <button className="btn" onClick={() => (window.location.hash = '#/practice')}>
            Go to Practice
          </button>
        </div>
      </div>
    );
  }

  function renderRoute() {
    switch (route.name) {
      case 'sign-in':
        // Already inside the app shell, so render a placeholder.
        return <SignInPage />;
      case 'chat':
        return <ChatPage route={route} prefs={prefs!} setPrefs={setPrefs} user={user!} resources={resources} setResources={setResources} systemStatus={systemStatus} onResolvedChatId={handleResolvedChatId} onChatResourcesChanged={handleChatResourcesChanged} />;
      case 'practice':
        return <PracticePage resources={resources} questionId={route.questionId} />;
      case 'resources':
        return <ResourcesPage user={user!} resources={resources} setResources={setResources} />;
      case 'profile':
        return <ProfilePage user={user!} setUser={setUser} />;
      case 'settings':
        return <SettingsPage prefs={prefs!} setPrefs={setPrefs} user={user!} setUser={setUser} />;
      case 'student-home':
        return <StudentHomePage />;
      case 'teacher-dashboard':
        return <TeacherDashboard />;
      case 'teacher-students':
        return <StudentsPage />;
      case 'teacher-student':
        return <StudentDetailPage studentId={route.studentId} />;
      case 'teacher-assignments':
        return <AssignmentsPage />;
      case 'teacher-announcements':
        return <AnnouncementsPage />;
      case 'teacher-notes':
        return <NotesPage />;
      case 'inbox':
        return <InboxPage />;
      case 'admin-console':
        return <AdminPage />;
    }
  }

  return (
    <>
      {/*
        F4-T17 — the session failure is reported.

        The session context has carried a `sessionError` since F4-T12,
        but nothing ever rendered it: a lookup that failed for a reason
        other than "not signed in" set the message and then dropped it
        on the floor. The user saw the application as if nothing were
        wrong, and the message designed for exactly this case was
        invisible.
      */}
      {sessionError && (
        <div style={{ padding: 16, maxWidth: 1200, margin: '0 auto' }}>
          <Banner tone="warning">{sessionError}</Banner>
        </div>
      )}
      <AppShell route={route} prefs={prefs} systemStatus={systemStatus} activeChatId={activeChatId} activeChatResourceIds={activeChatResourceIds}>
        <Suspense
          fallback={
            <div style={{ padding: 24 }}>
              <Skeleton w="40%" h={20} />
              <div style={{ height: 12 }} />
              <Skeleton w="100%" h={120} />
            </div>
          }
        >
          {renderRoute()}
        </Suspense>
      </AppShell>
      {/*
        Audiobook player lives OUTSIDE AppShell so the fixed bottom bar
        spans the full viewport (not just the shell's grid cell) and so
        it survives route changes — playback persists when navigating
        from /chat to /practice and back.
      */}
      <AudiobookPlayer enabled={Boolean(prefs.audiobook_enabled)} />
    </>
  );
}

export default function App() {
  return (
    <SessionProvider>
      {/*
        F4-T1 — the cohort provider.

        It is mounted **here**, inside the session provider, and it was
        not mounted at all before. The provider reads the session's
        cohorts and selects one of them; the three teacher pages that
        need a cohort read the selection through `useCohort()`.

        Without the provider, `useCohort()` returned the context's
        default — `{ cohortId: null }` — and the consequences were
        not subtle:

          - the assignments page's load began with
            `if (!cohortId) return;`, so it never fetched anything;
          - the announcements page filtered its list by `cohortId`,
            so it showed nothing;
          - the "New assignment" button was `disabled={!cohortId}`,
            so it could never be pressed.

        A teacher with a cohort saw empty pages and a disabled
        button. The selection now happens, and the pages load.

        The provider must sit **inside** `SessionProvider`, because it
        calls `useSession()` for the cohort list it selects from.
      */}
      <CohortProvider>
        <ToastProvider>
          {/*
            F4-T10 — the notification provider.

            It owns the unread announcement count, the server's event
            stream, and the stream's connection state. The bell and
            the sidebar's Inbox row both read the count from it; they
            used to each fetch it on their own 30-second timer, so
            the count was requested twice per interval and the two
            copies could disagree.

            It must wrap `AppInner`, because both readers live inside
            it — the sidebar in the shell, the bell in the mobile top
            bar.
          */}
          <NotificationProvider>
            <AudiobookProvider>
              <AppInner />
              <Toaster />
            </AudiobookProvider>
          </NotificationProvider>
        </ToastProvider>
      </CohortProvider>
    </SessionProvider>
  );
}

// Re-export to silence unused warning if any
export { Icons };
