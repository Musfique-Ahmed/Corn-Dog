import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import {
  listUserCohorts,
  getCohortOrThrow,
  createCohortForTeacher,
  joinByCode,
  listMembers,
  addMemberByEmail,
  removeCohortMember,
  patchSettings,
  getClassOverview,
} from '../cohorts/service';
import { getJoinCode, resetJoinCode } from '../cohorts/repository';
import { requireUser } from '../middleware/currentUser';
import {
  requireTeacher,
  requireCohortMember,
  requireRole,
} from '../middleware/auth';
import { HttpError } from '../utils/httpError';
import { requireUuidParam } from '../utils/uuid';
import type { AnalyticsRange } from '../analytics/service';
import {
  loadThresholdConfig,
  recomputeForCohort,
  updateCohortThresholds,
} from '../atRisk/service';
import { listActiveAlerts } from '../atRisk/repository';

const router = asyncRouter();

/** GET /api/cohorts — list cohorts the current user belongs to. */
router.get(
  '/',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const cohorts = await listUserCohorts(user.id);
    return ok(res, cohorts);
  })
);

/** POST /api/cohorts — create a cohort. Teacher/admin only. */
router.post(
  '/',
  wrap(async (req, res) => {
    const teacher = requireTeacher(req);
    const { name, institution, academic_year, description } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) return fail(res, 'name is required', 400);
    const c = await createCohortForTeacher(teacher.id, {
      name: name.trim().slice(0, 120),
      institution: institution ?? null,
      academic_year: academic_year ?? null,
      description: description ?? null,
    });
    return ok(res, c);
  })
);

/** POST /api/cohorts/join { code } — a student joins a class. */
router.post(
  '/join',
  wrap(async (req, res) => {
    const user = requireUser(req);
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    return ok(res, await joinByCode(user.id, code));
  })
);

/** GET /api/cohorts/:id/join-code — the class's teachers only. */
router.get(
  '/:id/join-code',
  wrap(async (req, res) => {
    requireTeacher(req);
    const { cohort } = await requireCohortMember(req, req.params.id);
    return ok(res, { code: await getJoinCode(cohort.id) });
  })
);

/** POST /api/cohorts/:id/join-code — a new code; the old one stops working. */
router.post(
  '/:id/join-code',
  wrap(async (req, res) => {
    requireTeacher(req);
    const { cohort } = await requireCohortMember(req, req.params.id);
    return ok(res, { code: await resetJoinCode(cohort.id) });
  })
);

/** GET /api/cohorts/:id — member-only. */
router.get(
  '/:id',
  wrap(async (req, res) => {
    const { cohort } = await requireCohortMember(req, req.params.id);
    return ok(res, cohort);
  })
);

/** PATCH /api/cohorts/:id/settings — teacher-of or admin. */
router.patch(
  '/:id/settings',
  wrap(async (req, res) => {
    requireTeacher(req);
    const { cohort } = await requireCohortMember(req, req.params.id);
    const user = requireUser(req);
    const role = user.role ?? 'student';
    if (role !== 'admin' && role !== 'teacher') {
      throw HttpError.forbidden('only teacher or admin can update settings');
    }
    const updated = await patchSettings(cohort.id, req.body ?? {});
    return ok(res, updated);
  })
);

/** GET /api/cohorts/:id/members — member-only. */
router.get(
  '/:id/members',
  wrap(async (req, res) => {
    const { cohort } = await requireCohortMember(req, req.params.id);
    const members = await listMembers(cohort.id);
    return ok(res, members);
  })
);

/** POST /api/cohorts/:id/members — teacher-of or admin. */
router.post(
  '/:id/members',
  wrap(async (req, res) => {
    requireTeacher(req);
    await requireCohortMember(req, req.params.id);
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    if (!email) return fail(res, 'email is required', 400);
    await addMemberByEmail(req.params.id, email);
    return ok(res, { added: true });
  })
);

/** DELETE /api/cohorts/:id/members/:userId — teacher-of or admin. */
router.delete(
  '/:id/members/:userId',
  wrap(async (req, res) => {
    requireTeacher(req);
    await requireCohortMember(req, req.params.id);
    await removeCohortMember(req.params.id, requireUuidParam(req.params.userId, 'user'));
    return ok(res, { removed: true });
  })
);

/** GET /api/cohorts/:id/overview — class overview. Member-only. */
router.get(
  '/:id/overview',
  wrap(async (req, res) => {
    const { cohort } = await requireCohortMember(req, req.params.id);
    const days = Number(req.query?.days);
    const range: AnalyticsRange =
      Number.isFinite(days) && days > 0 && days <= 365
        ? { kind: 'days', days: Math.floor(days) }
        : { kind: 'days', days: 30 };
    const overview = await getClassOverview(cohort.id, await listMembers(cohort.id), [], range);
    return ok(res, overview);
  })
);

/**
 * Phase 7 — GET /api/cohorts/:id/alerts. Returns active (unresolved)
 * at-risk alerts for the cohort.
 *
 * Teachers and administrators only. An at-risk alert names a student who
 * is struggling — a student in the cohort who is not doing well should not
 * have that status readable by their peers. The threshold configuration
 * below stays readable by any member: knowing the rules is not the same
 * as knowing who tripped them.
 */
router.get(
  '/:id/alerts',
  wrap(async (req, res) => {
    const { user, cohort } = await requireCohortMember(req, req.params.id);
    requireRole(req, 'teacher', 'admin');
    const alerts = await listActiveAlerts(cohort.id);
    return ok(res, alerts);
  })
);

/**
 * Phase 7 — GET /api/cohorts/:id/alerts/config. Returns the effective
 * at-risk thresholds for the cohort. Member-only (a student may also
 * want to know the rules).
 */
router.get(
  '/:id/alerts/config',
  wrap(async (req, res) => {
    const { cohort } = await requireCohortMember(req, req.params.id);
    return ok(res, loadThresholdConfig(cohort.settings));
  })
);

/**
 * Phase 7 — PATCH /api/cohorts/:id/alerts/config. Updates the JSONB and
 * returns the merged threshold config. Teacher-of or admin only.
 */
router.patch(
  '/:id/alerts/config',
  wrap(async (req, res) => {
    requireTeacher(req);
    const { cohort } = await requireCohortMember(req, req.params.id);
    const user = requireUser(req);
    const role = user.role ?? 'student';
    if (role !== 'admin' && role !== 'teacher') {
      throw HttpError.forbidden('only teacher or admin can update thresholds');
    }
    const merged = await updateCohortThresholds(cohort.id, req.body ?? {});
    return ok(res, merged);
  })
);

/**
 * Phase 7 — POST /api/cohorts/:id/alerts/recompute. Runs the engine and
 * returns counts. Teacher-of or admin only.
 */
router.post(
  '/:id/alerts/recompute',
  wrap(async (req, res) => {
    requireTeacher(req);
    const { cohort } = await requireCohortMember(req, req.params.id);
    const counts = await recomputeForCohort(cohort.id, cohort.settings);
    return ok(res, counts);
  })
);

export default router;
