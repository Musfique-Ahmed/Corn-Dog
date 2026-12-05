import { query } from '../db/pool';
import type { TeacherNote } from '../../shared/types';

/**
 * Phase 6 — teacher's private notes about students.
 *
 * Notes are physically separate from any other cohort data so that
 * students (and other teachers) can never see them via an accident of
 * authorization logic. The only access path is this repository, and it
 * always filters by `teacher_id`.
 */

export async function createNote(input: {
  teacherId: string;
  studentId: string;
  body: string;
}): Promise<TeacherNote> {
  const rows = await query<TeacherNote>(
    `INSERT INTO teacher_notes (teacher_id, student_id, body)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [input.teacherId, input.studentId, input.body]
  );
  return rows[0];
}

export async function updateNote(
  teacherId: string,
  noteId: string,
  body: string
): Promise<TeacherNote | null> {
  const rows = await query<TeacherNote>(
    `UPDATE teacher_notes SET body = $1
      WHERE id = $2 AND teacher_id = $3
      RETURNING *`,
    [body, noteId, teacherId]
  );
  return rows[0] ?? null;
}

export async function deleteNote(teacherId: string, noteId: string): Promise<void> {
  await query(`DELETE FROM teacher_notes WHERE id = $1 AND teacher_id = $2`, [
    noteId,
    teacherId,
  ]);
}

export async function getNote(teacherId: string, noteId: string): Promise<TeacherNote | null> {
  const rows = await query<TeacherNote>(
    `SELECT * FROM teacher_notes WHERE id = $1 AND teacher_id = $2`,
    [noteId, teacherId]
  );
  return rows[0] ?? null;
}

/**
 * Returns the teacher's own notes. When `studentId` is supplied, scoped
 * to that student. The `teacher_id` filter is the source of truth for
 * cross-teacher isolation — never remove it.
 */
export async function listNotes(
  teacherId: string,
  studentId?: string
): Promise<TeacherNote[]> {
  if (studentId) {
    return query<TeacherNote>(
      `SELECT * FROM teacher_notes
        WHERE teacher_id = $1 AND student_id = $2
        ORDER BY created_at DESC`,
      [teacherId, studentId]
    );
  }
  return query<TeacherNote>(
    `SELECT * FROM teacher_notes WHERE teacher_id = $1 ORDER BY created_at DESC`,
    [teacherId]
  );
}
