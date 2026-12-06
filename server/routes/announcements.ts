import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireUser } from '../middleware/currentUser';
import { requireTeacher, requireCohortMember } from '../middleware/auth';
import { requireUuidParam } from '../utils/uuid';
import {
  createForTeacher,
  listForUser,
  inboxForUser,
  unreadForUser,
  markAsRead,
} from '../announcements/service';

const router = asyncRouter();

/** GET /api/announcements — all announcements in cohorts the user belongs to. */
router.get(
  '/',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const list = await listForUser(user.id);
    return ok(res, list);
  })
);

/** POST /api/announcements — teacher/admin creates an announcement. */
router.post(
  '/',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    const { cohort_id, title, body } = req.body ?? {};
    if (!cohort_id) return fail(res, 'cohort_id is required', 400);
    if (!title) return fail(res, 'title is required', 400);
    if (!body) return fail(res, 'body is required', 400);
    await requireCohortMember(req, cohort_id);
    const created = await createForTeacher({
      cohortId: cohort_id,
      teacherId: teacher.id,
      title,
      body,
    });
    return ok(res, created);
  })
);

/** GET /api/announcements/inbox — joined shape with read state, unread first. */
router.get(
  '/inbox',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const limit = Number(req.query?.limit);
    const list = await inboxForUser(
      user.id,
      Number.isFinite(limit) && limit > 0 && limit <= 100 ? Math.floor(limit) : 20
    );
    return ok(res, list);
  })
);

/** GET /api/announcements/unread-count — cheap count for the bell badge. */
router.get(
  '/unread-count',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const n = await unreadForUser(user.id);
    return ok(res, { count: n });
  })
);

/** POST /api/announcements/:id/read — idempotent mark-read. */
router.post(
  '/:id/read',
  wrap(async (req, res) => {
    const user = requireUser(req);
    await markAsRead(user.id, requireUuidParam(req.params.id, 'announcement'));
    return ok(res, { read: true });
  })
);

export default router;
