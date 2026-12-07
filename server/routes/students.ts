import { Router } from 'express';
import { asyncRouter, ok, wrap } from '../utils/asyncHandler';
import { requireUser } from '../middleware/currentUser';
import { requireStudentVisibleToTeacher, requireTeacher } from '../middleware/auth';
import {
  listStudentsForTeacher,
  listStudentCardsForTeacher,
  getStudentPerformance,
  getStudentLearningBalance,
  loadStudentOrThrow,
} from '../teacher/service';
import { listNotes } from '../teacherNotes/repository';
import { HttpError } from '../utils/httpError';
import { requireUuidParam } from '../utils/uuid';
import type { AnalyticsRange } from '../analytics/service';

const router = asyncRouter();

/**
 * GET /api/students — teacher/admin only. Returns the raw `StudentRow[]`
 * (cheap) or the heavy `StudentCard[]` (with snapshot + at-risk).
 * The teacher dashboard consumes cards; lightweight lists use the raw rows.
 */
router.get(
  '/',
  wrap(async (req, res) => {
    requireTeacher(req);
    const user = requireUser(req);
    const view = req.query?.view;
    if (view === 'cards') {
      const cards = await listStudentCardsForTeacher(user.id);
      return ok(res, cards);
    }
    const rows = await listStudentsForTeacher(user.id);
    return ok(res, rows);
  })
);

/** GET /api/students/:id — self OR teacher-of-shared-cohort OR admin. */
router.get(
  '/:id',
  wrap(async (req, res) => {
    const { student } = await requireStudentVisibleToTeacher(req, req.params.id);
    return ok(res, student);
  })
);

/** GET /api/students/:id/performance — wrapped PerformanceSnapshot. */
router.get(
  '/:id/performance',
  wrap(async (req, res) => {
    const { student } = await requireStudentVisibleToTeacher(req, req.params.id);
    const days = Number(req.query?.days);
    const range: AnalyticsRange =
      Number.isFinite(days) && days > 0 && days <= 365
        ? { kind: 'days', days: Math.floor(days) }
        : { kind: 'days', days: 30 };
    const snapshot = await getStudentPerformance(student.id, range);
    return ok(res, snapshot);
  })
);

/** GET /api/students/:id/learning-balance — wrapped LearningBalance. */
router.get(
  '/:id/learning-balance',
  wrap(async (req, res) => {
    const { student } = await requireStudentVisibleToTeacher(req, req.params.id);
    const days = Number(req.query?.days);
    const range: AnalyticsRange =
      Number.isFinite(days) && days > 0 && days <= 365
        ? { kind: 'days', days: Math.floor(days) }
        : { kind: 'days', days: 30 };
    const lb = await getStudentLearningBalance(student.id, range);
    return ok(res, lb);
  })
);

/** GET /api/students/:id/notes — author's own notes about this student. */
router.get(
  '/:id/notes',
  wrap(async (req, res) => {
    const { student } = await requireStudentVisibleToTeacher(req, req.params.id);
    const user = requireUser(req);
    // Even with cohort visibility, notes are private to their author. So we
    // hand-load the caller's notes only — admin override is the require path.
    if ((user.role ?? 'student') !== 'admin') {
      const notes = await listNotes(user.id, student.id);
      return ok(res, notes);
    }
    // Admins see their own notes only (per Phase 6 design).
    const notes = await listNotes(user.id, student.id);
    return ok(res, notes);
  })
);

// Re-export for tests.
export { loadStudentOrThrow };
void HttpError;

export default router;
