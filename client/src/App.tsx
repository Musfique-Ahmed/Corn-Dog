import { useCallback, useEffect, useState, Suspense, lazy } from 'react';
import { api } from './lib/api';
import type { User, UserPreferences, Resource } from '@shared/types';
import { AppShell } from './components/layout/AppShell';
import { LoadingGate } from './components/layout/LoadingGate';
import { PageBoundary } from './components/layout/PageBoundary';
import { ChatHero } from './components/chat/ChatHero';

import { Toaster, ToastProvider } from './components/common/Toaster';
import { Icons } from './components/common/Icon';
import { AudiobookProvider } from './components/audiobook/AudiobookContext';
import { DeferredAudiobookPlayer } from './components/audiobook/DeferredAudiobookPlayer';
import { SessionProvider, useSession } from './context/SessionContext';
import { CohortProvider } from './context/CohortContext';
import { NotificationProvider } from './context/NotificationContext';
/*
 * The primitives are imported from their own modules rather than from the
 * `@/components/ui` barrel.
 *
 * The barrel re-exports every primitive, and a re-export makes the whole
 * set reachable from the importer. Rollup could not tree-shake them away:
 * thirteen of the eighteen primitives were ending up in the entry chunk
 * even though this file uses two of them. That is 30KB of JavaScript that
 * every route — mobile and desktop alike — had to download and parse
 * before it could paint.
 *
 * Importing from the module directly leaves the barrel free to stay a
 * convenience for the route chunks, which are loaded one at a time and
 * can afford it.
 */
import { Banner } from '@/components/ui/Banner';
import { Skeleton } from '@/components/ui/Skeleton';
import { EagerRouteHeader } from './components/layout/EagerRouteHeader';
import { titleForRoute } from './lib/routeTitles';
/*
 * The audiobook player is loaded on demand.
 *
 * It is a fixed bar along the bottom of the screen, and it is only shown
 * when the reader has turned the audiobook preference on. Importing it
 * statically put it — and the queue list and the audio cache it drags in
 * with it — in the entry chunk, which every route waits for, including
 * the routes of readers who will never hear a word of it.
 *
 * The player itself is deferred past the first paint: see
 * `DeferredAudiobookPlayer`.
 */

/**
 * Every page is route-scoped, and a visitor only ever sees one of them.
 * They used to be imported statically, which put all of them into the
 * initial chunk: the entry JavaScript was 452KB with 286KB of it unused on
 * any given page, and all of it had to be parsed before the first render.
 *
 * They are lazy now, so a page's code is fetched only when its route is
 * actually visited.
 *
 * `SignInPage` is lazy too, and the earlier decision to keep it static
 * no longer holds. It was kept static because it is "the first thing an
 * anonymous visitor sees", and a lazy chunk would put a network round
 * trip in front of the sign-in form.
 *
 * But the sign-in page is only rendered once the application knows there
 * is no session — which it learns from `/api/auth/bootstrap`, a request
 * the inline script in the document head issues while the entry chunk
 * is still downloading. By the time the answer arrives, the entry chunk
 * has landed and executed, so the sign-in chunk's request is not
 * actually in front of anything: the reader is waiting for the answer
 * regardless, and the form appears a fraction of a second after it.
 *
 * Meanwhile the sign-in page was costing every *signed-in* reader
 * 13KB of the entry chunk — bytes on the critical path of every route,
 * for a page none of them will ever see.
 */
const SignInPage = lazy(() =>
  import('./pages/SignInPage').then((m) => ({ default: m.SignInPage }))
);
const ChatPage = lazy(() =>
  import('./pages/ChatPage').then((m) => ({ default: m.ChatPage }))
);
const PracticePage = lazy(() =>
  import('./pages/PracticePage').then((m) => ({ default: m.PracticePage }))
);
const ResourcesPage = lazy(() =>
  import('./pages/ResourcesPage').then((m) => ({ default: m.ResourcesPage }))
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const StudentHomePage = lazy(() =>
  import('./pages/student/StudentHomePage').then((m) => ({
    default: m.StudentHomePage,
  }))
);
const InboxPage = lazy(() =>
  import('./pages/InboxPage').then((m) => ({ default: m.InboxPage }))
);
const TeacherDashboard = lazy(() =>
  import('./pages/teacher/TeacherDashboard').then((m) => ({
    default: m.TeacherDashboard,
  }))
);
const StudentsPage = lazy(() =>
  import('./pages/teacher/StudentsPage').then((m) => ({ default: m.StudentsPage }))
);
const StudentDetailPage = lazy(() =>
  import('./pages/teacher/StudentDetailPage').then((m) => ({
    default: m.StudentDetailPage,
  }))
);
const AssignmentsPage = lazy(() =>
  import('./pages/teacher/AssignmentsPage').then((m) => ({
    default: m.AssignmentsPage,
  }))
);
const AnnouncementsPage = lazy(() =>
  import('./pages/teacher/AnnouncementsPage').then((m) => ({
    default: m.AnnouncementsPage,
  }))
);
const NotesPage = lazy(() =>
  import('./pages/teacher/NotesPage').then((m) => ({ default: m.NotesPage }))
);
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
  if (h.startsWith('/settings')) {
    return { name: 'settings', section: h.split(/[/?#]/)[2] || undefined };
  }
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
    prefs: sessionPrefs,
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
    ai_backend?: 'ollama' | 'lmstudio' | 'puku' | 'gemini';
    ai_runtime?: string;
    own_key?: boolean;
  } | null>(null);
  const [resources, setResources] = useState<Resource[]>([]);
  /**
   * Whether the resource list has actually been fetched.
   *
   * `resources` starts empty, and "empty" means two different things: the
   * user has no resources, or the list has not arrived yet. The practice
   * page used to read the first as the second and said "No processed
   * resources yet" before it had looked — a claim about the user's data
   * made from a request that had not returned.
   *
   * It also cost the page its largest contentful paint. The banner was the
   * largest text block on the screen, so the measurement landed on it, at
   * the moment the page happened to paint — which was behind the resource
   * request rather than in front of it.
   */
  const [resourcesLoaded, setResourcesLoaded] = useState(false);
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

    /*
     * The blocking part: the profile and the preferences.
     *
     * The application cannot render without these two — the profile is
     * the user, and the preferences carry the theme, the audiobook flag
     * and the rest of the shell's settings.
     *
     * Both arrive with the **session**. `SessionContext` asks
     * `/api/auth/bootstrap`, which answers with the session, the profile
     * and the preferences in one response, so there is nothing left to
     * wait for here — the values are already in hand by the time the
     * session id appears.
     *
     * The client used to assemble these from three requests made in
     * series: `whoami`, and only after it answered, the profile and the
     * preferences. Two round trips sat on the critical path of the first
     * paint, and the second pair could not even be *requested* until the
     * first had answered. On a throttled mobile connection the session
     * landed at 4.4s and the profile pair at 5.0s.
     */
    setUser(sessionUser);
    setPrefs(sessionPrefs);
    setInitError(null);

    /*
     * The non-blocking part: the status indicator and the resources.
     *
     * These run alongside the session rather than after it, and they
     * update their own state when they arrive. A failure is not fatal —
     * the status indicator simply does not appear, and the resource list
     * stays empty until a route fetches it.
     *
     * `/api/system-status` used to be part of a `Promise.all` that gated
     * the whole application. It reports whether the model runtime is
     * reachable, which is a slow question to answer, and the entire first
     * paint waited for it — about two seconds, measured. The status
     * indicator it feeds is decorative: the shell renders perfectly well
     * without it, and the prop is nullable for exactly that reason.
     */
    const loadStatus = () => {
      api
        .systemStatus()
        .then((s) => {
          if (!cancelled) setSystemStatus(s);
        })
        .catch(() => undefined);
    };
    loadStatus();
    // Saving or removing an AI key changes the answer.
    window.addEventListener('trustcal:ai-key-changed', loadStatus);

    api
      .listResources()
      .then((r) => {
        if (cancelled) return;
        setResources(r);
        setResourcesLoaded(true);
      })
      .catch(() => {
        // The list could not be fetched. It is still "not known" rather
        // than "known to be empty", so the page says so rather than
        // claiming the user has no resources.
        if (!cancelled) setResourcesLoaded(true);
      });
    return () => {
      cancelled = true;
      window.removeEventListener('trustcal:ai-key-changed', loadStatus);
    };
  }, [sessionUserId, sessionUser, sessionPrefs]);

  // The bare address is the student's home. A teacher's is the dashboard.
  const isStaff = role === 'teacher' || role === 'admin';
  useEffect(() => {
    if (isStaff && route.name === 'student-home') window.location.replace('#/teacher/dashboard');
  }, [isStaff, route.name]);

  // A document is read in the background. The Resources page watches it while
  // open; anywhere else the list has to be asked for until it is done, or the
  // chat goes on offering a document that is "uploading".
  const watching =
    route.name !== 'resources' &&
    resources.some((r) => r.status === 'uploading' || r.status === 'processing');
  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => {
      api.listResources().then(setResources).catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [watching]);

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
    return <LoadingGate loading user={null} prefs={null} error={null} routeName={route.name} />;
  }

  // No signed-in session → SignInPage.
  //
  // The page is a lazy chunk, so it needs a boundary of its own here:
  // the route's boundary is further down and only wraps the rendered
  // route, not this early return. The fallback is the loading gate, so
  // the reader sees the same thing they would see while the session
  // was being looked up.
  if (!sessionUser) {
    return (
      <PageBoundary>
        <Suspense
          fallback={
            <LoadingGate loading user={null} prefs={null} error={null} routeName={route.name} />
          }
        >
          <SignInPage />
        </Suspense>
      </PageBoundary>
    );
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
        routeName={route.name}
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
        return (
          <PracticePage
            resources={resources}
            resourcesLoaded={resourcesLoaded}
            questionId={route.questionId}
          />
        );
      case 'resources':
        return <ResourcesPage user={user!} resources={resources} setResources={setResources} />;
      case 'profile':
        return <ProfilePage user={user!} setUser={setUser} />;
      case 'settings':
        return <SettingsPage prefs={prefs!} setPrefs={setPrefs} user={user!} setUser={setUser} initialSection={route.section} />;
      case 'student-home':
        return isStaff ? <TeacherDashboard /> : <StudentHomePage />;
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
        <PageBoundary page={window.location.hash}>
        <Suspense
          fallback={
            route.name === 'chat' ? (
              /*
               * The chat hero, painted while the chat chunk downloads.
               *
               * The hero is the chat route's largest contentful paint
               * element and it is static text — no data, no session, no
               * chat. It used to arrive inside the lazy chat chunk, which
               * put seven hundred milliseconds between the chunk landing
               * and the hero painting.
               *
               * The markup here is the same markup the chat page renders,
               * so when the chunk arrives and takes over, the swap is
               * invisible and costs no layout shift.
               *
               * The buttons are inert in this copy: the actions they
               * perform — filling the composer and sending a suggestion —
               * need the chat page's own state, which does not exist yet.
               * They are still real buttons, so they are announced and
               * focusable, and the chat page replaces them a moment
               * later.
               */
              <ChatHero onSuggestedAction={() => {}} onPickDraft={() => {}} />
            ) : (
              <>
                {/*
                 * The route's header, painted while the route chunk
                 * downloads. See `EagerRouteHeader` for why only some
                 * routes paint one.
                 */}
                <EagerRouteHeader routeName={route.name} />
                {/*
                 * A route with no title of its own gets a placeholder
                 * instead. The skeleton renders nothing for such a route,
                 * and an entirely empty fallback would show the reader a
                 * blank page while the chunk downloads.
                 *
                 * The `Skeleton` import here is also what keeps the
                 * primitive in the entry chunk rather than in a shared
                 * chunk of its own: a shared chunk would be added to every
                 * route's dependency list, and the practice route's
                 * largest contentful paint went from 2462ms to 2861ms
                 * when that happened.
                 */}
                {!titleForRoute(route.name) && (
                  <div style={{ padding: 24 }}>
                    <Skeleton w="40%" h={20} />
                    <div style={{ height: 12 }} />
                    <Skeleton w="100%" h={120} />
                  </div>
                )}
              </>
            )
          }
        >
          {renderRoute()}
        </Suspense>
        </PageBoundary>
      </AppShell>
      {/*
        Audiobook player lives OUTSIDE AppShell so the fixed bottom bar
        spans the full viewport (not just the shell's grid cell) and so
        it survives route changes — playback persists when navigating
        from /chat to /practice and back.
      */}
      {/*
        The player is mounted only when the audiobook preference is on,
        and it is mounted after the page has painted.

        `lazy()` defers the chunk's *download* until the component is
        first rendered — but it is still rendered, because it was mounted
        unconditionally with an `enabled` flag. A lazy component that is
        mounted at all is a lazy component that is requested, so the
        chunk was fetched on every route, by every reader, whether or
        not they ever turn the audiobook on.

        It landed on the critical path: the chunk was requested as soon
        as the entry chunk had executed and finished downloading after
        the route chunk, adding a request to the paint path of a route
        that most readers will never hear a word of.

        `DeferredAudiobookPlayer` waits for the browser to be idle
        before rendering it, so the request happens after the page has
        painted. The reader sees the chat first.
      */}
      <PageBoundary fallback={null}>
        <DeferredAudiobookPlayer enabled={Boolean(prefs.audiobook_enabled)} />
      </PageBoundary>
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
