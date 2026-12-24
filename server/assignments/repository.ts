import { query } from '../db/pool';
import type {
  Assignment,
  AssignmentTarget,
  AssignmentTargetKind,
  AssignmentStatus,
  Difficulty,
} from '../../shared/types';

/**
 * Phase 6 — assignments repository.
 *
 * One shared `practice_questions` row per cohort-targeted assignment;
 * individual-targeted assignments use the same row + `assignment_targets`
 * rows. The orchestrating service generates the practice_questions row
 * and stores its id back on the assignment.
 */

export async function createAssignment(input: {
  cohortId: string;
  teacherId: string;
  title: string;
  description: string | null;
  topic: string;
  difficulty: Difficulty;
  questionType: 'sba' | 'true_false' | 'case_based' | 'short_answer';
  dueAt: string | null;
  targetKind: AssignmentTargetKind;
  practiceQuestionId: string | null;
  status: AssignmentStatus;
  /** Phase 7 — which resources ground AI generation. Empty for mapped_exam. */
  resourceIds: string[];
  /** Phase 7 — 'ai_generated' | 'mapped_exam'. */
  generatorMode: 'ai_generated' | 'mapped_exam';
  /** Phase 7 — source exam question for mapped_exam assignments. */
  examQuestionId: string | null;
}): Promise<Assignment> {
  const rows = await query<Assignment>(
    `INSERT INTO assignments
       (cohort_id, teacher_id, title, description, topic, difficulty,
        question_type, due_at, target_kind, practice_question_id, status,
        resource_ids, generator_mode, exam_question_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     RETURNING *`,
    [
      input.cohortId,
      input.teacherId,
      input.title,
      input.description,
      input.topic,
      input.difficulty,
      input.questionType,
      input.dueAt,
      input.targetKind,
      input.practiceQuestionId,
      input.status,
      input.resourceIds,
      input.generatorMode,
      input.examQuestionId,
    ]
  );
  return rows[0];
}

export async function getAssignment(id: string): Promise<Assignment | null> {
  const rows = await query<Assignment>(`SELECT * FROM assignments WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function updateAssignment(
  id: string,
  patch: Partial<{
    title: string;
    description: string | null;
    topic: string;
    difficulty: Difficulty;
    question_type: Assignment['question_type'];
    due_at: string | null;
    status: AssignmentStatus;
  }>
): Promise<Assignment | null> {
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    fields.push(`${k} = $${fields.length + 1}`);
    values.push(v);
  }
  if (fields.length === 0) return getAssignment(id);
  values.push(id);
  const rows = await query<Assignment>(
    `UPDATE assignments SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
    values
  );
  return rows[0] ?? null;
}

export async function deleteAssignment(id: string): Promise<void> {
  await query(`DELETE FROM assignments WHERE id = $1`, [id]);
}

/**
 * Returns the assignments visible to a student:
 *  - cohort-targeted: rows in any cohort the student belongs to
 *  - individual-targeted: rows in `assignment_targets` for that student
 * Status is set client-side to active by default; closed assignments
 * still appear in the list so the student sees the badge.
 */
export async function listAssignmentsForStudent(studentId: string): Promise<Assignment[]> {
  return query<Assignment>(
    `SELECT a.*
       FROM assignments a
       JOIN cohort_members m ON m.cohort_id = a.cohort_id AND m.user_id = $1
      WHERE a.target_kind = 'cohort' AND a.status IN ('active','closed')
      UNION
     SELECT a.*
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id AND t.student_id = $1
      WHERE a.target_kind = 'individual' AND a.status IN ('active','closed')
      ORDER BY created_at DESC`,
    [studentId]
  );
}

export async function listAssignmentsForTeacher(teacherId: string): Promise<Assignment[]> {
  return query<Assignment>(
    `SELECT * FROM assignments WHERE teacher_id = $1 ORDER BY created_at DESC`,
    [teacherId]
  );
}

export async function listAssignmentsForCohort(cohortId: string): Promise<Assignment[]> {
  return query<Assignment>(
    `SELECT * FROM assignments WHERE cohort_id = $1 ORDER BY created_at DESC`,
    [cohortId]
  );
}

export async function setAssignmentTargets(
  assignmentId: string,
  studentIds: string[]
): Promise<void> {
  if (studentIds.length === 0) return;
  // Idempotent batch insert.
  for (const sid of studentIds) {
    await query(
      `INSERT INTO assignment_targets (assignment_id, student_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [assignmentId, sid]
    );
  }
}

export async function listAssignmentTargets(assignmentId: string): Promise<AssignmentTarget[]> {
  return query<AssignmentTarget>(
    `SELECT assignment_id, student_id FROM assignment_targets WHERE assignment_id = $1`,
    [assignmentId]
  );
}

/**
 * True if `studentId` is in assignment_targets for `assignmentId`. Used
 * by requireAssignmentAccess for the individual-targeted branch.
 */
export async function studentIsTargeted(
  assignmentId: string,
  studentId: string
): Promise<boolean> {
  const rows = await query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM assignment_targets
        WHERE assignment_id = $1 AND student_id = $2
     ) AS exists`,
    [assignmentId, studentId]
  );
  return Boolean(rows[0]?.exists);
}

/**
 * Phase 7 — Returns the assignments visible to a student with the
 * student's own progress joined onto each row. Used by
 * `GET /api/assignments/feed`. Includes both cohort-targeted and
 * individually-targeted rows. Closed assignments are excluded unless
 * `includeCompleted=true`.
 */
export async function listForStudentWithProgress(
  studentId: string,
  opts: { includeCompleted?: boolean } = {}
): Promise<
  Array<{
    assignment: Assignment;
    teacher_name: string;
    cohort_name: string;
    progress: {
      assignment_id: string;
      student_id: string;
      started_at: string | null;
      completed_at: string | null;
      score: number | null;
      attempt_count: number;
      best_score: number | null;
      last_attempt_id: string | null;
      updated_at: string;
    } | null;
  }>
> {
  const includeClosed = Boolean(opts.includeCompleted);
  const statusClause = includeClosed
    ? `a.status IN ('active','closed')`
    : `a.status = 'active'`;
  return query(
    `SELECT a.*,
            u.name  AS teacher_name,
            c.name  AS cohort_name,
            ap.assignment_id   AS ap_assignment_id,
            ap.student_id      AS ap_student_id,
            ap.started_at      AS ap_started_at,
            ap.completed_at    AS ap_completed_at,
            ap.score           AS ap_score,
            ap.attempt_count   AS ap_attempt_count,
            ap.best_score      AS ap_best_score,
            ap.last_attempt_id AS ap_last_attempt_id,
            ap.updated_at      AS ap_updated_at
       FROM assignments a
       JOIN cohort_members m  ON m.cohort_id = a.cohort_id AND m.user_id = $1
       JOIN users u           ON u.id = a.teacher_id
       JOIN cohorts c         ON c.id = a.cohort_id
       LEFT JOIN assignment_progress ap ON ap.assignment_id = a.id AND ap.student_id = $1
      WHERE a.target_kind = 'cohort' AND ${statusClause}
      UNION ALL
     SELECT a.*,
            u.name  AS teacher_name,
            c.name  AS cohort_name,
            ap.assignment_id   AS ap_assignment_id,
            ap.student_id      AS ap_student_id,
            ap.started_at      AS ap_started_at,
            ap.completed_at    AS ap_completed_at,
            ap.score           AS ap_score,
            ap.attempt_count   AS ap_attempt_count,
            ap.best_score      AS ap_best_score,
            ap.last_attempt_id AS ap_last_attempt_id,
            ap.updated_at      AS ap_updated_at
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id AND t.student_id = $1
       JOIN users u             ON u.id = a.teacher_id
       JOIN cohorts c           ON c.id = a.cohort_id
       LEFT JOIN assignment_progress ap ON ap.assignment_id = a.id AND ap.student_id = $1
      WHERE a.target_kind = 'individual' AND ${statusClause}
      ORDER BY created_at DESC`,
    [studentId]
  ).then((rows) =>
    rows.map((r: Record<string, unknown>) => {
      const assignment: Assignment = {
        id: r.id as string,
        cohort_id: r.cohort_id as string,
        teacher_id: r.teacher_id as string,
        title: r.title as string,
        description: r.description as string | null,
        topic: r.topic as string,
        difficulty: r.difficulty as Assignment['difficulty'],
        question_type: r.question_type as Assignment['question_type'],
        due_at: r.due_at as string | null,
        target_kind: r.target_kind as Assignment['target_kind'],
        practice_question_id: r.practice_question_id as string | null,
        exam_question_id: r.exam_question_id as string | null,
        resource_ids: (r.resource_ids as string[]) ?? [],
        generator_mode: r.generator_mode as Assignment['generator_mode'],
        status: r.status as Assignment['status'],
        created_at: r.created_at as string,
        updated_at: r.updated_at as string,
      };
      const progress =
        r.ap_assignment_id === null
          ? null
          : {
              assignment_id: r.ap_assignment_id as string,
              student_id: r.ap_student_id as string,
              started_at: r.ap_started_at as string | null,
              completed_at: r.ap_completed_at as string | null,
              score: r.ap_score as number | null,
              attempt_count: Number(r.ap_attempt_count ?? 0),
              best_score: r.ap_best_score as number | null,
              last_attempt_id: r.ap_last_attempt_id as string | null,
              updated_at: r.ap_updated_at as string,
            };
      return {
        assignment,
        teacher_name: r.teacher_name as string,
        cohort_name: r.cohort_name as string,
        progress,
      };
    })
  );
}

/**
 * Phase 7 — Teacher aggregate view of one assignment: counts of
 * assigned / started / completed / overdue + average best_score across
 * completed progress rows.
 */
export async function classStats(
  teacherId: string,
  assignmentId: string
): Promise<{
  assignment: Assignment;
  assigned_count: number;
  started_count: number;
  completed_count: number;
  overdue_count: number;
  average_score: number | null;
} | null> {
  const assignment = await getAssignment(assignmentId);
  if (!assignment) return null;
  if (assignment.teacher_id !== teacherId) {
    // Defensive: callers already route-gate this, but the repo enforces
    // the same rule so unit tests can call it directly.
    return null;
  }

  // assigned_count = cohort members for cohort-targeted, or targets for individual.
  let assignedCount = 0;
  if (assignment.target_kind === 'cohort') {
    const rows = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM cohort_members WHERE cohort_id = $1 AND role = 'student'`,
      [assignment.cohort_id]
    );
    assignedCount = Number(rows[0]?.n ?? 0);
  } else {
    const rows = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM assignment_targets WHERE assignment_id = $1`,
      [assignmentId]
    );
    assignedCount = Number(rows[0]?.n ?? 0);
  }

  const counts = await query<{
    started: string;
    completed: string;
    avg: string | null;
  }>(
    `SELECT COUNT(*) FILTER (WHERE started_at IS NOT NULL)::text AS started,
            COUNT(*) FILTER (WHERE completed_at IS NOT NULL)::text AS completed,
            AVG(best_score) FILTER (WHERE completed_at IS NOT NULL)::text AS avg
       FROM assignment_progress
      WHERE assignment_id = $1`,
    [assignmentId]
  );
  const row = counts[0];
  const avgRaw = row?.avg;
  return {
    assignment,
    assigned_count: assignedCount,
    started_count: Number(row?.started ?? 0),
    completed_count: Number(row?.completed ?? 0),
    // Whoever has not started has no progress row, and is overdue all the same.
    overdue_count:
      assignment.due_at && new Date(assignment.due_at) < new Date()
        ? Math.max(0, assignedCount - Number(row?.completed ?? 0))
        : 0,
    average_score: avgRaw === null || avgRaw === undefined ? null : Number(avgRaw),
  };
}
