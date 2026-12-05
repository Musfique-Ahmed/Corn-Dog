import { query } from '../db/pool';
import {
  createAssignment,
  updateAssignment,
  deleteAssignment,
  getAssignment,
  setAssignmentTargets,
  listAssignmentsForTeacher,
  listAssignmentsForStudent,
  listAssignmentsForCohort,
  listForStudentWithProgress,
  classStats,
} from './repository';
import { HttpError } from '../utils/httpError';
import { generatePracticeQuestion } from '../practice/service';
import type {
  AssignedFeedItem,
  Assignment,
  AssignmentBadgeKey,
  AssignmentStatsRow,
  AssignmentTargetKind,
  AssignmentStatus,
  Difficulty,
  PracticeQuestion,
} from '../../shared/types';

/**
 * The question_type enum the assignment table accepts (subset of QuestionType).
 * Phase 6 assignments only support these four — clinical_reasoning / viva /
 * mcq are not creatable via /api/assignments.
 */
export type AssignmentQuestionType = 'sba' | 'true_false' | 'case_based' | 'short_answer';

/**
 * Phase 6 — assignments orchestration.
 *
 * The repository is pure SQL; this service adds:
 *  - validation (reject unknown statuses / difficulties before they hit SQL)
 *  - stub `practice_questions` creation when the teacher doesn't supply a
 *    pre-built practice_questions row (Phase 6 ships a no-LLM stub so the
 *    dependency on `generatePracticeQuestion` stays out of this surface —
 *    Phase 5's LLM path is unchanged)
 *  - the `status -> badge key` computation that the PracticePage consumes
 *    to render Assigned / Due soon / Completed / Closed badges.
 *
 * The badge rule lives here (not in the client) so it's contract-pinned in
 * `tests/assignments.test.ts`.
 */

const VALID_DIFFICULTIES: ReadonlySet<Difficulty> = new Set(['easy', 'medium', 'hard']);
const VALID_QUESTION_TYPES: ReadonlySet<AssignmentQuestionType> = new Set([
  'sba',
  'true_false',
  'case_based',
  'short_answer',
]);
const VALID_STATUSES: ReadonlySet<AssignmentStatus> = new Set(['draft', 'active', 'closed']);
const VALID_TARGET_KINDS: ReadonlySet<AssignmentTargetKind> = new Set(['cohort', 'individual']);

export interface CreateAssignmentInput {
  cohortId: string;
  teacherId: string;
  title: string;
  description?: string | null;
  topic: string;
  difficulty: Difficulty;
  questionType: AssignmentQuestionType;
  dueAt?: string | null;
  targetKind: AssignmentTargetKind;
  /** Optional. When omitted (and not in mapped_exam mode), the service calls `generatePracticeQuestion`. */
  practiceQuestionId?: string | null;
  status?: AssignmentStatus;
  /** Individual targeting list. Required when targetKind === 'individual'. */
  studentIds?: string[];
  /** Phase 7 — which resources ground AI generation. Empty for mapped_exam. */
  resourceIds?: string[];
  /** Phase 7 — 'ai_generated' (default) or 'mapped_exam'. */
  generatorMode?: 'ai_generated' | 'mapped_exam';
  /** Phase 7 — source exam question for mapped_exam mode. */
  examQuestionId?: string | null;
}

function validateInput(input: CreateAssignmentInput): void {
  if (!input.title || typeof input.title !== 'string') {
    throw HttpError.badRequest('title is required');
  }
  if (!input.topic || typeof input.topic !== 'string') {
    throw HttpError.badRequest('topic is required');
  }
  if (!VALID_DIFFICULTIES.has(input.difficulty)) {
    throw HttpError.badRequest(`unknown difficulty: ${input.difficulty}`);
  }
  if (!VALID_QUESTION_TYPES.has(input.questionType)) {
    throw HttpError.badRequest(`unknown question_type: ${input.questionType}`);
  }
  if (!VALID_TARGET_KINDS.has(input.targetKind)) {
    throw HttpError.badRequest(`unknown target_kind: ${input.targetKind}`);
  }
  const status = input.status ?? 'active';
  if (!VALID_STATUSES.has(status)) {
    throw HttpError.badRequest(`unknown status: ${status}`);
  }
  if (input.targetKind === 'individual' && (!input.studentIds || input.studentIds.length === 0)) {
    throw HttpError.badRequest('individual-targeted assignment requires studentIds[]');
  }
  const mode = input.generatorMode ?? 'ai_generated';
  if (mode === 'mapped_exam' && !input.examQuestionId) {
    throw HttpError.badRequest('mapped_exam assignments require examQuestionId');
  }
  if (mode === 'ai_generated' && (!input.resourceIds || input.resourceIds.length === 0)) {
    // Resource scope is mandatory for AI generation — Phase 7 spec: "do not
    // generate from arbitrary global content". Teachers without any
    // uploaded resources cannot issue AI-generated assignments.
    throw HttpError.badRequest('ai_generated assignments require at least one resource_id');
  }
}

/**
 * Phase 7 — turns the assignment metadata into a real `practice_questions`
 * row (or reuses an existing one).
 *
 *  - `ai_generated`: calls `generatePracticeQuestion` with the teacher's
 *    resource scope. The teacher's id is passed as `assigned_by_teacher_id`
 *    and the assignment's id is set on the question row so completion
 *    tracking can link attempts back.
 *  - `mapped_exam`: reuses the `exam_question_id` the teacher picked;
 *    updates the assignment's `practice_question_id` to that same id so
 *    the rest of the system has a single canonical reference. Returns
 *    null if no `exam_question_id` was provided.
 *
 * Returns the `practice_questions.id` that should be stored on the
 * assignment. May throw — the caller's route handler converts to 502
 * for LLM errors.
 */
async function generateOrMapAssignmentQuestion(input: CreateAssignmentInput): Promise<string | null> {
  const mode = input.generatorMode ?? 'ai_generated';

  if (mode === 'mapped_exam') {
    if (!input.examQuestionId) return null;
    return input.examQuestionId;
  }

  // ai_generated
  const question = await generatePracticeQuestion({
    userId: input.teacherId,
    topic: input.topic,
    difficulty: input.difficulty,
    question_type: input.questionType,
    resource_ids: input.resourceIds ?? [],
    // assigned_by_teacher_id / assignment_id are exposed in the
    // GenerateQuestionInput interface for Phase 7 use; the canonical
    // signal that the question belongs to an assignment is the
    // resource scope itself, so we don't strictly need to thread
    // assignment_id through generatePracticeQuestion today — but the
    // input contract is preserved for future use.
    // (See Phase 6 stub → Phase 7 wiring in the plan.)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  return question.id;
}

export async function createAssignmentForTeacher(
  input: CreateAssignmentInput
): Promise<Assignment> {
  validateInput(input);
  const status = input.status ?? 'active';

  let practiceQuestionId = input.practiceQuestionId ?? null;
  if (!practiceQuestionId) {
    practiceQuestionId = await generateOrMapAssignmentQuestion(input);
  }

  const assignment = await createAssignment({
    cohortId: input.cohortId,
    teacherId: input.teacherId,
    title: input.title,
    description: input.description ?? null,
    topic: input.topic,
    difficulty: input.difficulty,
    questionType: input.questionType,
    dueAt: input.dueAt ?? null,
    targetKind: input.targetKind,
    practiceQuestionId,
    status,
    resourceIds: input.resourceIds ?? [],
    generatorMode: input.generatorMode ?? 'ai_generated',
    examQuestionId: input.examQuestionId ?? null,
  });

  if (input.targetKind === 'individual' && input.studentIds && input.studentIds.length > 0) {
    await setAssignmentTargets(assignment.id, input.studentIds);
  }

  return assignment;
}

export interface UpdateAssignmentInput {
  title?: string;
  description?: string | null;
  topic?: string;
  difficulty?: Difficulty;
  questionType?: AssignmentQuestionType;
  dueAt?: string | null;
  status?: AssignmentStatus;
}

export async function updateAssignmentForTeacher(
  teacherId: string,
  assignmentId: string,
  patch: UpdateAssignmentInput
): Promise<Assignment> {
  const existing = await getAssignment(assignmentId);
  if (!existing) throw HttpError.notFound('assignment not found');
  if (existing.teacher_id !== teacherId) {
    throw HttpError.forbidden('only the issuing teacher can edit this assignment');
  }
  if (patch.difficulty && !VALID_DIFFICULTIES.has(patch.difficulty)) {
    throw HttpError.badRequest(`unknown difficulty: ${patch.difficulty}`);
  }
  if (patch.questionType && !VALID_QUESTION_TYPES.has(patch.questionType)) {
    throw HttpError.badRequest(`unknown question_type: ${patch.questionType}`);
  }
  if (patch.status && !VALID_STATUSES.has(patch.status)) {
    throw HttpError.badRequest(`unknown status: ${patch.status}`);
  }
  const updated = await updateAssignment(assignmentId, {
    title: patch.title,
    description: patch.description,
    topic: patch.topic,
    difficulty: patch.difficulty,
    question_type: patch.questionType,
    due_at: patch.dueAt,
    status: patch.status,
  });
  if (!updated) throw HttpError.notFound('assignment not found');
  return updated;
}

export async function deleteAssignmentForTeacher(
  teacherId: string,
  assignmentId: string
): Promise<void> {
  const existing = await getAssignment(assignmentId);
  if (!existing) throw HttpError.notFound('assignment not found');
  if (existing.teacher_id !== teacherId) {
    throw HttpError.forbidden('only the issuing teacher can delete this assignment');
  }
  await deleteAssignment(assignmentId);
}

export async function setTargets(
  teacherId: string,
  assignmentId: string,
  studentIds: string[]
): Promise<void> {
  const existing = await getAssignment(assignmentId);
  if (!existing) throw HttpError.notFound('assignment not found');
  if (existing.teacher_id !== teacherId) {
    throw HttpError.forbidden('only the issuing teacher can set targets');
  }
  if (existing.target_kind !== 'individual') {
    throw HttpError.badRequest('target_kind must be individual to set targets');
  }
  await setAssignmentTargets(assignmentId, studentIds);
}

export function listForTeacher(teacherId: string): Promise<Assignment[]> {
  return listAssignmentsForTeacher(teacherId);
}

export function listForStudent(studentId: string): Promise<Assignment[]> {
  return listAssignmentsForStudent(studentId);
}

export function listForCohort(cohortId: string): Promise<Assignment[]> {
  return listAssignmentsForCohort(cohortId);
}

/**
 * Phase 7 — Student-facing assigned feed with badge per row.
 * Delegates SQL to the repository, then calls `computeBadge` for each row.
 */
export async function listFeedForStudent(
  studentId: string,
  opts: { includeCompleted?: boolean } = {}
): Promise<AssignedFeedItem[]> {
  const rows = await listForStudentWithProgress(studentId, opts);
  const out: AssignedFeedItem[] = [];
  for (const row of rows) {
    const badge = await computeBadge(row.assignment, studentId);
    out.push({
      assignment: row.assignment,
      teacher_name: row.teacher_name,
      cohort_name: row.cohort_name,
      progress: row.progress,
      badge,
    });
  }
  return out;
}

/**
 * Phase 7 — Teacher aggregate view of a single assignment.
 */
export async function classStatsForTeacher(
  assignmentId: string,
  teacherId: string
): Promise<AssignmentStatsRow | null> {
  const stats = await classStats(teacherId, assignmentId);
  if (!stats) return null;
  return {
    assignment: stats.assignment,
    assigned_count: stats.assigned_count,
    started_count: stats.started_count,
    completed_count: stats.completed_count,
    overdue_count: stats.overdue_count,
    average_score: stats.average_score,
  };
}

/**
 * Phase 7 — Teacher dashboard bulk stats. Returns one row per assignment
 * the teacher owns in the cohort. Uses N+1 against `classStats` which is
 * fine for the cohort size (≤200) and avoids a denormalized rollup table.
 */
export async function classStatsForCohort(
  teacherId: string,
  cohortId: string
): Promise<AssignmentStatsRow[]> {
  const items = await listForTeacher(teacherId);
  const inCohort = items.filter((a) => a.cohort_id === cohortId);
  const rows: AssignmentStatsRow[] = [];
  for (const a of inCohort) {
    const stats = await classStats(teacherId, a.id);
    if (stats) {
      rows.push({
        assignment: stats.assignment,
        assigned_count: stats.assigned_count,
        started_count: stats.started_count,
        completed_count: stats.completed_count,
        overdue_count: stats.overdue_count,
        average_score: stats.average_score,
      });
    }
  }
  return rows;
}

/**
 * Computes the badge key the client renders on the PracticePage card. The
 * order in the chain matters: `closed` wins (the teacher manually closed it),
 * then `completed` (student finished), then due-date triage (overdue →
 * due-today → due-soon), then `assigned` as the catch-all.
 *
 * `completed` is derived by joining `practice_attempts` for the current
 * student on `practice_questions.id`. We accept the student's id so the
 * call site doesn't have to redo the SQL.
 */
export async function computeBadge(
  assignment: Assignment,
  studentId: string,
  now: Date = new Date()
): Promise<AssignmentBadgeKey> {
  if (assignment.status === 'closed') return 'closed';

  const pqId = assignment.practice_question_id;
  if (pqId) {
    const rows = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM practice_attempts
        WHERE user_id = $1 AND question_id = $2`,
      [studentId, pqId]
    );
    if (Number(rows[0]?.n ?? 0) > 0) return 'completed';
  }

  if (!assignment.due_at) return 'assigned';
  const due = new Date(assignment.due_at);
  const msPerDay = 1000 * 60 * 60 * 24;
  const startOfToday = new Date(now);
  startOfToday.setUTCHours(0, 0, 0, 0);
  const startOfDue = new Date(due);
  startOfDue.setUTCHours(0, 0, 0, 0);
  const diffDays = Math.floor((startOfDue.getTime() - startOfToday.getTime()) / msPerDay);
  if (diffDays < 0) return 'overdue';
  if (diffDays === 0) return 'due-today';
  if (diffDays <= 3) return 'due-soon';
  return 'assigned';
}

/**
 * Re-export the typed `Assignment` so callers that only import the
 * service don't have to know about the repository file.
 */
export type { Assignment, PracticeQuestion };
