/**
 * The API groups that only a route's own page needs.
 *
 * ## Why these are not in `api.ts`
 *
 * `api.ts` exports one object. Every group was a property of it, so
 * **all of them were in the entry chunk** — the one file every route
 * waits for — even though a student's first visit to `/#/practice`
 * never calls the chat endpoints, the resource-ingest endpoints, or
 * the analytics queries.
 *
 * The entry chunk's cost is paid twice: once as bytes over the network,
 * and once as parse and compile work, which a throttled phone multiplies.
 * It is on the critical path of *every* route.
 *
 * So these groups live here instead, and `api.ts` reaches them through
 * lazy getters. The groups arrive with the route that needs them.
 *
 * ## Why lazy getters rather than a migration
 *
 * The call sites read `api.listResources(...)`. Rewriting every call
 * site to import a differently-named group would touch thirty files and
 * make the diff hard to review, and it would buy nothing the getters do
 * not already buy. A getter returns the same function the direct import
 * would have returned; the only difference is when the code behind it is
 * fetched.
 *
 * The getters are defined with `Object.defineProperty` so that the
 * property is **not** read at module-evaluation time. A plain object
 * literal with a getter would be read the moment the object is built,
 * which is exactly the eager download this split exists to avoid.
 */
import type {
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
  Resource,
} from '@shared/types';

import { API_BASE as BASE, req } from './apiCore';

/**
 * Chats — the sidebar's history, the chat page, and the message list.
 */
export const chatsApi = {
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
};

/** The user's own AI key, as the server describes it. Never the key itself. */
export interface AiKeyStatus {
  configured: boolean;
  /** The last four characters. */
  hint: string | null;
  model: string | null;
  /** Whether the AI works without a key of one's own. */
  site_ai: boolean;
}

/**
 * Resources — the library, ingestion, chunk reading, and file streaming.
 */
export const resourcesApi = {
  listResources: () => req<Resource[]>('/resources'),
  getResource: (id: string) => req<Resource>(`/resources/${id}`),
  deleteResource: (id: string) => req<{ deleted: true }>(`/resources/${id}`, { method: 'DELETE' }),
  reprocessResource: (id: string) =>
    req<{ reprocessing: true }>(`/resources/${id}/reprocess`, { method: 'POST' }),

  async uploadFile(file: File, opts?: { subject?: string; guideline_region?: GuidelineRegion }): Promise<Resource> {
    // Some hosts cannot take a large file through the server, so the server
    // says where to send it.
    const target = await req<{ direct: boolean; pathname?: string; token?: string }>(
      '/resources/upload-token',
      { method: 'POST', body: JSON.stringify({ name: file.name }) }
    );
    if (target.direct && target.pathname && target.token) {
      const { put } = await import('@vercel/blob/client');
      await put(target.pathname, file, { access: 'private', token: target.token });
      return req<Resource>('/resources/upload-complete', {
        method: 'POST',
        body: JSON.stringify({
          pathname: target.pathname,
          name: file.name,
          type: file.type,
          subject: opts?.subject,
          guideline_region: opts?.guideline_region,
        }),
      });
    }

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
};

/**
 * Practice — questions, attempts, pools, and the performance snapshot.
 */
export const practiceApi = {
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
      answered: number;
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
};

/**
 * Flashcards — generated from a practice attempt.
 */
export const flashcardsApi = {
  generateFlashcards: (input: { count: number; from_answer?: string; resource_ids?: string[]; topic?: string }) =>
    req<Flashcard[]>('/practice/flashcards', { method: 'POST', body: JSON.stringify(input) }),
  listFlashcards: () => req<Flashcard[]>('/practice/flashcards'),
  deleteFlashcard: (id: string) => req<{ deleted: true }>(`/practice/flashcards/${id}`, { method: 'DELETE' }),
};

/**
 * Analytics — usage, learning balance, insights, and the event beacon.
 */
export const analyticsApi = {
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

  // `range` is either `{ days }` (rolling) or `{ from, to }` (explicit dates, YYYY-MM-DD).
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
};

/**
 * Data export and deletion — the privacy controls.
 */
export const dataApi = {
  aiKeyStatus: () => req<AiKeyStatus>('/ai-key'),
  saveAiKey: (key: string) =>
    req<AiKeyStatus>('/ai-key', { method: 'PUT', body: JSON.stringify({ key }) }),
  deleteAiKey: () => req<AiKeyStatus>('/ai-key', { method: 'DELETE' }),

  exportData: () => fetch(BASE + '/export').then((r) => r.blob()),
  deleteAllData: () =>
    req<{ deleted: true }>('/delete-data', {
      method: 'POST',
      body: JSON.stringify({ confirm: 'DELETE_ALL_MY_DATA' }),
    }),
};

/**
 * Audiobook mode — narration requests and the cached MP3 stream.
 */
export const audioApi = {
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
};

/**
 * Every route-scoped group, in one object.
 *
 * The facade in `api.ts` uses this to look a method up by name without
 * knowing which group holds it, and to take each method's type straight
 * from the implementation rather than restating it.
 */
export const routeGroups = {
  ...chatsApi,
  ...resourcesApi,
  ...practiceApi,
  ...flashcardsApi,
  ...analyticsApi,
  ...dataApi,
  ...audioApi,
};
