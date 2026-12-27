/**
 * Phase 4 — Practice pipeline types (ingest, filter, sort, list).
 *
 * All types are derived from `PracticeQuestion` (shared/types.ts) where
 * possible to keep the read path and the type system in lock-step. New
 * fields added to PracticeQuestion in the future will flow through these
 * automatically.
 */

import type {
  AccuracyByType,
  AdviceItem,
  Difficulty,
  PerformanceSnapshot,
  PoolAccuracy,
  PracticeAttempt,
  PracticePool,
  PracticeQuestion,
  QuestionType,
  TrendWeek,
  WeakTopic,
} from '../../shared/types';

export type {
  AccuracyByType,
  AdviceItem,
  PerformanceSnapshot,
  PoolAccuracy,
  TrendWeek,
  WeakTopic,
};

/** Year span used to normalize a raw exam `frequency` count. */
export const EXAM_YEARS_REPRESENTED_DEFAULT = 6;

/**
 * Shape of a single exam question as it appears in a JSON ingest payload.
 * `resource_ids` is optional — exam items that have no resource mapping
 * are still stored (with `resource_ids = []`).
 */
export interface ExamQuestionIngest {
  topic: string;
  subtopic?: string | null;
  difficulty: Difficulty;
  question_type: QuestionType;
  question: string;
  options?: string[] | null;
  correct_answer: unknown;
  explanation?: string | null;
  exam_years: number[];
  frequency: number;
  most_recent_year: number;
  years_represented?: number;
  resource_ids?: string[];
}

/** Result of `importExamQuestions`. */
export interface ExamIngestResult {
  ingested: number;
  skipped: number;
  errors: Array<{ index: number; reason: string }>;
}

/** Pool filter for the Library tab. `null` / `undefined` = all pools. */
export type PoolFilterValue = PracticePool | 'all';

/** Filter accepted by `listPoolQuestions`. All fields are optional. */
export interface PoolFilter {
  pool?: PoolFilterValue;
  type?: QuestionType;
  difficulty?: Difficulty;
  /**
   * `true` = only questions with at least one attempt row,
   * `false` = only un-attempted questions.
   * `undefined` = no constraint.
   */
  answered?: boolean;
  topic?: string;
  /** Resource scoping — M:N join against `practice_question_resources`. */
  resource_ids?: string[];
}

/** Sort key for the Library tab. Default is `importance`. */
export type PoolSort = 'importance' | 'probability' | 'most_recent_year' | 'created_at';

/** Library list row. Mirrors PracticeQuestion with the `answered` flag. */
export type PoolListItem = PracticeQuestion & {
  answered: boolean;
};

/** Stats payload with optional pool filter and per-type breakdown. */
export interface PoolStats {
  /** Every answer, including written ones that are never graded. */
  answered: number;
  /** Graded answers only: the denominator of `accuracy`. */
  total_attempts: number;
  total_questions: number;
  accuracy: number;
  practice_streak: number;
  by_topic: Array<{ topic: string; attempts: number; accuracy: number; mastery: number }>;
  recent_attempts: PracticeAttempt[];
  /** Only populated when a single pool is requested. */
  by_type?: Array<{ question_type: QuestionType; attempts: number; accuracy: number }>;
  exam_accuracy?: number;
  ai_accuracy?: number;
}
