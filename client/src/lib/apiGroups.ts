/**
 * The API groups that only the lazily-loaded teacher and admin pages use.
 *
 * ## Why these are not in `api.ts`
 *
 * The API client was one object with one property per group. Because the
 * object was a single export, **every group was in the entry chunk** — the
 * one file every route waits for — even though a student's first visit
 * never calls the admin console, the cohort endpoints, or the teacher
 * notes.
 *
 * The entry chunk's cost is paid twice: once as bytes over the network,
 * and once as parse and compile work, which a throttled device multiplies.
 * On a phone that is the difference between the shell arriving at 1.2s and
 * at 1.5s, and the shell is on the critical path of *every* route.
 *
 * These groups are imported directly by the pages that use them. Those
 * pages are already lazy-loaded route chunks, so the endpoints arrive
 * with the page that needs them, and the entry chunk shrinks.
 *
 * ## What did not move, and why
 *
 * `announcements` stayed in `api.ts`, even though most of it is
 * teacher-only, because the shell's notification bell reads
 * `announcements.inbox` and `announcements.unreadCount` on every page.
 * Splitting it would have meant the shell importing from two modules for
 * one bell.
 */
import type {
  Announcement,
  AnnouncementInboxItem,
  Assignment,
  AssignmentProgress,
  AssignmentStatsRow,
  AssignmentTarget,
  AssignedFeedItem,
  AtRiskAlert,
  AtRiskReason,
  Cohort,
  CohortMember,
  CohortMemberRole,
  CohortSettings,
  RecommendedPractice,
  Role,
  StudentCard,
  TeacherNote,
  PerformanceSnapshot,
  User,
  AlertThresholdConfig,
} from '@shared/types';
import type {
  LeaderboardEntry,
  LeaderboardMetric,
  LeaderboardResult,
} from '@shared/leaderboard';
import { API_BASE, req } from './apiCore';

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

/**
 * The admin console's endpoints.
 *
 * These four used to be called from AdminPage with a raw `fetch` and
 * `await r.json()`. The server answers every JSON route with the
 * envelope `{ ok: true, data: ... }`, so the page was reading the
 * ENVELOPE as the payload: `health.ollama_models` was `undefined`, and
 * `health.ollama_models.length` threw. The admin console rendered a
 * blank page.
 *
 * `req()` unwraps `.data`, so the payload lands where the page expects
 * it. The page also no longer hand-rolls the fetch, so a non-2xx answer
 * arrives as an ApiError with the server's message.
 */
export const adminApi = {
  health: (): Promise<AdminHealth> => req<AdminHealth>('/admin/health'),
  users: (): Promise<AdminUser[]> => req<AdminUser[]>('/admin/users'),
  cohorts: (): Promise<AdminCohort[]> => req<AdminCohort[]>('/admin/cohorts'),
  setRole: (userId: string, role: Role): Promise<{ id: string; role: Role }> =>
    req<{ id: string; role: Role }>(`/admin/users/${userId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),
};

/**
 * Phase 6 — cohorts.
 */
export const cohortsApi = {
  list: (): Promise<Cohort[]> => req<Cohort[]>('/cohorts'),
  create: (body: {
    name: string;
    institution?: string | null;
    academic_year?: string | null;
    description?: string | null;
  }): Promise<Cohort> =>
    req<Cohort>('/cohorts', { method: 'POST', body: JSON.stringify(body) }),
  get: (id: string): Promise<Cohort> => req<Cohort>(`/cohorts/${id}`),
  /** A student joins a class with its code. */
  join: (code: string): Promise<Cohort> =>
    req<Cohort>('/cohorts/join', { method: 'POST', body: JSON.stringify({ code }) }),
  /** The code students join with. Teachers only. */
  joinCode: (id: string): Promise<{ code: string }> => req(`/cohorts/${id}/join-code`),
  resetJoinCode: (id: string): Promise<{ code: string }> =>
    req(`/cohorts/${id}/join-code`, { method: 'POST' }),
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
  /** Checks every student now. The answer is only counts; read `alerts` after. */
  recomputeAlerts: (id: string): Promise<unknown> =>
    req<unknown>(`/cohorts/${id}/alerts/recompute`, { method: 'POST' }),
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
    by_reason: Record<AtRiskReason, number>;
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
};

/**
 * Phase 6 — students.
 */
export const studentsApi = {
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
};

/**
 * Phase 6 — assignments.
 */
export const assignmentsApi = {
  list: (): Promise<Assignment[]> => req<Assignment[]>('/assignments'),
  create: (
    body: Partial<Assignment> & { student_ids?: string[]; cohort_id: string; title: string; topic: string }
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
};

/**
 * Phase 7 — recommended practice (no teacher assigned).
 */
export const recommendedApi = {
  list: (limit = 10): Promise<RecommendedPractice[]> => {
    const q = limit ? `?limit=${limit}` : '';
    return req<RecommendedPractice[]>(`/practice/recommended${q}`);
  },
};

/**
 * Phase 6 — private teacher notes.
 */
export const notesApi = {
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
};

/**
 * Phase 6 — reports (PDF + CSV). These are NOT JSON — they stream
 * binary. The UI calls window.open(url, '_blank') on them. Exposed as
 * pure URL builders so they can also be used in <a href> links.
 */
export const reportsApi = {
  classPdfUrl: (cohortId: string): string => `${API_BASE}/reports/cohorts/${cohortId}/pdf`,
  studentPdfUrl: (studentId: string): string => `${API_BASE}/reports/students/${studentId}/pdf`,
  rosterCsvUrl: (cohortId: string): string => `${API_BASE}/reports/cohorts/${cohortId}/roster.csv`,
  atRiskCsvUrl: (cohortId: string): string => `${API_BASE}/reports/cohorts/${cohortId}/at-risk.csv`,
};

export type { LeaderboardEntry };
