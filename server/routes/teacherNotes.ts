import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireUser } from '../middleware/currentUser';
import { requireTeacher, requireStudentsWithinCohorts } from '../middleware/auth';
import { requireUuidParam } from '../utils/uuid';
import {
  createForTeacher,
  updateForTeacher,
  deleteForTeacher,
  listForTeacher,
} from '../teacherNotes/service';

const router = asyncRouter();

/**
 * GET /api/teacher-notes — author's own notes. Optional ?student_id=
 * scopes to one student.
 */
router.get(
  '/',
  wrap(async (req, res) => {
    requireTeacher(req);
    const user = requireUser(req);
    const sid = typeof req.query?.student_id === 'string' ? req.query.student_id : undefined;
    const notes = await listForTeacher(user.id, sid);
    return ok(res, notes);
  })
);

/** POST /api/teacher-notes — create a note about a student. */
router.post(
  '/',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    const { student_id, body } = req.body ?? {};
    if (!student_id) return fail(res, 'student_id is required', 400);
    if (!body) return fail(res, 'body is required', 400);
    // A note reaches a student the caller cannot otherwise see. Check the
    // student is in one of the teacher's cohorts before the note is
    // written, so a note cannot be planted on a student in another cohort.
    await requireStudentsWithinCohorts(req, [String(student_id)]);
    const note = await createForTeacher({
      teacherId: teacher.id,
      studentId: student_id,
      body,
    });
    return ok(res, note);
  })
);

/** PATCH /api/teacher-notes/:id — author only. */
router.patch(
  '/:id',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    const body = req.body?.body;
    if (!body) return fail(res, 'body is required', 400);
    const updated = await updateForTeacher(teacher.id, requireUuidParam(req.params.id, 'note'), body);
    return ok(res, updated);
  })
);

/** DELETE /api/teacher-notes/:id — author only. */
router.delete(
  '/:id',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    await deleteForTeacher(teacher.id, requireUuidParam(req.params.id, 'note'));
    return ok(res, { deleted: true });
  })
);

export default router;
