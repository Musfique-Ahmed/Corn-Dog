import { query } from '../db/pool';
import type { AssignmentProgress } from '../../shared/types';

/**
 * Phase 7 — Per-student progress on assignments.
 *
 * Called by `server/practice/service.ts:submitAttempt` whenever the
 * `practice_questions` row belongs to an assignment (assignment_id IS NOT
 * NULL). The UPSERT:
 *
 *   - sets `started_at` on the first attempt (idempotent — never overwrites)
 *   - increments `attempt_count` on every call
 *   - writes `last_attempt_id`
 *   - writes `score` and updates `best_score = max(best_score, score)` when
 *     the attempt was graded (score !== null)
 *   - sets `completed_at` on the first GRADED attempt; later graded
 *     attempts do NOT overwrite it (idempotent completion)
 */

interface ProgressRow {
  id: string;
  assignment_id: string;
  student_id: string;
  started_at: string | null;
  completed_at: string | null;
  score: number | null;
  attempt_count: number;
  best_score: number | null;
  last_attempt_id: string | null;
  updated_at: string;
}

function rowToProgress(r: ProgressRow): AssignmentProgress {
  return {
    assignment_id: r.assignment_id,
    student_id: r.student_id,
    started_at: r.started_at,
    completed_at: r.completed_at,
    score: r.score,
    attempt_count: r.attempt_count,
    best_score: r.best_score,
    last_attempt_id: r.last_attempt_id,
    updated_at: r.updated_at,
  };
}

/**
 * Idempotent UPSERT. Caller passes a graded attempt (or a null score for
 * ungraded attempts like short_answer). Returns the resulting progress row.
 */
export async function recordAttemptForAssignment(input: {
  assignmentId: string;
  studentId: string;
  attemptId: string;
  score: number | null;
}): Promise<AssignmentProgress> {
  const graded = input.score !== null;

  const rows = await query<ProgressRow>(
    `INSERT INTO assignment_progress
       (assignment_id, student_id, started_at, completed_at, score,
        attempt_count, best_score, last_attempt_id)
     VALUES ($1, $2, now(), $3, $4, 1,
             CASE WHEN $4::real IS NULL THEN NULL ELSE $4::real END,
             $5)
     ON CONFLICT (assignment_id, student_id) DO UPDATE
       SET attempt_count = assignment_progress.attempt_count + 1,
           last_attempt_id = EXCLUDED.last_attempt_id,
           score = COALESCE(EXCLUDED.score, assignment_progress.score),
           best_score = CASE
             WHEN EXCLUDED.score IS NULL THEN assignment_progress.best_score
             WHEN assignment_progress.best_score IS NULL THEN EXCLUDED.score
             ELSE GREATEST(assignment_progress.best_score, EXCLUDED.score)
           END,
           completed_at = CASE
             WHEN assignment_progress.completed_at IS NOT NULL THEN assignment_progress.completed_at
             WHEN EXCLUDED.score IS NOT NULL THEN now()
             ELSE assignment_progress.completed_at
           END,
           updated_at = now()
     RETURNING id, assignment_id, student_id, started_at, completed_at,
               score, attempt_count, best_score, last_attempt_id, updated_at`,
    [
      input.assignmentId,
      input.studentId,
      graded ? new Date().toISOString() : null,
      input.score,
      input.attemptId,
    ]
  );
  if (rows.length === 0) {
    throw new Error('recordAttemptForAssignment: no row returned');
  }
  return rowToProgress(rows[0]);
}

/**
 * Bulk-load the student's progress for many assignments. Returns a Map
 * keyed by assignment_id; missing keys mean "no progress yet".
 */
export async function bulkProgress(
  studentId: string,
  assignmentIds: string[]
): Promise<Map<string, AssignmentProgress>> {
  const out = new Map<string, AssignmentProgress>();
  if (assignmentIds.length === 0) return out;
  const rows = await query<ProgressRow>(
    `SELECT id, assignment_id, student_id, started_at, completed_at, score,
            attempt_count, best_score, last_attempt_id, updated_at
       FROM assignment_progress
      WHERE student_id = $1 AND assignment_id = ANY($2::uuid[])`,
    [studentId, assignmentIds]
  );
  for (const r of rows) {
    out.set(r.assignment_id, rowToProgress(r));
  }
  return out;
}

/**
 * Single-row read for one (assignment, student) pair.
 */
export async function getProgress(
  assignmentId: string,
  studentId: string
): Promise<AssignmentProgress | null> {
  const rows = await query<ProgressRow>(
    `SELECT id, assignment_id, student_id, started_at, completed_at, score,
            attempt_count, best_score, last_attempt_id, updated_at
       FROM assignment_progress
      WHERE assignment_id = $1 AND student_id = $2`,
    [assignmentId, studentId]
  );
  return rows[0] ? rowToProgress(rows[0]) : null;
}