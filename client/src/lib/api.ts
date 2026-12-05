import type {
  Announcement,
  AnnouncementInboxItem,
  Assignment,
  AssignmentProgress,
  AssignmentStatsRow,
  AssignmentTarget,
  AssignedFeedItem,
  AssignmentBadgeKey,
  AtRiskAlert,
  AtRiskReason,
  AuthSession,
  Cohort,
  CohortMember,
  CohortMemberRole,
  CohortSettings,
  Persona,
  TeacherNote,
  Role,
  StudentCard,
  AudiobookPersistedState,
  Chat,
  ChatRequest,
  ChatStreamEvent,
  ClientEventType,
  Flashcard,
  GuidelineRegion,
  Message,
  PerformanceSnapshot,
  PracticeAttempt,
  PracticeQuestion,
  RecommendedPractice,
  Resource,
  SourceAttribution,
  ConfidenceResult,
  User,
  UserPreferences,
  AlertThresholdConfig,
} from '@shared/types';
import type {
  LeaderboardEntry,
  LeaderboardMetric,
  LeaderboardResult,
} from '@shared/leaderboard';

const BASE = '/api';

/**
 * F4-T3 — the failure a request raises.
 *
 * The request helper used to throw a plain `Error` whose message was
 * the server's `error` string. The status code was thrown away, and
 * two branches in the sign-in page read it:
 *
 *     const status: number | undefined = err?.status;
 *     status === 401 ? 'Invalid email or password.' : (err?.message ?? …)
 *
 * A plain `Error` has no `status` property, so `err?.status` was
 * always `undefined` and **both branches were dead**. The page showed
 * the server's raw string instead of the messages it was written for:
 *
 *   - a wrong password showed whatever the server said, rather than
 *     "Invalid email or password."
 *   - a duplicate email showed whatever the server said, rather than
 *     "An account with that email already exists."
 *
 * The second of those is the worse one. The server's raw string for a
 * duplicate registration names the row that already exists, and the
 * page's own message is the one that tells the user what to *do* about
 * it.
 *
 * This type carries the status alongside the message, so the branches
 * become reachable. The status and the message are **separate
 * fields** on purpose: a message that happens to mention a number is
 * not a status, and a branch that parses the message would break the
 * moment the wording changed.
 */
export class ApiError extends Error {
  /** The response's status code. */
  readonly status: number;
  /** The parsed response body, when there was one. */
  readonly body: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body ?? null;
  }

  /**
   * Whether the failure carries a given status.
   *
   * A convenience over `status === code` that reads well at a call
   * site and that a future change to the status's type would not
   * break.
   */
  hasStatus(code: number): boolean {
    return this.status === code;
  }
}

/**
 * The message a failure carries when there was no response to read.
 *
 * A failure with no server response — the network is down, the
 * request was aborted, the browser refused it — has no status and no
 * body. The message says so plainly and names no internal detail: the
 * user sees "the server could not be reached", not a stack, a URL, or
 * an internal hostname.
 */
export const NO_RESPONSE_MESSAGE = 'The server could not be reached.';

/**
 * F4-T3 — the failure a request raises when there is no response.
 *
 * A separate type, because "the server said no" and "the server was
 * not reached" are different facts and the interface treats them
 * differently: the first is a status the code can branch on, the
 * second is not. A caller that checks `status` must be able to tell
 * that there was no status.
 */
export class NetworkError extends Error {
  /** The underlying fault, when there was one. */
  readonly cause?: unknown;

  constructor(message: string = NO_RESPONSE_MESSAGE, cause?: unknown) {
    super(message);
    this.name = 'NetworkError';
    this.cause = cause;
  }
}

/**
 * F4-T3 — reads the message out of a failure body.
 *
 * The server's error bodies are `{ ok: false, error: '…' }`. A body
 * that is not shaped like that — a plain string, a number, an empty
 * body — has no message to read, and the caller's fallback is used
 * instead.
 */
function messageFromBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const candidate = (body as { error?: unknown }).error;
  if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  return null;
}

/**
 * Phase 8 — admin console payloads.
 *
 * These mirror `server/routes/admin.ts` exactly. They live here rather
 * than in `shared/types.ts` because only the admin console consumes
 * them, and `shared/types.ts` is already the mega-file.
 */
export interface AdminHealth {
  db: boolean;
  ollama: boolean;
  chat_model: string;
  vision_model: string;
  embed_model: string;
  ollama_models: string[];
  ai_backend?: 'ollama' | 'lmstudio' | 'puku';
  ai_runtime?: string;
  ts: string;
}

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  created_at: string;
  cohort_count: string | null;
}

export interface AdminCohort {
  id: string;
  name: string;
  institution: string | null;
  academic_year: string | null;
  created_at: string;
  member_count: string;
  teacher_count: string;
}

async function req<T>(path: string, opts: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      headers: {
        'Content-Type': 'application/json',
        ...(opts.headers ?? {}),
      },
      ...opts,
    });
  } catch (cause) {
    // F4-T3 — the request never produced a response. There is no
    // status to carry, so the failure says so rather than pretending
    // to be a server answer.
    throw new NetworkError(NO_RESPONSE_MESSAGE, cause);
  }
  if (!res.ok) {
    let body: any = null;
    try { body = await res.json(); } catch { /* noop */ }
    const message = messageFromBody(body) ?? `Request failed (${res.status})`;
    throw new ApiError(message, res.status, body);
  }
  const j = await res.json();
  return j.data ?? j;
}

export const api = {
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
      ai_backend?: 'ollama' | 'lmstudio' | 'puku';
      ai_runtime?: string;
    }>('/system-status'),

  // Chats
  listChats: () => req<Chat[]>('/chats'),
  createChat: (input: { title?: string; mode?: 'study' | 'practice' }) =>
    req<Chat>('/chats', { method: 'POST', body: JSON.stringify(input) }),
  deleteChat: (id: string) => req<{ deleted: true }>(`/chats/${id}`, { method: 'DELETE' }),
  renameChat: (id: string, title: string) =>
    req<Chat>(`/chats/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  setChatMode: (id: string, mode: 'study' | 'practice') =>
    req<Chat>(`/chats/${id}`, { method: 'PATCH', body: JSON.stringify({ mode }) }),

  // Messages
  listMessages: (chatId: string) => req<Message[]>(`/chats/${chatId}/messages`),

  // Chat resources
  getChatResources: (chatId: string) => req<string[]>(`/chats/${chatId}/resources`),
  setChatResources: (chatId: string, resource_ids: string[]) =>
    req<{ resource_ids: string[] }>(`/chats/${chatId}/resources`, {
      method: 'PUT',
      body: JSON.stringify({ resource_ids }),
    }),
  addChatResource: (chatId: string, resource_id: string) =>
    req<{ added: true }>(`/chats/${chatId}/resources`, {
      method: 'POST',
      body: JSON.stringify({ resource_id }),
    }),
  removeChatResource: (chatId: string, resource_id: string) =>
    req<{ removed: true }>(`/chats/${chatId}/resources/${resource_id}`, { method: 'DELETE' }),

  // Streaming chat
  streamChat(request: ChatRequest, onEvent: (ev: ChatStreamEvent) => void, signal?: AbortSignal): Promise<void> {
    return fetch(BASE + '/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    }).then(async (res) => {
      if (!res.body) throw new Error('No response body');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line) as ChatStreamEvent;
            onEvent(ev);
          } catch (err) {
            // ignore malformed
          }
        }
      }
    });
  },

  // Resources
  listResources: () => req<Resource[]>('/resources'),
  getResource: (id: string) => req<Resource>(`/resources/${id}`),
  deleteResource: (id: string) => req<{ deleted: true }>(`/resources/${id}`, { method: 'DELETE' }),
  reprocessResource: (id: string) =>
    req<{ reprocessing: true }>(`/resources/${id}/reprocess`, { method: 'POST' }),

  uploadFile(file: File, opts?: { subject?: string; guideline_region?: GuidelineRegion }): Promise<Resource> {
    const fd = new FormData();
    fd.append('file', file);
    if (opts?.subject) fd.append('subject', opts.subject);
    if (opts?.guideline_region) fd.append('guideline_region', opts.guideline_region);
    return fetch(BASE + '/resources/upload', { method: 'POST', body: fd }).then(async (r) => {
      if (!r.ok) throw new Error(`Upload failed (${r.status})`);
      const j = await r.json();
      return j.data as Resource;
    });
  },

  ingestUrl: (url: string, opts?: { subject?: string; guideline_region?: GuidelineRegion }) =>
    req<Resource>('/resources/url', {
      method: 'POST',
      body: JSON.stringify({ url, subject: opts?.subject, guideline_region: opts?.guideline_region }),
    }),
  ingestYouTube: (url: string, opts?: { subject?: string; guideline_region?: GuidelineRegion }) =>
    req<Resource>('/resources/youtube', {
      method: 'POST',
      body: JSON.stringify({ url, subject: opts?.subject, guideline_region: opts?.guideline_region }),
    }),
  ingestText: (name: string, content: string, opts?: { subject?: string; guideline_region?: GuidelineRegion }) =>
    req<Resource>('/resources/text', {
      method: 'POST',
      body: JSON.stringify({
        name,
        content,
        subject: opts?.subject,
        guideline_region: opts?.guideline_region,
      }),
    }),

  getChunk: (resourceId: string, chunkId: string) =>
    req<{
      id: string;
      content: string;
      page_number: number | null;
      section: string | null;
      page_label: string | null;
      source_start: number | null;
      source_end: number | null;
      seek_seconds: number | null;
      duration_seconds: number | null;
    }>(`/resources/${resourceId}/chunk/${chunkId}`),

  /**
   * Stream the original binary file for a resource (PDF / video). Returns
   * a blob URL — the caller is responsible for `URL.revokeObjectURL` on
   * unmount. Used by the Resource Viewer.
   */
  openResourceFile: (id: string): Promise<string> =>
    fetch(BASE + `/resources/${id}/file`)
      .then((r) => {
        if (!r.ok) throw new Error(`file fetch failed (${r.status})`);
        return r.blob();
      })
      .then((b) => URL.createObjectURL(b)),

  /**
   * POST an analytics event from the browser (used by the modal/viewer
   * interactions — server-side flows call trackEvent directly). Returns
   * the parsed JSON envelope or null when the server is unreachable.
   * Errors are swallowed: analytics must never block the main flow.
   */
  trackEvent: (type: ClientEventType, metadata: Record<string, unknown> = {}) => {
    return fetch(BASE + '/analytics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, metadata }),
    }).catch(() => null);
  },

  // Practice — Phase 4 two-pool surface
  generateQuestion: (input: {
    topic: string;
    difficulty: 'easy' | 'medium' | 'hard';
    question_type: 'mcq' | 'true_false' | 'sba' | 'short_answer' | 'clinical_reasoning' | 'viva' | 'case_based';
    resource_ids?: string[];
    pool_type?: 'exam' | 'ai';
  }) => req<PracticeQuestion>('/practice/generate', { method: 'POST', body: JSON.stringify(input) }),

  listQuestions: (topic?: string) =>
    req<PracticeQuestion[]>(`/practice/questions${topic ? `?topic=${encodeURIComponent(topic)}` : ''}`),

  listPoolQuestions: (opts: {
    pool?: 'exam' | 'ai' | 'all';
    type?: 'mcq' | 'true_false' | 'sba' | 'short_answer' | 'clinical_reasoning' | 'viva' | 'case_based';
    difficulty?: 'easy' | 'medium' | 'hard';
    topic?: string;
    answered?: boolean;
    resource_ids?: string[];
    sort?: 'importance' | 'probability' | 'most_recent_year' | 'created_at';
    limit?: number;
  } = {}) => {
    const qs: string[] = [];
    for (const [k, v] of Object.entries(opts)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) {
        if (v.length > 0) qs.push(`${k}=${encodeURIComponent(v.join(','))}`);
      } else if (typeof v === 'boolean') {
        qs.push(`${k}=${v}`);
      } else {
        qs.push(`${k}=${encodeURIComponent(String(v))}`);
      }
    }
    const q = qs.length > 0 ? `?${qs.join('&')}` : '';
    return req<(PracticeQuestion & { answered: boolean; resource_ids?: string[] })[]>(
      `/practice/questions${q}`
    );
  },

  fetchQuestionDetail: (id: string) =>
    req<PracticeQuestion & { resource_ids?: string[] }>(`/practice/questions/${encodeURIComponent(id)}`),

  ingestExamBank: (items: unknown[]) =>
    req<{ ingested: number; skipped: number; errors: Array<{ index: number; reason: string }> }>(
      '/practice/exam/ingest',
      { method: 'POST', body: JSON.stringify({ items }) }
    ),

  submitAttempt: (question_id: string, answer: unknown, response_time_ms?: number) =>
    req<PracticeAttempt>('/practice/submit', {
      method: 'POST',
      body: JSON.stringify({ question_id, answer, response_time_ms }),
    }),

  practiceStats: (opts: { pool?: 'exam' | 'ai' } = {}) => {
    const q = opts.pool ? `?pool=${encodeURIComponent(opts.pool)}` : '';
    return req<{
      total_attempts: number;
      total_questions: number;
      accuracy: number;
      practice_streak: number;
      by_topic: Array<{ topic: string; attempts: number; accuracy: number; mastery: number }>;
      recent_attempts: PracticeAttempt[];
      by_type?: Array<{ question_type: string; attempts: number; accuracy: number }>;
      exam_accuracy?: number;
      ai_accuracy?: number;
    }>(`/practice/stats${q}`);
  },

  weakAreas: (opts: { pool?: 'exam' | 'ai' } = {}) => {
    const q = opts.pool ? `?pool=${encodeURIComponent(opts.pool)}` : '';
    return req<Array<{ topic: string; reason: string; pool_type?: 'exam' | 'ai' }>>(
      `/practice/weak-areas${q}`
    );
  },

  /**
   * Phase 5 — single fetch for the Profile page's five new sections.
   * `range` mirrors the analytics shape: `{ days }` (rolling, default 90)
   * or `{ from, to }` (explicit dates, YYYY-MM-DD).
   */
  performanceSnapshot: (range: { days: number } | { from: string; to: string } = { days: 90 }) => {
    const qs = 'days' in range ? `days=${range.days}` : `from=${range.from}&to=${range.to}`;
    return req<PerformanceSnapshot>(`/practice/performance?${qs}`);
  },

  // Flashcards
  generateFlashcards: (input: { count: number; from_answer?: string; resource_ids?: string[]; topic?: string }) =>
    req<Flashcard[]>('/practice/flashcards', { method: 'POST', body: JSON.stringify(input) }),
  listFlashcards: () => req<Flashcard[]>('/practice/flashcards'),
  deleteFlashcard: (id: string) => req<{ deleted: true }>(`/practice/flashcards/${id}`, { method: 'DELETE' }),

  // Analytics. `range` is either `{ days }` (rolling) or `{ from, to }` (explicit dates, YYYY-MM-DD).
  usage: (range: { days: number } | { from: string; to: string } = { days: 7 }) => {
    const qs =
      'days' in range ? `days=${range.days}` : `from=${range.from}&to=${range.to}`;
    return req<{ totals: Record<string, number>; daily: Array<{ day: string; event_type: string; count: number }> }>(
      `/analytics/usage?${qs}`
    );
  },
  learningBalance: (range: { days: number } | { from: string; to: string } = { days: 7 }) => {
    const qs =
      'days' in range ? `days=${range.days}` : `from=${range.from}&to=${range.to}`;
    return req<{
      ai_share: number;
      ai_messages: number;
      practice_attempts: number;
      source_verifications: number;
      interpretation: string;
      range: { kind: string; days?: number; from?: string; to?: string };
    }>(`/analytics/learning-balance?${qs}`);
  },
  insights: (range: { days: number } | { from: string; to: string } = { days: 7 }) => {
    const qs =
      'days' in range ? `days=${range.days}` : `from=${range.from}&to=${range.to}`;
    return req<string[]>(`/analytics/insights?${qs}`);
  },

  // Data export & deletion
  exportData: () => fetch(BASE + '/export').then((r) => r.blob()),
  deleteAllData: () =>
    req<{ deleted: true }>('/delete-data', {
      method: 'POST',
      body: JSON.stringify({ confirm: 'DELETE_ALL_MY_DATA' }),
    }),

  // ── Audiobook Mode (Phase 3) ───────────────────────────────────────────────
  /**
   * Request narration audio for an assistant message. The server may return:
   *   - `{ cacheId, contentHash, durationSeconds, byteSize, cached }` on success
   *   - `{ error: 'audio_unavailable' | 'audio_disabled' }` on TTS failure
   *     (still HTTP 200 so callers can branch on the `error` field)
   *
   * On success the caller is responsible for fetching the blob URL via
   * `openAudioFile(cacheId)` and `URL.revokeObjectURL` on swap/teardown.
   */
  narrateMessage: (
    chatId: string,
    messageId: string,
    opts?: { voice?: string }
  ): Promise<
    | { error: 'audio_unavailable' | 'audio_disabled'; code?: string; reason?: string }
    | { cacheId: string; contentHash: string; durationSeconds: number; byteSize: number; cached: boolean }
  > => {
    type NarrateOk = { cacheId: string; contentHash: string; durationSeconds: number; byteSize: number; cached: boolean };
    type NarrateErr = { error: 'audio_unavailable' | 'audio_disabled'; code?: string; reason?: string };
    return req<NarrateOk | NarrateErr>('/audio/tts', {
      method: 'POST',
      body: JSON.stringify({ chatId, messageId, voice: opts?.voice }),
    });
  },

  /**
   * Stream the cached MP3 for a given cacheId. Returns a blob URL the
   * caller must `URL.revokeObjectURL` on swap/teardown. Supports HTTP
   * Range requests internally so the `<audio>` element can scrub without
   * downloading the full file.
   */
  openAudioFile: (cacheId: string): Promise<string> =>
    fetch(BASE + `/audio/file/${cacheId}`)
      .then((r) => {
        if (!r.ok) throw new Error(`audio fetch failed (${r.status})`);
        return r.blob();
      })
      .then((b) => URL.createObjectURL(b)),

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
    login: (email: string, password: string): Promise<AuthSession> =>
      req<AuthSession>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }),
    signup: (input: { name: string; email: string; password: string }): Promise<AuthSession> =>
      req<AuthSession>('/auth/sign-up', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    devEnabled: (): Promise<{ dev_enabled: boolean }> =>
      req<{ dev_enabled: boolean }>('/auth/dev-enabled'),
  },

  // -----------------------------------------------------------------
  // Phase 8 — admin console.
  //
  // These four endpoints used to be called from AdminPage with a raw
  // `fetch` and `await r.json()`. The server answers every JSON route
  // with the envelope `{ ok: true, data: ... }`, so the page was
  // reading the ENVELOPE as the payload: `health.ollama_models` was
  // `undefined`, and `health.ollama_models.length` threw. The admin
  // console rendered a blank page.
  //
  // `req()` unwraps `.data`, so the payload lands where the page
  // expects it. The page also no longer hand-rolls the fetch, so a
  // non-2xx answer arrives as an ApiError with the server's message.
  // -----------------------------------------------------------------
  admin: {
    health: (): Promise<AdminHealth> => req<AdminHealth>('/admin/health'),
    users: (): Promise<AdminUser[]> => req<AdminUser[]>('/admin/users'),
    cohorts: (): Promise<AdminCohort[]> => req<AdminCohort[]>('/admin/cohorts'),
    setRole: (userId: string, role: Role): Promise<{ id: string; role: Role }> =>
      req<{ id: string; role: Role }>(`/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }),
  },

  // -----------------------------------------------------------------
  // Phase 6 — cohorts.
  // -----------------------------------------------------------------
  cohorts: {
    list: (): Promise<Cohort[]> => req<Cohort[]>('/cohorts'),
    create: (body: {
      name: string;
      institution?: string | null;
      academic_year?: string | null;
      description?: string | null;
    }): Promise<Cohort> =>
      req<Cohort>('/cohorts', { method: 'POST', body: JSON.stringify(body) }),
    get: (id: string): Promise<Cohort> => req<Cohort>(`/cohorts/${id}`),
    updateSettings: (id: string, settings: CohortSettings): Promise<Cohort> =>
      req<Cohort>(`/cohorts/${id}/settings`, {
        method: 'PATCH',
        body: JSON.stringify(settings),
      }),
    members: (id: string): Promise<CohortMember[]> => req<CohortMember[]>(`/cohorts/${id}/members`),
    addMember: (id: string, body: { user_id: string; role: CohortMemberRole }): Promise<CohortMember> =>
      req<CohortMember>(`/cohorts/${id}/members`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    removeMember: (id: string, userId: string): Promise<{ removed: true }> =>
      req<{ removed: true }>(`/cohorts/${id}/members/${userId}`, { method: 'DELETE' }),
    overview: (
      id: string,
      days?: number
    ): Promise<{
      cohort_id: string;
      student_count: number;
      range: { kind: 'days'; days: number };
      total_attempts: number;
      total_graded_attempts: number;
      accuracy: number | null;
      practice_streak: number;
      avg_ai_share: number | null;
      weak_topics: Array<{ topic: string; attempts: number; accuracy: number; students: number }>;
      top_topics: Array<{ topic: string; attempts: number }>;
    }> => {
      const q = days ? `?days=${days}` : '';
      return req(`/cohorts/${id}/overview${q}`);
    },
    alerts: (id: string): Promise<AtRiskAlert[]> => req<AtRiskAlert[]>(`/cohorts/${id}/alerts`),
    recomputeAlerts: (id: string): Promise<{ alerts: AtRiskAlert[] }> =>
      req<{ alerts: AtRiskAlert[] }>(`/cohorts/${id}/alerts/recompute`, { method: 'POST' }),
    // Phase 7 — alert thresholds (read from / write to cohorts.settings.at_risk JSONB)
    alertsConfig: (id: string): Promise<AlertThresholdConfig> =>
      req<AlertThresholdConfig>(`/cohorts/${id}/alerts/config`),
    updateAlertsConfig: (
      id: string,
      patch: Partial<AlertThresholdConfig>
    ): Promise<AlertThresholdConfig> =>
      req<AlertThresholdConfig>(`/cohorts/${id}/alerts/config`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    // Phase 7 — runs the at-risk engine for a cohort (the recompute endpoint
    // also accepts POST with no body and returns engine counts).
    runAlertEngine: (
      id: string
    ): Promise<{
      inserted: number;
      resolved: number;
      unchanged: number;
      by_reason: Record<AtRiskReason, { inserted: number; resolved: number }>;
    }> => req(`/cohorts/${id}/alerts/recompute`, { method: 'POST' }),
    // Phase 8 — cohort leaderboard. `metric` defaults to weighted_score
    // (0.55·acc + 0.25·volume + 0.2·streak). `days` is the rolling window.
    leaderboard: (
      id: string,
      opts: { days?: number; top?: number; metric?: LeaderboardMetric } = {}
    ): Promise<LeaderboardResult> => {
      const qs: string[] = [];
      if (opts.days) qs.push(`days=${opts.days}`);
      if (opts.top) qs.push(`top=${opts.top}`);
      if (opts.metric) qs.push(`metric=${encodeURIComponent(opts.metric)}`);
      const q = qs.length > 0 ? `?${qs.join('&')}` : '';
      return req<LeaderboardResult>(`/cohorts/${id}/leaderboard${q}`);
    },
  },

  // -----------------------------------------------------------------
  // Phase 6 — students.
  // -----------------------------------------------------------------
  students: {
    list: (): Promise<User[]> => req<User[]>('/students'),
    cards: (): Promise<StudentCard[]> => req<StudentCard[]>('/students?view=cards'),
    get: (id: string): Promise<User> => req<User>(`/students/${id}`),
    performance: (id: string, days?: number): Promise<PerformanceSnapshot> => {
      const q = days ? `?days=${days}` : '';
      return req<PerformanceSnapshot>(`/students/${id}/performance${q}`);
    },
    learningBalance: (
      id: string,
      days?: number
    ): Promise<{
      ai_share: number;
      ai_messages: number;
      practice_attempts: number;
      source_verifications: number;
      interpretation: string;
      range: { kind: 'days'; days: number };
    }> => {
      const q = days ? `?days=${days}` : '';
      return req(`/students/${id}/learning-balance${q}`);
    },
    notes: (id: string): Promise<TeacherNote[]> => req<TeacherNote[]>(`/students/${id}/notes`),
  },

  // -----------------------------------------------------------------
  // Phase 6 — assignments.
  // -----------------------------------------------------------------
  assignments: {
    list: (): Promise<Assignment[]> => req<Assignment[]>('/assignments'),
    create: (
      body: Partial<Assignment> & { cohort_id: string; title: string; topic: string }
    ): Promise<Assignment> =>
      req<Assignment>('/assignments', { method: 'POST', body: JSON.stringify(body) }),
    get: (id: string): Promise<Assignment> => req<Assignment>(`/assignments/${id}`),
    update: (id: string, patch: Partial<Assignment>): Promise<Assignment> =>
      req<Assignment>(`/assignments/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    remove: (id: string): Promise<{ deleted: true }> =>
      req<{ deleted: true }>(`/assignments/${id}`, { method: 'DELETE' }),
    setTargets: (id: string, studentIds: string[]): Promise<{ targets: AssignmentTarget[] }> =>
      req<{ targets: AssignmentTarget[] }>(`/assignments/${id}/targets`, {
        method: 'POST',
        body: JSON.stringify({ student_ids: studentIds }),
      }),
    forCohort: (cohortId: string): Promise<Assignment[]> =>
      req<Assignment[]>(`/assignments/cohort/${cohortId}`),
    // Phase 7 — teacher aggregate view of every assignment in a cohort.
    cohortStats: (cohortId: string): Promise<AssignmentStatsRow[]> =>
      req<AssignmentStatsRow[]>(`/assignments/cohort/${cohortId}/stats`),
    // Phase 7 — student-facing Assigned feed with progress + badge.
    feed: (includeCompleted = false): Promise<AssignedFeedItem[]> => {
      const q = includeCompleted ? '?include_completed=true' : '';
      return req<AssignedFeedItem[]>(`/assignments/feed${q}`);
    },
    // Phase 7 — teacher aggregate view of one assignment.
    stats: (id: string): Promise<AssignmentStatsRow> =>
      req<AssignmentStatsRow>(`/assignments/${id}/stats`),
  },

  // -----------------------------------------------------------------
  // Phase 7 — recommended practice (no teacher assigned).
  // -----------------------------------------------------------------
  recommended: (limit = 10): Promise<RecommendedPractice[]> => {
    const q = limit ? `?limit=${limit}` : '';
    return req<RecommendedPractice[]>(`/practice/recommended${q}`);
  },  // -----------------------------------------------------------------
  // Phase 6 — announcements.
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

  // -----------------------------------------------------------------
  // Phase 6 — private teacher notes.
  // -----------------------------------------------------------------
  notes: {
    list: (studentId?: string): Promise<TeacherNote[]> => {
      const q = studentId ? `?student_id=${studentId}` : '';
      return req<TeacherNote[]>(`/teacher-notes${q}`);
    },
    create: (body: { student_id: string; body: string }): Promise<TeacherNote> =>
      req<TeacherNote>('/teacher-notes', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: string, bodyPatch: { body: string }): Promise<TeacherNote> =>
      req<TeacherNote>(`/teacher-notes/${id}`, { method: 'PATCH', body: JSON.stringify(bodyPatch) }),
    remove: (id: string): Promise<{ deleted: true }> =>
      req<{ deleted: true }>(`/teacher-notes/${id}`, { method: 'DELETE' }),
  },

  // -----------------------------------------------------------------
  // Phase 6 — reports (PDF + CSV). These are NOT JSON — they stream
  // binary. The UI calls window.open(url, '_blank') on them. Exposed as
  // pure URL builders so they can also be used in <a href> links.
  // -----------------------------------------------------------------
  reports: {
    classPdfUrl: (cohortId: string): string => `${BASE}/reports/cohorts/${cohortId}/pdf`,
    studentPdfUrl: (studentId: string): string => `${BASE}/reports/students/${studentId}/pdf`,
    rosterCsvUrl: (cohortId: string): string => `${BASE}/reports/cohorts/${cohortId}/roster.csv`,
    atRiskCsvUrl: (cohortId: string): string => `${BASE}/reports/cohorts/${cohortId}/at-risk.csv`,
  },
};

export type { Chat, Message, Resource, PracticeQuestion, PracticeAttempt, SourceAttribution, ConfidenceResult, User, UserPreferences, Flashcard };
