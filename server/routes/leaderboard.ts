import { Router } from 'express';
import { ok, wrap } from '../utils/asyncHandler';
import { requireCohortMember } from '../middleware/auth';
import { getLeaderboard } from '../leaderboard/service';
import type { LeaderboardMetric } from '../../shared/leaderboard';

// Mounted at /api/cohorts/:id/leaderboard. `mergeParams` is required so
// `req.params.id` is visible inside this nested router.
const router = Router({ mergeParams: true });

/**
 * GET /api/cohorts/:id/leaderboard — member-only.
 *
 * Returns top-N students ranked by a real metric over a rolling window.
 * Query params: `days` (1..365, default 30), `top` (1..50, default 10),
 * `metric` ('weighted_score' | 'accuracy' | 'attempts' | 'streak_days').
 */
router.get(
  '/',
  wrap(async (req, res) => {
    const { cohort } = await requireCohortMember(req, req.params.id);
    const days = Number(req.query?.days);
    const top = Number(req.query?.top);
    const metricRaw = String(req.query?.metric ?? 'weighted_score');
    const validMetrics: LeaderboardMetric[] = [
      'weighted_score',
      'accuracy',
      'attempts',
      'streak_days',
    ];
    const metric = validMetrics.includes(metricRaw as LeaderboardMetric)
      ? (metricRaw as LeaderboardMetric)
      : 'weighted_score';
    const result = await getLeaderboard(cohort.id, {
      days: Number.isFinite(days) && days > 0 ? days : undefined,
      topN: Number.isFinite(top) && top > 0 ? top : undefined,
      metric,
    });
    return ok(res, result);
  })
);

export default router;