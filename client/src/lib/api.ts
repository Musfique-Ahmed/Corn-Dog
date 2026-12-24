import type {
  Announcement,
  AnnouncementInboxItem,
  AuthSession,
  AuthBootstrap,
  Chat,
  ClientEventType,
  ConfidenceResult,
  Flashcard,
  Message,
  Persona,
  PracticeAttempt,
  PracticeQuestion,
  Resource,
  SourceAttribution,
  User,
  UserPreferences,
} from '@shared/types';

/*
 * The request machinery lives in its own module so that the API groups
 * which only the lazily-loaded teacher and admin pages use can live in
 * `apiGroups.ts` without a second copy of it.
 *
 * The error types are re-exported here because they are the application's
 * API errors, and every existing caller imports them from here.
 */
import { API_BASE as BASE, req, ApiError, NetworkError, NO_RESPONSE_MESSAGE } from './apiCore';

export { ApiError, NetworkError, NO_RESPONSE_MESSAGE };

/**
 * The route-scoped API groups, fetched on demand.
 *
 * Each entry names a group in `apiRouteGroups.ts` and the method on it.
 * The first call to `api.listResources()` downloads the module that
 * holds it; later calls reuse it.
 *
 * The groups are listed here rather than being reached through a proxy
 * so that the bundler can see the dynamic import and give the module its
 * own chunk. A computed property name would hide the import from the
 * bundler and put the module back in the entry chunk.
 */
type RouteGroupName =
  | 'chatsApi'
  | 'resourcesApi'
  | 'practiceApi'
  | 'flashcardsApi'
  | 'analyticsApi'
  | 'dataApi'
  | 'audioApi';

/**
 * The module that holds every route-scoped group.
 *
 * One module rather than seven, because seven would mean seven chunks
 * and seven requests on the critical path of whichever route needed
 * them. The groups are used together — the practice route needs
 * practice, resources, and analytics — so one chunk serves them all.
 *
 * **It is loaded dynamically, and the load starts as soon as this module
 * is evaluated.**
 *
 * A dynamic `import()` here put the groups in their own chunk that the
 * entry loaded on demand. The problem is *when* that load happened: the
 * route chunk had to render first, the route had to call an API method,
 * and only then did the browser learn the URL of the chunk carrying the
 * code that makes the call. Measured on the profile route, the route
 * chunk had finished downloading at 732ms and the groups chunk was not
 * requested until 1151ms — after the entry chunk had downloaded *and*
 * executed — and finished at 1355ms. The route was rendering, asking
 * for data, and waiting on a fetch that had not been started yet.
 *
 * A static import was measured and is worse still: it moves the whole
 * 53KB groups module into the entry chunk, which is on the critical path
 * of every route, to save a 3KB chunk.
 *
 * Prefetching the chunk from the document was measured and is worse
 * again: it adds a module to evaluate on every route before the route
 * paints, and the practice route's element render delay went from 1898ms
 * to 2311ms.
 *
 * So the fetch is started here, when this module is first evaluated —
 * which is while the entry chunk is still executing, before any route
 * has rendered and long before any API call is made. The chunk is
 * downloaded in parallel with the route chunk, and by the time the route
 * asks for data it has long since arrived.
 */
let routeGroupsPromise: Promise<typeof import('./apiRouteGroups')> | null = null;

function loadRouteGroups(): Promise<typeof import('./apiRouteGroups')> {
  if (!routeGroupsPromise) {
    routeGroupsPromise = import('./apiRouteGroups');
  }
  return routeGroupsPromise;
}

/*
 * Start the fetch now rather than on the first API call.
 *
 * The import is issued at module-evaluation time, so the browser is
 * requesting the chunk while the entry chunk is still running. The
 * promise is the same one `loadRouteGroups` returns, so there is exactly
 * one request and one evaluation however many methods are called.
 */
void loadRouteGroups();

/**
 * Every method of every route-scoped group, by name.
 *
 * A flat name per method keeps the mapping table below honest: a name
 * that appears twice would be a silent bug, and the table is the one
 * place that has to be right.
 */
type RouteMethodName =
  // chats
  | 'listChats' | 'createChat' | 'deleteChat' | 'renameChat' | 'setChatMode'
  | 'listMessages' | 'getChatResources' | 'setChatResources' | 'addChatResource'
  | 'removeChatResource' | 'streamChat'
  // resources
  | 'listResources' | 'getResource' | 'deleteResource' | 'reprocessResource'
  | 'uploadFile' | 'ingestUrl' | 'ingestYouTube' | 'ingestText' | 'getChunk'
  | 'openResourceFile'
  // practice
  | 'generateQuestion' | 'listQuestions' | 'listPoolQuestions' | 'fetchQuestionDetail'
  | 'ingestExamBank' | 'submitAttempt' | 'practiceStats' | 'weakAreas'
  | 'performanceSnapshot'
  // flashcards
  | 'generateFlashcards' | 'listFlashcards' | 'deleteFlashcard'
  // analytics
  | 'trackEvent' | 'usage' | 'learningBalance' | 'insights'
  // data
  | 'exportData' | 'deleteAllData'
  // the user's own AI key
  | 'aiKeyStatus' | 'saveAiKey' | 'deleteAiKey'
  // audio
  | 'narrateMessage' | 'openAudioFile';

/**
 * Which group holds which method.
 *
 * Written out rather than computed, because the bundler has to see the
 * group names as literal strings to split the module out of the entry
 * chunk.
 */
const ROUTE_METHOD_GROUPS: Record<RouteMethodName, RouteGroupName> = {
  listChats: 'chatsApi',
  createChat: 'chatsApi',
  deleteChat: 'chatsApi',
  renameChat: 'chatsApi',
  setChatMode: 'chatsApi',
  listMessages: 'chatsApi',
  getChatResources: 'chatsApi',
  setChatResources: 'chatsApi',
  addChatResource: 'chatsApi',
  removeChatResource: 'chatsApi',
  streamChat: 'chatsApi',

  listResources: 'resourcesApi',
  getResource: 'resourcesApi',
  deleteResource: 'resourcesApi',
  reprocessResource: 'resourcesApi',
  uploadFile: 'resourcesApi',
  ingestUrl: 'resourcesApi',
  ingestYouTube: 'resourcesApi',
  ingestText: 'resourcesApi',
  getChunk: 'resourcesApi',
  openResourceFile: 'resourcesApi',

  generateQuestion: 'practiceApi',
  listQuestions: 'practiceApi',
  listPoolQuestions: 'practiceApi',
  fetchQuestionDetail: 'practiceApi',
  ingestExamBank: 'practiceApi',
  submitAttempt: 'practiceApi',
  practiceStats: 'practiceApi',
  weakAreas: 'practiceApi',
  performanceSnapshot: 'practiceApi',

  generateFlashcards: 'flashcardsApi',
  listFlashcards: 'flashcardsApi',
  deleteFlashcard: 'flashcardsApi',

  trackEvent: 'analyticsApi',
  usage: 'analyticsApi',
  learningBalance: 'analyticsApi',
  insights: 'analyticsApi',

  exportData: 'dataApi',
  deleteAllData: 'dataApi',
  aiKeyStatus: 'dataApi',
  saveAiKey: 'dataApi',
  deleteAiKey: 'dataApi',

  narrateMessage: 'audioApi',
  openAudioFile: 'audioApi',
} as const satisfies Record<RouteMethodName, RouteGroupName>;

/**
 * The API client the application calls.
 *
 * The shell's own groups — health, profile, preferences, auth,
 * announcements — are here directly, because the shell needs them on
 * every route.
 *
 * The route-scoped groups are reached through **lazy getters**. The
 * getter is only invoked when the method is actually called, which is
 * what keeps the module behind it out of the entry chunk. A plain
 * object literal with a getter would evaluate it while the object is
 * being built, which is the eager download this split exists to avoid.
 */
const shellApi = {
  // Health
  health(): Promise<{ ok: boolean; db: boolean; ollama: boolean; ollama_model: string; ollama_embed_model: string; storage: string; node_env: string; ai_backend?: string; ai_runtime?: string; ai_runtime_reachable?: boolean }> {
    return fetch(BASE + '/health').then((r) => r.json());
  },

  // Profile & preferences
  getProfile: () => req<User>('/profile'),
  updateProfile: (patch: Partial<User>) => req<User>('/profile', { method: 'PATCH', body: JSON.stringify(patch) }),
  getPreferences: () => req<UserPreferences>('/preferences'),
  updatePreferences: (patch: Partial<UserPreferences>) =>
    req<UserPreferences>('/preferences', { method: 'PATCH', body: JSON.stringify(patch) }),
  systemStatus: () =>
    req<{
      ollama_reachable: boolean;
      chat_model: string;
      vision_model: string;
      embed_model: string;
      available_models: string[];
      ai_backend?: 'ollama' | 'lmstudio' | 'puku' | 'gemini';
      ai_runtime?: string;
      own_key?: boolean;
    }>('/system-status'),

  // -----------------------------------------------------------------
  // Phase 6 — auth (dev-only persona switcher).
  // Phase 9 — real auth: login (email+password) and signup.
  // -----------------------------------------------------------------
  auth: {
    personas: (): Promise<Persona[]> => req<Persona[]>('/auth/personas'),
    signIn: (email: string): Promise<AuthSession> =>
      req<AuthSession>('/auth/sign-in', { method: 'POST', body: JSON.stringify({ email }) }),
    signOut: (): Promise<{ signed_out: true }> =>
      req<{ signed_out: true }>('/auth/sign-out', { method: 'POST' }),
    whoami: (): Promise<AuthSession> => req<AuthSession>('/auth/whoami'),
    /**
     * Everything the first paint needs, in one round trip.
     *
     * The client used to ask for `whoami`, wait for it, and only then ask
     * for the profile and the preferences — two round trips in series on
     * the critical path of the first paint. This returns all three at
     * once.
     */
    bootstrap: (): Promise<AuthBootstrap> => {
      /*
       * The document starts this request before the bundle is even
       * downloaded, and leaves the promise on `window`.
       *
       * The application cannot render anything session-scoped until it
       * knows who the user is, so the request is on the critical path of
       * every route. Requested by the bundle it could not start until the
       * bundle had downloaded **and** run — two round trips in series.
       * Requested by the document it is in flight while the bundle is
       * still downloading, and the application usually finds the answer
       * already waiting for it.
       *
       * The answer is still validated here: a failed bootstrap is still a
       * failed bootstrap, and the caller still reports it. Only the
       * *timing* of the request changes.
       *
       * It answers the **first** call only. A later call is a refresh —
       * after a sign-in, say — and the early answer predates it, so
       * replaying it would show the previous session.
       */
      const w = window as unknown as { __trustcalBootstrap?: Promise<AuthBootstrap> };
      const early = w.__trustcalBootstrap;
      if (early) {
        delete w.__trustcalBootstrap;
        // The document's script cannot import `ApiError`, so it rejects
        // with a plain error carrying a status. The session context
        // recognises a signed-out visitor by an `ApiError` with 401.
        return early.catch((err) => {
          if (typeof err?.status === 'number') throw new ApiError(err.message, err.status);
          throw err;
        });
      }
      return req<AuthBootstrap>('/auth/bootstrap');
    },
    login: (email: string, password: string): Promise<AuthSession> =>
      req<AuthSession>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }),
    signup: (input: { name: string; email: string; password: string; code?: string }): Promise<AuthSession> =>
      req<AuthSession>('/auth/sign-up', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    devEnabled: (): Promise<{ dev_enabled: boolean }> =>
      req<{ dev_enabled: boolean }>('/auth/dev-enabled'),
  },

  // -----------------------------------------------------------------
  // Phase 6 — announcements.
  //
  // These stay in the entry chunk because the shell's notification bell
  // reads the inbox and the unread count on every page.
  // -----------------------------------------------------------------
  announcements: {
    list: (): Promise<Announcement[]> => req<Announcement[]>('/announcements'),
    create: (body: { cohort_id: string; title: string; body: string }): Promise<Announcement> =>
      req<Announcement>('/announcements', { method: 'POST', body: JSON.stringify(body) }),
    inbox: (limit?: number): Promise<AnnouncementInboxItem[]> => {
      const q = limit ? `?limit=${limit}` : '';
      return req<AnnouncementInboxItem[]>(`/announcements/inbox${q}`);
    },
    unreadCount: (): Promise<{ count: number }> => req<{ count: number }>('/announcements/unread-count'),
    markRead: (id: string): Promise<{ marked: true }> =>
      req<{ marked: true }>(`/announcements/${id}/read`, { method: 'POST' }),
  },
};

/**
 * The public shape of the API client.
 *
 * The shell's groups are known statically. The route-scoped groups keep
 * the exact signature they have in `apiRouteGroups.ts`, so a caller
 * still reads `const resources: Resource[] = await api.listResources()`
 * and the compiler still checks the argument types.
 */
type RouteGroups = typeof import('./apiRouteGroups');

/**
 * The signature of one route-scoped method, taken from the module that
 * implements it.
 *
 * The method is looked up on the group that holds it, so the group's
 * type has to be narrowed to the one that declares the method before
 * the method's own signature can be read off it. The `infer` runs inside
 * a conditional type, so it distributes over the union of groups.
 */
type SignatureOf<G, K extends PropertyKey> =
  G extends Record<K, infer M> ? M : never;

/**
 * The signature of one route-scoped method.
 *
 * `routeGroups` in `apiRouteGroups.ts` flattens the groups into one
 * object, so a method's own signature can be read straight off it —
 * the argument types and the return type the implementation has, with
 * nothing restated here.
 */
type RouteMethodSignature<K extends RouteMethodName> = SignatureOf<
  RouteGroups['routeGroups'],
  K
>;

export type Api = typeof shellApi & {
  [K in RouteMethodName]: RouteMethodSignature<K>;
};

export const api = shellApi as Api;

/**
 * Installs one lazily-loaded method on the API object.
 *
 * `Object.defineProperty` with a getter, not a plain assignment: a
 * plain assignment would evaluate the group reference while the module
 * is being initialised, which is the eager download this split exists to
 * avoid.
 */
function defineLazyMethod(name: RouteMethodName): void {
  Object.defineProperty(api, name, {
    configurable: true,
    enumerable: true,
    get() {
      const group = ROUTE_METHOD_GROUPS[name];
      return (...args: unknown[]) => {
        // The module is fetched on the first call, not on the first read
        // of the property, so a caller that reads the function and calls
        // it later still pays the fetch exactly once.
        return loadRouteGroups().then((groups) => {
          const fn = (groups[group] as Record<string, unknown>)[name] as (
            ...a: unknown[]
          ) => unknown;
          return fn(...args);
        });
      };
    },
  });
}

for (const name of Object.keys(ROUTE_METHOD_GROUPS) as RouteMethodName[]) {
  defineLazyMethod(name);
}

export type { Chat, Message, Resource, PracticeQuestion, PracticeAttempt, SourceAttribution, ConfidenceResult, User, UserPreferences, Flashcard };
export type { ClientEventType };
