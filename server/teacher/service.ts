import { listStudentsForTeacher, type StudentRow } from './repository';
import { getCohort, listSharedStudentIds, listMembersForCohort } from '../cohorts/repository';
import { getPerformanceSnapshot, defaultPerfRange } from '../practice/service';
import { getLearningBalance } from '../analytics/service';
import { HttpError } from '../utils/httpError';
import type { AnalyticsRange } from '../analytics/service';
import type { User, Cohort } from '../../shared/types';

/**
 * Phase 6 — teacher dashboard / students service.
 *
 * Composes the per-student rows + the per-cohort class overview. The
 * dashboard cards render aggregate stats; the Student Detail page
 * fetches its own Performance Snapshot via /api/practice/performance.
 */

export { listStudentsForTeacher, type StudentRow };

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

export async function listStudentCardsForTeacher(
  teacherId: string
): Promise<StudentCard[]> {
  const rows = await listStudentsForTeacher(teacherId);
  if (rows.length === 0) return [];

  // Per-student snapshot via Promise.all. Cohort sizes are bounded
  // (≤ 30 in the plan) so N+1 is acceptable here.
  const cards: StudentCard[] = await Promise.all(
    rows.map(async (row): Promise<StudentCard> => {
      const snap = await getPerformanceSnapshot(row.id, defaultPerfRange());
      const lb = await getLearningBalance(row.id, { kind: 'days', days: 30 });
      // Naive at-risk heuristic at the card level: accuracy < 0.5 with
      // ≥ 10 graded attempts, OR ai_share ≥ 0.75 with attempts ≥ 5.
      const at_risk =
        (snap.accuracy_by_type.some((t) => t.attempts > 0 && (t.accuracy ?? 1) < 0.5) &&
          snap.total_graded_attempts >= 10) ||
        (lb.ai_share >= 0.75 && snap.total_attempts >= 5);
      return {
        id: row.id,
        email: row.email,
        name: row.name,
        cohort_id: row.cohort_id,
        cohort_name: row.cohort_name,
        joined_at: row.joined_at,
        total_attempts: snap.total_attempts,
        accuracy: computeOverallAccuracy(snap.accuracy_by_type),
        ai_share: lb.ai_share,
        streak_days: snap.streak_days,
        at_risk,
      };
    })
  );
  return cards;
}

function computeOverallAccuracy(
  byType: Array<{ attempts: number; accuracy: number | null }>
): number | null {
  let a = 0;
  let c = 0;
  for (const t of byType) {
    if (t.attempts > 0 && t.accuracy != null) {
      a += t.attempts;
      c += Math.round(t.attempts * t.accuracy);
    }
  }
  return a > 0 ? c / a : null;
}

export async function getCohortsForTeacher(teacherId: string): Promise<Cohort[]> {
  const ids = await listSharedStudentIds(teacherId);
  if (ids.length === 0) {
    // Still include cohorts the teacher directly belongs to (so an empty
    // class is visible). Walk cohort_members.
    const rows = await listMembersForCohort('');
    void rows;
  }
  const sharedIds = new Set(ids);
  // We want every cohort the teacher is in, regardless of student count.
  // Reuse listMembersForCohort per cohort membership.
  const { query } = await import('../db/pool');
  const teacherCohortRows = await query<Cohort>(
    `SELECT c.id, c.name, c.institution, c.academic_year, c.description,
            c.settings, c.created_at, c.updated_at
       FROM cohorts c
       JOIN cohort_members m ON m.cohort_id = c.id
      WHERE m.user_id = $1 AND m.role IN ('teacher','ta')
      ORDER BY c.name ASC`,
    [teacherId]
  );
  void sharedIds;
  return teacherCohortRows;
}

/**
 * Single-student performance wrapper used by /api/students/:id/performance.
 * Authorization happens in middleware/auth.ts (requireStudentVisibleToTeacher).
 */
export async function getStudentPerformance(
  studentId: string,
  range: AnalyticsRange
) {
  return getPerformanceSnapshot(studentId, toPerfRange(range));
}

export async function getStudentLearningBalance(
  studentId: string,
  range: AnalyticsRange
) {
  return getLearningBalance(studentId, range);
}

function toPerfRange(range: AnalyticsRange): { from: string; to: string } {
  if (range.kind === 'range') return { from: range.from, to: range.to };
  const days = range.days;
  const to = new Date();
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - (days - 1));
  return {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
  };
}

export async function loadStudentOrThrow(studentId: string): Promise<User> {
  const { getUserById } = await import('../users/repository');
  const u = await getUserById(studentId);
  if (!u) throw HttpError.notFound('student not found');
  return u;
}

export { getCohort };
