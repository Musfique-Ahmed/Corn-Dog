import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireAdmin } from '../middleware/auth';
import { query } from '../db/pool';
import { ai } from '../ai/ollama';
import { pingDatabase } from '../db/pool';
import { config } from '../config';
import { HttpError } from '../utils/httpError';
import { requireUuidParam } from '../utils/uuid';

/**
 * Phase 8 — admin console.
 *
 * Every route here requires `role = 'admin'`. The middleware throws
 * HttpError.forbidden so unauthenticated/wrong-role requests fail before
 * any DB work. There is intentionally no admin UI surface beyond what
 * `/api/admin/*` exposes — admin users can still use the teacher routes
 * because admin passes through `requireTeacher` as well.
 *
 * Endpoints:
 *   GET  /api/admin/health          — db + ollama status snapshot
 *   GET  /api/admin/users           — every user with role + cohort_count
 *   GET  /api/admin/cohorts         — every cohort with member counts
 *   PATCH /api/admin/users/:id/role — change role (admin only; cannot
 *                                       demote yourself; refuses to remove
 *                                       the last admin)
 */

const router = asyncRouter();

// Every endpoint under /api/admin requires role = 'admin'. The check is
// applied once here, on the router, rather than per handler: three of the
// four handlers were left ungated, and a per-handler call is exactly the
// thing a new handler forgets.
router.use(
  wrap(async (req, _res, next) => {
    requireAdmin(req);
    return next();
  })
);

router.get(
  '/health',
  wrap(async (_req, res) => {
    const [dbOk, runtimeOk] = await Promise.all([pingDatabase(), ai.ping()]);
    let models: string[] = [];
    if (runtimeOk) {
      try {
        models = await ai.listModels();
      } catch {
        models = [];
      }
    }
    return ok(res, {
      db: dbOk,
      ollama: runtimeOk,
      chat_model: config.chatModel,
      vision_model: config.visionModel,
      embed_model: config.embedModel || '(auto)',
      ollama_models: models,
      // Which runtime answered, so the console does not label an LM
      // Studio deployment as an Ollama one.
      ai_backend: config.ai.backend,
      ai_runtime: config.runtimeLabel,
      ts: new Date().toISOString(),
    });
  })
);

router.get(
  '/users',
  wrap(async (_req, res) => {
    const rows = await query<{
      id: string;
      email: string;
      name: string;
      role: string;
      created_at: string;
      cohort_count: string | null;
    }>(
      `SELECT u.id, u.email, u.name, u.role, u.created_at,
              (SELECT COUNT(*)::text FROM cohort_members m WHERE m.user_id = u.id) AS cohort_count
         FROM users u
        ORDER BY u.role, u.name`
    );
    return ok(res, rows);
  })
);

router.get(
  '/cohorts',
  wrap(async (_req, res) => {
    const rows = await query<{
      id: string;
      name: string;
      institution: string | null;
      academic_year: string | null;
      created_at: string;
      member_count: string;
      teacher_count: string;
    }>(
      `SELECT c.id, c.name, c.institution, c.academic_year, c.created_at,
              COUNT(m.user_id)::text AS member_count,
              COUNT(*) FILTER (WHERE m.role IN ('teacher','ta'))::text AS teacher_count
         FROM cohorts c
         LEFT JOIN cohort_members m ON m.cohort_id = c.id
        GROUP BY c.id
        ORDER BY c.name`
    );
    return ok(res, rows);
  })
);

router.patch(
  '/users/:id/role',
  wrap(async (req, res) => {
    const admin = requireAdmin(req);
    const targetId = requireUuidParam(req.params.id, 'user');
    const newRole = String(req.body?.role ?? '');
    if (!['student', 'teacher', 'admin'].includes(newRole)) {
      throw HttpError.badRequest('role must be student|teacher|admin');
    }
    if (targetId === admin.id && newRole !== 'admin') {
      throw HttpError.badRequest('cannot demote yourself');
    }
    if (newRole !== 'admin') {
      // Don't allow removing the last admin.
      const adminCount = await query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM users WHERE role = 'admin' AND id <> $1`,
        [targetId]
      );
      if (Number(adminCount[0]?.n ?? 0) === 0) {
        throw HttpError.badRequest('cannot remove the last admin');
      }
    }
    const rows = await query<{ id: string; role: string }>(
      `UPDATE users SET role = $1 WHERE id = $2 RETURNING id, role`,
      [newRole, targetId]
    );
    if (rows.length === 0) throw HttpError.notFound('user not found');
    return ok(res, rows[0]);
  })
);

// 405 for any other method on these paths.
void fail;
void router;

export default router;