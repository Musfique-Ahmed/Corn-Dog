import {
  createNote,
  updateNote,
  deleteNote,
  listNotes,
  getNote,
} from './repository';
import { HttpError } from '../utils/httpError';
import type { TeacherNote } from '../../shared/types';

/**
 * Phase 6 — teacher notes service.
 *
 * Cross-teacher isolation is enforced at the repository layer (the SQL
 * always filters by `teacher_id`); this service adds payload validation.
 */

export async function createForTeacher(input: {
  teacherId: string;
  studentId: string;
  body: string;
}): Promise<TeacherNote> {
  if (!input.body || typeof input.body !== 'string') {
    throw HttpError.badRequest('body is required');
  }
  if (input.teacherId === input.studentId) {
    // Mirror the DB CHECK constraint so we return a clean 400 instead of a 500.
    throw HttpError.badRequest('cannot leave a note on yourself');
  }
  return createNote(input);
}

export async function updateForTeacher(
  teacherId: string,
  noteId: string,
  body: string
): Promise<TeacherNote> {
  if (!body || typeof body !== 'string') {
    throw HttpError.badRequest('body is required');
  }
  const existing = await getNote(teacherId, noteId);
  if (!existing) throw HttpError.notFound('note not found');
  const updated = await updateNote(teacherId, noteId, body);
  if (!updated) throw HttpError.notFound('note not found');
  return updated;
}

export async function deleteForTeacher(
  teacherId: string,
  noteId: string
): Promise<void> {
  const existing = await getNote(teacherId, noteId);
  if (!existing) throw HttpError.notFound('note not found');
  await deleteNote(teacherId, noteId);
}

export async function listForTeacher(
  teacherId: string,
  studentId?: string
): Promise<TeacherNote[]> {
  return listNotes(teacherId, studentId);
}

export type { TeacherNote };
