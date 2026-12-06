import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireUser } from '../middleware/currentUser';
import { requireUuidParam } from '../utils/uuid';
import {
  requireTeacher,
  requireAssignmentAccess,
  requireCohortMember,
  requireStudentsWithinCohorts,
} from '../middleware/auth';
import {
  createAssignmentForTeacher,
  updateAssignmentForTeacher,
  deleteAssignmentForTeacher,
  listForTeacher,
  listForStudent,
  listForCohort,
  setTargets,
  listFeedForStudent,
  classStatsForTeacher,
  classStatsForCohort,
} from '../assignments/service';
import { recommendForStudent } from '../recommendations/service';
import type {
  AssignmentStatus,
  AssignmentTargetKind,
  Difficulty,
} from '../../shared/types';
import type { AssignmentQuestionType } from '../assignments/service';

const router = asyncRouter();

/**
 * GET /api/assignments/feed — Phase 7. Student-facing assigned list with
 * per-student progress and badge. Role-filtered: students get their feed;
 * teachers get an empty array (teachers don't have an assigned feed).
 *
 * Query: ?include_completed=true to also surface already-completed rows.
 *
 * Mounted BEFORE the /:id routes so Express matches the literal segment
 * first instead of parsing `feed` as an assignment id.
 */
router.get(
  '/feed',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const role = user.role ?? 'student';
    if (role === 'teacher' || role === 'admin') {
      return ok(res, []);
    }
    const includeCompleted = String(req.query.include_completed ?? '') === 'true';
    const feed = await listFeedForStudent(user.id, { includeCompleted });
    return ok(res, feed);
  })
);

/**
 * GET /api/assignments/recommended/practice — Phase 7. Student-only
 * recommended feed. Query: ?limit=N (default 10, max 50).
 */
router.get(
  '/recommended/practice',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 10)));
    const list = await recommendForStudent(user.id, limit);
    return ok(res, list);
  })
);

/**
 * GET /api/assignments — role-filtered list. Teachers see their own;
 * students see the union of cohort + individually-targeted assignments.
 */
router.get(
  '/',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const role = user.role ?? 'student';
    if (role === 'teacher' || role === 'admin') {
      const list = await listForTeacher(user.id);
      return ok(res, list);
    }
    const list = await listForStudent(user.id);
    return ok(res, list);
  })
);

/**
 * POST /api/assignments — teacher/admin creates an assignment.
 * Auto-generates a stub practice_questions row when one isn't supplied.
 */
router.post(
  '/',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    const body = req.body ?? {};
    if (!body.cohort_id) return fail(res, 'cohort_id is required', 400);
    // Confirm the teacher is a member of this cohort.
    await requireCohortMember(req, body.cohort_id);
    // An individually-targeted assignment names its students outright. Each
    // of them has to be in a cohort the teacher belongs to, so the
    // assignment cannot be aimed at a student in another cohort.
    if (Array.isArray(body.student_ids) && body.student_ids.length > 0) {
      await requireStudentsWithinCohorts(
        req,
        body.student_ids.map((s: unknown) => String(s))
      );
    }

    const created = await createAssignmentForTeacher({
      cohortId: body.cohort_id,
      teacherId: teacher.id,
      title: body.title,
      description: body.description ?? null,
      topic: body.topic,
      difficulty: body.difficulty as Difficulty,
      questionType: body.question_type as AssignmentQuestionType,
      dueAt: body.due_at ?? null,
      targetKind: (body.target_kind ?? 'cohort') as AssignmentTargetKind,
      practiceQuestionId: body.practice_question_id ?? null,
      status: (body.status ?? 'active') as AssignmentStatus,
      studentIds: Array.isArray(body.student_ids) ? body.student_ids : undefined,
      resourceIds: Array.isArray(body.resource_ids) ? body.resource_ids : [],
      generatorMode: (body.generator_mode ?? 'ai_generated') as 'ai_generated' | 'mapped_exam',
      examQuestionId: body.exam_question_id ?? null,
    });
    return ok(res, created);
  })
);

/** GET /api/assignments/:id — gated by requireAssignmentAccess. */
router.get(
  '/:id',
  wrap(async (req, res) => {
    const { assignment } = await requireAssignmentAccess(req, requireUuidParam(req.params.id, 'assignment'));
    return ok(res, assignment);
  })
);

/** PATCH /api/assignments/:id — issuing teacher or admin. */
router.patch(
  '/:id',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    const body = req.body ?? {};
    const updated = await updateAssignmentForTeacher(teacher.id, requireUuidParam(req.params.id, 'assignment'), {
      title: body.title,
      description: body.description,
      topic: body.topic,
      difficulty: body.difficulty as Difficulty | undefined,
      questionType: body.question_type as AssignmentQuestionType | undefined,
      dueAt: body.due_at,
      status: body.status as AssignmentStatus | undefined,
    });
    return ok(res, updated);
  })
);

/** DELETE /api/assignments/:id — issuing teacher or admin. */
router.delete(
  '/:id',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    await deleteAssignmentForTeacher(teacher.id, requireUuidParam(req.params.id, 'assignment'));
    return ok(res, { deleted: true });
  })
);

/** POST /api/assignments/:id/targets — replace individual-target list. */
router.post(
  '/:id/targets',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    const ids = Array.isArray(req.body?.student_ids) ? req.body.student_ids : [];
    if (!ids.every((s: unknown) => typeof s === 'string')) {
      return fail(res, 'student_ids must be string[]', 400);
    }
    // Adding a target reaches a student by name. Each named student must
    // be in a cohort the teacher belongs to.
    await requireStudentsWithinCohorts(req, ids as string[]);
    await setTargets(teacher.id, requireUuidParam(req.params.id, 'assignment'), ids as string[]);
    return ok(res, { updated: ids.length });
  })
);

/** GET /api/assignments/cohort/:cohortId — cohort's assignments (member-only). */
router.get(
  '/cohort/:cohortId',
  wrap(async (req, res) => {
    await requireCohortMember(req, requireUuidParam(req.params.cohortId, 'cohort'));
    const list = await listForCohort(req.params.cohortId);
    return ok(res, list);
  })
);

/**
 * GET /api/assignments/cohort/:cohortId/stats — Phase 7. Bulk stats for
 * every assignment in a cohort. Used by the teacher dashboard's stats card.
 */
router.get(
  '/cohort/:cohortId/stats',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    await requireCohortMember(req, requireUuidParam(req.params.cohortId, 'cohort'));
    const rows = await classStatsForCohort(teacher.id, req.params.cohortId);
    return ok(res, rows);
  })
);

/**
 * GET /api/assignments/feed — Phase 7. Student-facing assigned list with
 * per-student progress and badge. Role-filtered: students get their feed;
 * teachers get an empty array (teachers don't have an assigned feed).
 *
 * Query: ?include_completed=true to also surface already-completed rows.
 */
router.get(
  '/feed',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const role = user.role ?? 'student';
    if (role === 'teacher' || role === 'admin') {
      return ok(res, []);
    }
    const includeCompleted = String(req.query.include_completed ?? '') === 'true';
    const feed = await listFeedForStudent(user.id, { includeCompleted });
    return ok(res, feed);
  })
);

/**
 * GET /api/assignments/:id/stats — Phase 7. Teacher aggregate view.
 * Returns {assignment, assigned_count, started_count, completed_count,
 * overdue_count, average_score} for the teacher.
 */
router.get(
  '/:id/stats',
  wrap(async (req, res) => {
    const assignmentId = requireUuidParam(req.params.id, 'assignment');
    await requireAssignmentAccess(req, assignmentId);
    const teacher = requireTeacher(req);
    const stats = await classStatsForTeacher(assignmentId, teacher.id);
    return ok(res, stats);
  })
);

export default router;
