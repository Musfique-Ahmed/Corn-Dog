import { query } from '../db/pool';
import type { User } from '../../shared/types';

/**
 * Phase 6 — teacher: students-in-my-cohorts lookup.
 *
 * Returns the rows for the card grid on /teacher/students. The shape is
 * intentionally minimal — the per-student Performance Snapshot is fetched
 * lazily on the Student Detail page.
 */

export interface StudentRow {
  id: string;
  email: string;
  name: string;
  role: string | null;
  cohort_id: string;
  cohort_name: string;
  joined_at: string;
}

/**
 * Lists the students in cohorts where `teacherId` is a teacher/TA. Each
 * row includes the cohort name so the card can render a "Cohort: X" line
 * without a second query.
 */
export async function listStudentsForTeacher(teacherId: string): Promise<StudentRow[]> {
  return query<StudentRow>(
    `SELECT u.id, u.email, u.name, u.role,
            c.id AS cohort_id, c.name AS cohort_name, m.joined_at
       FROM cohort_members m
       JOIN users u ON u.id = m.user_id
       JOIN cohorts c ON c.id = m.cohort_id
      WHERE m.role = 'student'
        AND c.id IN (
          SELECT cohort_id FROM cohort_members
           WHERE user_id = $1 AND role IN ('teacher','ta')
        )
      ORDER BY c.name ASC, u.name ASC`,
    [teacherId]
  );
}
