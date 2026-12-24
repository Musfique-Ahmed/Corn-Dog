// Shared types used by both server and client.

export type ChatMode = 'study' | 'practice';

export type ResourceType =
  | 'pdf'
  | 'notes'
  | 'image'
  | 'url'
  | 'youtube'
  | 'textbook'
  | 'text';

export type ResourceStatus = 'uploading' | 'processing' | 'ready' | 'failed';

export type QuestionType =
  | 'mcq'
  | 'true_false'
  | 'sba'
  | 'short_answer'
  | 'clinical_reasoning'
  | 'viva'
  | 'case_based';

export type PracticePool = 'exam' | 'ai';

export type Difficulty = 'easy' | 'medium' | 'hard';

export type StudyLevel = 'pre_clinical' | 'clinical' | 'internship';

export type Language = 'english' | 'bangla' | 'banglish';

export type MedicalTerminology = 'standard' | 'simplified';

export type ResponseStyle = 'concise' | 'balanced' | 'detailed';

export type Theme = 'light' | 'dark' | 'system';

/**
 * Supported clinical guideline regions. Used both for the user's permanent
 * `practicing_area` preference and as the per-session `clinical_guidelines_region`
 * override (which defaults to the practicing area).
 *
 * Region codes mirror the source tags on resources and the disclosure the model
 * is asked to emit. Adding a region here requires also extending the SQL CHECK
 * constraint in db/migrations.
 */
export type GuidelineRegion =
  | 'bangladesh'
  | 'india'
  | 'pakistan'
  | 'united_kingdom'
  | 'united_states'
  | 'global_who';

export const GUIDELINE_REGIONS: ReadonlyArray<{
  code: GuidelineRegion;
  label: string;
}> = [
  { code: 'bangladesh', label: 'Bangladesh' },
  { code: 'india', label: 'India' },
  { code: 'pakistan', label: 'Pakistan' },
  { code: 'united_kingdom', label: 'United Kingdom' },
  { code: 'united_states', label: 'United States' },
  { code: 'global_who', label: 'Global/WHO' },
] as const;

export function isGuidelineRegion(value: unknown): value is GuidelineRegion {
  return (
    typeof value === 'string' &&
    GUIDELINE_REGIONS.some((r) => r.code === value)
  );
}

/** Human-readable region label. Falls back to raw code for unknown values. */
export function guidelineRegionLabel(code: GuidelineRegion | null | undefined): string {
  if (!code) return '';
  const hit = GUIDELINE_REGIONS.find((r) => r.code === code);
  return hit ? hit.label : code;
}

/**
 * A YouTube video id.
 *
 * The id is the only part of a YouTube URL the application keeps. It is
 * interpolated into the embed path the client builds
 * (`https://www.youtube.com/embed/${id}`) and into the watch-page URL the
 * server fetches. Without a constraint on its shape, a submitted URL such
 * as `https://www.youtube.com/watch?v=../../evil` puts an
 * attacker-chosen path segment into both.
 *
 * YouTube's ids are 11 characters drawn from `[A-Za-z0-9_-]`. The
 * constraint below is exactly that, so it accepts every real id and
 * nothing else.
 */
export const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/**
 * Whether a string is a well-formed YouTube video id.
 *
 * Shared by the server (which refuses to store or fetch a malformed id)
 * and the client (which refuses to build an embed path from one), so the
 * two cannot disagree about what counts as an id.
 */
export function isYouTubeVideoId(value: unknown): value is string {
  return typeof value === 'string' && YOUTUBE_ID_PATTERN.test(value);
}

export interface User {
  id: string;
  email: string;
  name: string;
  avatar?: string | null;
  university?: string | null;
  academic_year?: string | null;
  study_level?: string | null;
  subjects?: string[];
  learning_style?: string | null;
  /**
   * Permanent clinical guideline region the student practices in.
   * The Customize modal's session override defaults to this, but can be
   * changed for the current session without altering this stored value.
   */
  practicing_area?: GuidelineRegion | null;
  /**
   * Phase 6 — global role (student | teacher | admin). Defaults to
   * 'student' for legacy rows. Drives the high-level authorization
   * decisions via requireRole/requireTeacher/requireAdmin helpers.
   */
  role?: Role;
  created_at: string;
  updated_at: string;
}

export interface UserPreferences {
  user_id: string;
  theme: Theme;
  response_style: ResponseStyle;
  study_level: StudyLevel;
  language: Language;
  medical_terminology: MedicalTerminology;
  show_sources: boolean;
  show_confidence: boolean;
  show_insights: boolean;
  strict_source_mode: boolean;
  /**
   * Whether the persistent Audiobook player overlay is enabled. When false
   * the player is hidden even if `audiobookEnabled` is set in localStorage;
   * when true the chat header surfaces a toggle and Listen buttons appear on
   * each assistant message. Defaults to `false`.
   */
  audiobook_enabled: boolean;
  /**
   * Whether assistant messages with image/figure references should be
   * rewritten server-side as alt-text-style prose before being sent to the
   * TTS provider. When `false`, image markdown is stripped silently and the
   * narration continues with text only. Defaults to `false`.
   */
  show_visualizations: boolean;
}

export interface Chat {
  id: string;
  user_id: string;
  title: string;
  mode: ChatMode;
  folder_id?: string | null;
  created_at: string;
  updated_at: string;
}

export type MessageRole = 'user' | 'assistant' | 'system';

export interface Message {
  id: string;
  chat_id: string;
  role: MessageRole;
  content: string;
  confidence_score?: number | null;
  generation_meta?: GenerationMeta | null;
  created_at: string;
}

export interface Resource {
  id: string;
  user_id: string;
  name: string;
  type: ResourceType;
  subject?: string | null;
  source_url?: string | null;
  file_path?: string | null;
  mime_type?: string | null;
  size?: number | null;
  status: ResourceStatus;
  error?: string | null;
  usage_count: number;
  /**
   * Optional clinical guideline region this resource belongs to. Resources
   * uploaded before region tagging shipped — or general references — keep a
   * NULL value and remain usable (no region is falsely inferred).
   */
  guideline_region?: GuidelineRegion | null;
  metadata?: Record<string, unknown>;
  uploaded_at: string;
  updated_at: string;
}

export interface ResourceChunk {
  id: string;
  resource_id: string;
  chunk_index: number;
  content: string;
  page_number?: number | null;
  section?: string | null;
  /**
   * Human-readable page label (e.g. "Page 412"). Derived from `page_number`
   * at ingest time and persisted so legacy citations render without
   * recomputation. Null for non-document resources and for chunks that
   * pre-date Phase 3 (those still fall back to "Page N" in the UI).
   */
  page_label?: string | null;
  /**
   * Char offset of this chunk's start within its page text (or full text
   * for non-page-scoped resources). Best-effort — null on legacy chunks.
   * Used by the Resource Viewer's optional highlight overlay.
   */
  source_start?: number | null;
  /** Char offset of this chunk's end within its page text. */
  source_end?: number | null;
  /** First cue start time, in seconds, for video chunks. Null for documents. */
  seek_seconds?: number | null;
  /** End time of the last cue in the chunk, in seconds. Null for documents. */
  duration_seconds?: number | null;
  metadata?: Record<string, unknown>;
  embedding?: number[];
  embedding_dim?: number | null;
  /**
   * The model that produced `embedding` — the chunk's embedding space.
   *
   * A vector is only comparable with vectors from the same model, so the
   * model travels with the vector. Null on chunks written before the
   * space was recorded; those are only comparable with a query in the
   * lexical fallback's space.
   */
  embedding_model?: string | null;
}

export interface SourceUsed {
  id: string;
  message_id: string;
  resource_id: string;
  chunk_id: string;
  relevance_score: number;
  excerpt: string;
  page_number?: number | null;
  section?: string | null;
  /** Mirrors ResourceChunk.page_label — see ResourceChunk for semantics. */
  page_label?: string | null;
  /** Mirrors ResourceChunk.seek_seconds — see ResourceChunk for semantics. */
  seek_seconds?: number | null;
  /** Mirrors ResourceChunk.duration_seconds — see ResourceChunk for semantics. */
  duration_seconds?: number | null;
  /** How the material reached the answer — see SourceKind. */
  source_kind?: SourceKind;
  used_in_answer: boolean;
}

export interface PracticeQuestion {
  id: string;
  user_id: string;
  resource_id?: string | null;
  topic?: string | null;
  difficulty?: Difficulty | null;
  question_type: QuestionType;
  question: string;
  options?: string[] | null;
  correct_answer?: unknown;
  explanation?: string | null;
  source_chunk_ids?: string[];
  created_at: string;
  // Phase 4 — two-pool practice mode
  pool_type?: PracticePool;
  subtopic?: string | null;
  exam_years?: number[];
  frequency?: number;
  probability?: number;
  importance?: number;
  most_recent_year?: number | null;
  why_this_matters?: string | null;
  resource_ids?: string[];
  /**
   * True when the user has at least one attempt row for this question.
   * Derived on read by `listPoolQuestions` — never persisted on the row.
   */
  answered?: boolean;
}

export interface PracticeAttempt {
  id: string;
  user_id: string;
  question_id: string;
  answer?: unknown;
  correct?: boolean | null;
  score?: number | null;
  response_time?: number | null;
  attempted_at: string;
  // Phase 4 — denormalized fields for pool-aware analytics
  pool_type?: PracticePool | null;
  question_topic?: string | null;
  question_difficulty?: Difficulty | null;
  question_question_type?: QuestionType | null;
}

export interface Flashcard {
  id: string;
  user_id: string;
  resource_id?: string | null;
  front: string;
  back: string;
  topic?: string | null;
  created_at: string;
}

export type ConfidenceLevel = 'low' | 'moderate' | 'high';

export interface ConfidenceResult {
  score: number;
  level: ConfidenceLevel;
  reasons: string[];
  /**
   * The positions of retrieved sources the answer did not cite.
   *
   * Surfaced so the reader can tell a well-grounded answer from one
   * that ignored the evidence it was given. Empty when every retrieved
   * source was cited, or when nothing was retrieved.
   */
  unsupported_citations?: number[];
  /**
   * The `[n]` markers in the answer that name no retrieved source.
   *
   * A citation to a source that does not exist is the exact failure
   * the product claims to prevent, so it is counted and reported
   * rather than quietly ignored.
   */
  fabricated_citations?: number[];
}

/**
 * How the material an attribution points at reached the answer.
 *
 * - `direct` — the source's text appears in the answer verbatim.
 * - `paraphrase` — the source supports the answer, but in the
 *   model's own words.
 * - `synthesis` — the answer combines several sources.
 * - `secondary` — the source is surfaced as context rather than as
 *   support for a claim.
 */
export type SourceKind = 'direct' | 'paraphrase' | 'synthesis' | 'secondary';

export interface SourceAttribution {
  resource_id: string;
  resource_name: string;
  resource_type: ResourceType;
  chunk_id: string;
  page_number?: number | null;
  section?: string | null;
  /** Human-readable page label. When null but page_number is set, fall back to "Page N" in the UI. */
  page_label?: string | null;
  /** First cue start time, in seconds, for video chunks. */
  seek_seconds?: number | null;
  /** End time of the last cue in the chunk, in seconds. */
  duration_seconds?: number | null;
  excerpt: string;
  relevance_score: number;
  /**
   * Whether the material was quoted or paraphrased.
   *
   * Optional because a record written before F4-T4 has no kind; the
   * client treats an absent kind as `direct`, which is what those
   * records were.
   */
  source_kind?: SourceKind;
}

export interface RetrievalResult {
  chunk_id: string;
  resource_id: string;
  content: string;
  page_number?: number | null;
  section?: string | null;
  /** Human-readable page label; see ResourceChunk.page_label. */
  page_label?: string | null;
  source_start?: number | null;
  source_end?: number | null;
  seek_seconds?: number | null;
  duration_seconds?: number | null;
  score: number;
  /**
   * Guideline region the parent resource is tagged with. Null when the
   * resource has no region metadata. RAG reorders retrieval to surface
   * same-region chunks first when a region is requested.
   */
  guideline_region?: GuidelineRegion | null;
}

/**
 * Locator handed to the Resource Viewer so it can open at the right
 * location. `pageNumber` is the 1-indexed page (PDF), `seekSeconds` is the
 * playback position (video). At least one of the two is set whenever a
 * viewer entry point is reachable from a source click.
 */
export interface ResourceLocator {
  pageNumber?: number;
  pageLabel?: string;
  seekSeconds?: number;
}

/**
 * Client-side analytics event types — mirrors the server `EventType` union
 * in server/analytics/service.ts. Kept here so the typed `api.trackEvent`
 * helper in client/src/lib/api.ts can reject unknown event names at
 * compile time.
 */
export type ClientEventType =
  | 'source_opened'
  | 'resource_viewed'
  | 'source_location_opened'
  | 'video_seek_to_source'
  | 'audiobook_toggled'
  | 'audio_playback_started'
  | 'audio_playback_completed'
  | 'tts_generation_failed'
  | 'practice_question_filtered'
  | 'practice_question_detail_opened'
  | 'study_advice_viewed';

/**
 * Per-chat playback state persisted to localStorage under
 * `trustcal.audiobook.<chatId>`. Anything that's truly session-only
 * (current blob URL, transient errors, isPlaying) lives in the runtime
 * context, NOT in this envelope.
 */
export interface AudiobookPersistedState {
  /** Message id currently selected. Null = "no track selected yet". */
  currentTrackMessageId: string | null;
  /** Playback position within the current track, seconds. */
  positionSeconds: number;
  /** Playback rate multiplier (1 / 1.25 / 1.5 / 2). */
  playbackSpeed: number;
}

export interface ChatRequest {
  chat_id: string;
  message: string;
  resource_ids?: string[];
  options?: {
    language?: Language;
    response_style?: ResponseStyle;
    study_level?: StudyLevel;
    medical_terminology?: MedicalTerminology;
    strict_source_mode?: boolean;
  };
  /**
   * Session-only clinical guideline region. Defaults to the user's permanent
   * `practicing_area` server-side when omitted. The server trusts this field
   * only after validation against `GUIDELINE_REGIONS`; it never reads a
   * raw string from the wire.
   */
  guideline_region?: GuidelineRegion;
}

export interface ChatStreamEvent {
  type:
    | 'start'
    | 'plan'
    | 'retrieval'
    | 'answer_start'
    | 'answer_delta'
    | 'sources'
    | 'confidence'
    | 'done'
    | 'error';
  data: unknown;
}

export interface GenerationPlan {
  understood: string;
  selected_resources: Array<{
    id: string;
    name: string;
    type: ResourceType;
  }>;
  retrieval_query: string;
}

export interface GenerationMeta {
  plan: GenerationPlan;
  retrieval: {
    chunks_considered: number;
    chunks_used: number;
    retrieval_time_ms: number;
  };
  generation: {
    model: string;
    tokens_streamed?: number;
    time_to_first_token_ms?: number;
    total_time_ms?: number;
  };
  confidence: ConfidenceResult;
  sources: SourceAttribution[];
  /**
   * Effective guideline region the server used for this turn. Echoed back
   * so the client can show a disclosure banner ("Guideline region used: X")
   * without trusting the model to insert the string itself.
   */
  guideline_region_used?: GuidelineRegion | null;
  /**
   * True when regional preference was applied — i.e. retrieval was reordered
   * or filtered by region, or the prompt told the model to prioritize it.
   * Always true when a region is set, regardless of whether regional chunks
   * were available.
   */
  guideline_region_applied?: boolean;
}

// ---------------------------------------------------------------------------
// Phase 5 — Practice performance snapshot
//
// Returned by GET /api/practice/performance. Every section is derived from
// real `practice_attempts` rows; nothing is fabricated. Honest empty
// states are encoded as `null` accuracy (vs. the misleading 0%).
// ---------------------------------------------------------------------------

/**
 * Per-type accuracy row.
 *  - `attempts` counts graded attempts only (`correct IS NOT NULL`).
 *  - `accuracy` is null when there are zero graded attempts OR when the
 *    type is not auto-graded (`short_answer`, `clinical_reasoning`, `viva`).
 *  - `auto_graded` is false for the free-text types — the UI shows
 *    "N/A — not auto-graded" instead of a pass/fail percentage.
 */
export type AccuracyByType = {
  question_type: QuestionType;
  attempts: number;
  accuracy: number | null;
  auto_graded: boolean;
};

/**
 * Per-pool accuracy row. Two rows in the snapshot (exam + ai).
 * `accuracy` is null when there are zero graded attempts in that pool.
 */
export type PoolAccuracy = {
  pool: PracticePool;
  attempts: number;
  accuracy: number | null;
};

/**
 * Weak-topic row. Gated server-side to attempts >= 3 AND accuracy < 0.6.
 * The threshold is documented inline in the advice-engine code and in the
 * UI subtitle.
 */
export type WeakTopic = {
  topic: string;
  attempts: number;
  accuracy: number;
};

/**
 * One week in the 6-week accuracy trend. `accuracy` is null when the week
 * has zero graded attempts (honest empty state, never 0%).
 */
export type TrendWeek = {
  /** ISO date (YYYY-MM-DD) of the Monday that starts the bucket. */
  week_start: string;
  /** Graded attempts in this week. */
  attempts: number;
  /** graded_correct / graded_attempts, or null when attempts === 0. */
  accuracy: number | null;
};

/**
 * A single study-advice item. `key` is the deterministic, machine-readable
 * rule id (e.g. `weak_topic`); `text` is the rendered advice. The LLM is
 * only allowed to rewrite `text`, never `key` or any underlying numbers.
 */
export type AdviceItem = {
  key: string;
  text: string;
  /**
   * Internal: the deterministic inputs the rule consumed (for audit /
   * future telemetry). Not rendered to clients. Optional so this type
   * stays close to the wire-format payload returned by the server.
   */
  sources?: Record<string, unknown>;
};

/**
 * The full performance snapshot returned by `/api/practice/performance`.
 * `trend_weeks` always has exactly 6 entries; `advice` is capped at 3.
 */
export interface PerformanceSnapshot {
  range: { from: string; to: string };
  accuracy_by_type: AccuracyByType[];
  pool_accuracy: PoolAccuracy[];
  weak_topics: WeakTopic[];
  trend_weeks: TrendWeek[];
  advice: AdviceItem[];
  /** Echo of totals so the UI can show "based on N attempts". */
  total_attempts: number;
  /** Graded-attempt count (correct IS NOT NULL) used for `volume_low`. */
  total_graded_attempts: number;
  /** Practice streak in days — same definition as the dashboard. */
  streak_days: number;
}

// ---------------------------------------------------------------------------
// Phase 6 — Roles, cohorts, assignments, announcements, teacher notes,
// at-risk alerts.
//
// All new types live alongside the existing snapshot types so a single
// `@shared/types` import is still the entry point.
// ---------------------------------------------------------------------------

/** Global user role — drives the high-level authorization decisions. */
export type Role = 'student' | 'teacher' | 'admin';

/** Per-cohort role for members. Independent of the global Role. */
export type CohortMemberRole = 'student' | 'teacher' | 'ta';

/** Status of an assignment, as editable by the issuing teacher. */
export type AssignmentStatus = 'draft' | 'active' | 'closed';

/** Whether an assignment applies to everyone in a cohort or to a subset. */
export type AssignmentTargetKind = 'cohort' | 'individual';

/**
 * Per-cohort JSONB settings. Documented in db/migrations/008_roles_cohorts.sql
 * and enforced partially in code — `notes_visibility` is enforced via the
 * physically separate `teacher_notes` table.
 */
export interface CohortSettings {
  privacy?: {
    /** Teacher can see this student's academic analytics (always true in P6). */
    academic_open_to_teacher?: boolean;
    /** Teacher can see this student's chats/resources (always false in P6). */
    private_content_visible?: boolean;
    notes_visibility?: 'teacher_admin_only' | string;
  };
  at_risk?: {
    /** Rolling 30d accuracy floor below which the student is flagged. */
    min_accuracy?: number;
    /** Min attempts before accuracy is evaluated. */
    min_attempts?: number;
    /** Upper bound on AI-share before flagging. */
    max_ai_dependency?: number;
    /**
     * Days without analytics_events before flagging as inactive.
     *
     * The canonical name is `inactivity_days` — the same name the API
     * and `AlertThresholdConfig` use. `inactive_days` is the legacy
     * spelling, still read for settings stored under it.
     */
    inactivity_days?: number;
    /** @deprecated Legacy spelling of `inactivity_days`. Still read. */
    inactive_days?: number;
    /** Phase 7 — accuracy drop vs prior window that fires `declining_performance`. */
    declining_drop_pct?: number;
    /** Phase 7 — window (days) for the recent half of the declining-perf comparison. */
    declining_window_days?: number;
  };
  leaderboard?: {
    metric?: string;
    show_names?: boolean;
    top_n?: number;
  };
}

/** A cohort / class managed by a teacher. */
export interface Cohort {
  id: string;
  name: string;
  institution: string | null;
  academic_year: string | null;
  description: string | null;
  settings: CohortSettings;
  created_at: string;
  updated_at: string;
}

/** A user's membership row in a cohort, with the per-cohort role. */
export interface CohortMember {
  cohort_id: string;
  user_id: string;
  role: CohortMemberRole;
  joined_at: string;
}

/** A teacher-issued question targeted at a cohort or individual students. */
export interface Assignment {
  id: string;
  cohort_id: string;
  teacher_id: string;
  title: string;
  description: string | null;
  topic: string;
  difficulty: Difficulty;
  question_type: 'sba' | 'true_false' | 'case_based' | 'short_answer';
  due_at: string | null;
  target_kind: AssignmentTargetKind;
  practice_question_id: string | null;
  /** Phase 7 — source exam question for mapped_exam assignments. */
  exam_question_id: string | null;
  /** Phase 7 — which resources ground AI generation. Empty for mapped_exam. */
  resource_ids: string[];
  /** Phase 7 — 'ai_generated' uses resource scope; 'mapped_exam' reuses an exam question. */
  generator_mode: 'ai_generated' | 'mapped_exam';
  status: AssignmentStatus;
  created_at: string;
  updated_at: string;
}

/** Phase 7 — Per-student progress on a single assignment. */
export interface AssignmentProgress {
  assignment_id: string;
  student_id: string;
  started_at: string | null;
  completed_at: string | null;
  /** 0..1, NULL until first graded attempt. */
  score: number | null;
  attempt_count: number;
  best_score: number | null;
  last_attempt_id: string | null;
  updated_at: string;
}

/** Phase 7 — One row in the student Assigned feed. */
export interface AssignedFeedItem {
  assignment: Assignment;
  teacher_name: string;
  cohort_name: string;
  progress: AssignmentProgress | null;
  badge: AssignmentBadgeKey;
}

/** Phase 7 — Teacher aggregate view of one assignment. */
export interface AssignmentStatsRow {
  assignment: Assignment;
  assigned_count: number;
  started_count: number;
  completed_count: number;
  overdue_count: number;
  /** Average of best_score across completed progress rows. null when no completed attempts. */
  average_score: number | null;
}

/** Phase 7 — Recommended practice surface (no teacher assigned). */
export type RecommendedReason = 'weak_topic' | 'recent_resources' | 'spaced_repetition';

export interface RecommendedPractice {
  topic: string;
  reason: RecommendedReason;
  suggested_question_type: QuestionType;
  suggested_difficulty: Difficulty;
  based_on_attempts: number;
}

/** A row in `assignment_targets` — pins an assignment to a specific student. */
export interface AssignmentTarget {
  assignment_id: string;
  student_id: string;
}

/** A teacher announcement posted to a cohort. */
export interface Announcement {
  id: string;
  cohort_id: string;
  teacher_id: string;
  title: string;
  body: string;
  created_at: string;
}

/** A read receipt for an announcement. */
export interface AnnouncementRead {
  announcement_id: string;
  user_id: string;
  read_at: string;
}

/** An inbox row — an announcement with the recipient-specific read state. */
export interface AnnouncementInboxItem extends Announcement {
  cohort_name: string;
  read: boolean;
}

/** A teacher's private note about a student. */
export interface TeacherNote {
  id: string;
  teacher_id: string;
  student_id: string;
  body: string;
  created_at: string;
  updated_at: string;
}

/** Reason code for an at-risk alert — drives both copy and color in the UI. */
export type AtRiskReason =
  | 'low_accuracy'
  | 'low_engagement'
  | 'high_ai_dependency'
  | 'inactive'
  | 'declining_performance';

/** A single at-risk alert row. Resolved alerts stay in the table for audit. */
export interface AtRiskAlert {
  id: string;
  cohort_id: string;
  student_id: string;
  /** Present in a class's list of alerts. */
  student_name?: string;
  reason: AtRiskReason;
  metric_value: number | null;
  threshold: number | null;
  computed_at: string;
  resolved_at: string | null;
}

/**
 * The session envelope returned by `/api/auth/whoami`. The client mirrors
 * this into SessionContext; the server is the only authoritative source.
 */
export interface AuthSession {
  user: User & { role: Role };
  role: Role;
  cohorts: Array<CohortWithRole>;
}

/**
 * The bootstrap envelope returned by `/api/auth/bootstrap`.
 *
 * It carries the session **and** the profile **and** the preferences, so
 * the client can render the application from a single round trip.
 *
 * The client used to assemble these from three requests made in series:
 * `whoami` first, and only after it answered, the profile and the
 * preferences. That put two round trips on the critical path of the first
 * paint, before any of the application could be shown.
 *
 * The profile is the user row, which the session already carries — it is
 * repeated here because the client reads it from a field of its own, and
 * the two must not drift apart.
 */
export interface AuthBootstrap extends AuthSession {
  profile: User & { role: Role };
  preferences: UserPreferences;
}

/**
 * A cohort together with the caller's membership role in it.
 *
 * The session routes used to fetch the cohort list and then look up each
 * membership separately, so the number of queries grew with the number of
 * cohorts. This is the shape a single query produces: the cohort columns and
 * the membership role, read together.
 */
export type CohortWithRole = Cohort & { member_role: CohortMemberRole };

/** A row in the persona picker shown on the sign-in screen. */
export interface Persona {
  id: string;
  email: string;
  name: string;
  role: Role;
}

/** Assignment status badge computed from assignment + the student's view. */
export type AssignmentBadgeKey =
  | 'closed'
  | 'completed'
  | 'assigned'
  | 'due-soon'
  | 'due-today'
  | 'overdue';

/** Wire shape for `GET /api/students?view=cards` — per-student dashboard tile. */
export interface StudentCard {
  id: string;
  email: string;
  name: string;
  cohort_id: string;
  cohort_name: string;
  joined_at: string;
  total_attempts: number;
  accuracy: number | null;
  ai_share: number | null;
  streak_days: number;
  at_risk: boolean;
}

/**
 * Phase 7 — Effective at-risk thresholds after defaults are merged. The
 * server reads `cohorts.settings.at_risk` and returns this shape; clients
 * never hardcode these values.
 */
export interface AlertThresholdConfig {
  min_accuracy: number;
  min_attempts: number;
  max_ai_dependency: number;
  inactivity_days: number;
  declining_drop_pct: number;
  declining_window_days: number;
}
