import { query } from '../db/pool';
import { getStats, getAccuracyByType } from '../practice/service';
import { getLearningBalance, type AnalyticsRange } from '../analytics/service';
import { listMembersForCohort } from '../cohorts/repository';
import {
  upsertAlert,
  resolveAlert,
  listActiveAlerts,
} from './repository';
import { updateAtRiskSettings } from '../cohorts/repository';
import type {
  AlertThresholdConfig,
  AtRiskAlert,
  AtRiskReason,
  CohortSettings,
} from '../../shared/types';

/**
 * Phase 7 — At-risk engine.
 *
 * Reads `cohorts.settings.at_risk` (JSONB), merges defaults, and runs
 * four predicates per student:
 *   1. low_accuracy           — accuracy < cfg.min_accuracy && attempts >= cfg.min_attempts
 *   2. high_ai_dependency     — learning_balance.ai_share > cfg.max_ai_dependency
 *   3. inactive               — no analytics_events in cfg.inactivity_days
 *   4. declining_performance  — recent accuracy < prior accuracy by cfg.declining_drop_pct
 *
 * UPSERTs alerts keyed on (cohort_id, student_id, reason). Resolves
 * alerts whose predicate no longer holds.
 */

export const DEFAULT_THRESHOLDS: AlertThresholdConfig = {
  min_accuracy: 0.55,
  min_attempts: 10,
  max_ai_dependency: 0.75,
  inactivity_days: 7,
  declining_drop_pct: 0.15,
  declining_window_days: 14,
};

export interface RecomputeResult {
  inserted: number;
  resolved: number;
  unchanged: number;
  by_reason: Record<AtRiskReason, { inserted: number; resolved: number }>;
}

function emptyRecomputeResult(): RecomputeResult {
  const by_reason: RecomputeResult['by_reason'] = {
    low_accuracy: { inserted: 0, resolved: 0 },
    low_engagement: { inserted: 0, resolved: 0 },
    high_ai_dependency: { inserted: 0, resolved: 0 },
    inactive: { inserted: 0, resolved: 0 },
    declining_performance: { inserted: 0, resolved: 0 },
  };
  return { inserted: 0, resolved: 0, unchanged: 0, by_reason };
}

/**
 * Returns the effective threshold config for a cohort by merging defaults
 * over `cohorts.settings.at_risk`. Out-of-range values are clamped.
 *
 * **The inactivity key.** The threshold is called `inactivity_days`
 * everywhere it is used — in `AlertThresholdConfig`, in the API
 * response, and in the request body a client sends back. The stored
 * JSONB used a different name, `inactive_days`, and the two were never
 * reconciled: `loadThresholdConfig` read `raw.inactive_days` while
 * `updateCohortThresholds` wrote whatever key it was handed. A cohort
 * configured through the API therefore stored `inactivity_days`, which
 * the reader did not look for — so the setting was accepted, echoed
 * back, and silently ignored. The cohort kept the default.
 *
 * Both spellings are now read, with `inactivity_days` taking
 * precedence, so a setting stored under either name works. The write
 * path uses `inactivity_days` only.
 */
export function loadThresholdConfig(
  settings: CohortSettings | null | undefined
): AlertThresholdConfig {
  const raw = settings?.at_risk ?? {};
  const d = DEFAULT_THRESHOLDS;
  return {
    min_accuracy: clamp01(raw.min_accuracy ?? d.min_accuracy),
    min_attempts: Math.max(1, Number(raw.min_attempts ?? d.min_attempts)),
    max_ai_dependency: clamp01(raw.max_ai_dependency ?? d.max_ai_dependency),
    inactivity_days: Math.max(
      1,
      Number(raw.inactivity_days ?? raw.inactive_days ?? d.inactivity_days)
    ),
    declining_drop_pct: clamp01(raw.declining_drop_pct ?? d.declining_drop_pct),
    declining_window_days: Math.max(1, Number(raw.declining_window_days ?? d.declining_window_days)),
  };
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

/**
 * Compute `declining_performance` accuracy trend over the cohort's
 * configured window. Returns the (recent - prior) ratio. Negative means
 * declining.
 *
 * Two windows are used: recent = last N days, prior = the N days before
 * that. We require at least `cfg.min_attempts` graded attempts in the
 * recent window for the metric to be meaningful.
 */
async function getAccuracyTrendDelta(
  studentId: string,
  cfg: AlertThresholdConfig
): Promise<{ recent: number | null; prior: number | null; deltaPct: number | null }> {
  const now = new Date();
  const N = cfg.declining_window_days;

  const toRecent = new Date(now);
  const fromRecent = new Date(now);
  fromRecent.setUTCDate(fromRecent.getUTCDate() - N);
  const toPrior = fromRecent;
  const fromPrior = new Date(fromRecent);
  fromPrior.setUTCDate(fromPrior.getUTCDate() - N);

  const [recent, prior] = await Promise.all([
    getAccuracyByType(studentId, {
      from: toIsoDate(fromRecent),
      to: toIsoDate(toRecent),
    }),
    getAccuracyByType(studentId, {
      from: toIsoDate(fromPrior),
      to: toIsoDate(toPrior),
    }),
  ]);

  const acc = (rows: Awaited<ReturnType<typeof getAccuracyByType>>) => {
    let attempts = 0;
    let correct = 0;
    for (const r of rows) {
      if (typeof r.accuracy === 'number') {
        attempts += r.attempts;
        correct += Math.round(r.attempts * r.accuracy);
      }
    }
    return attempts > 0 ? { attempts, accuracy: correct / attempts } : null;
  };

  const recentAgg = acc(recent);
  const priorAgg = acc(prior);

  if (!recentAgg || !priorAgg || recentAgg.attempts < cfg.min_attempts || priorAgg.attempts < 1) {
    return { recent: recentAgg?.accuracy ?? null, prior: priorAgg?.accuracy ?? null, deltaPct: null };
  }

  const denom = Math.max(priorAgg.accuracy, 0.05);
  const deltaPct = (recentAgg.accuracy - priorAgg.accuracy) / denom;
  return { recent: recentAgg.accuracy, prior: priorAgg.accuracy, deltaPct };
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Per-student evaluation. Returns the set of reasons that should be active
 * (with metric_value for each) and the set of reasons that should be
 * resolved.
 */
async function evaluateStudent(
  studentId: string,
  cfg: AlertThresholdConfig
): Promise<{
  active: Array<{ reason: AtRiskReason; metric: number | null; threshold: number | null }>;
}> {
  const active: Array<{ reason: AtRiskReason; metric: number | null; threshold: number | null }> = [];

  // (1) low_accuracy
  const stats = await getStats(studentId).catch(() => ({
    total_attempts: 0,
    total_questions: 0,
    accuracy: 0,
    practice_streak: 0,
    by_topic: [],
    recent_attempts: [],
  }));
  if (stats.total_attempts >= cfg.min_attempts && stats.accuracy < cfg.min_accuracy) {
    active.push({
      reason: 'low_accuracy',
      metric: round3(stats.accuracy),
      threshold: cfg.min_accuracy,
    });
  }

  // (2) high_ai_dependency
  const lb = await getLearningBalance(studentId, { kind: 'days', days: 30 } as AnalyticsRange).catch(() => ({
    ai_share: 0,
    ai_messages: 0,
    practice_attempts: 0,
    source_verifications: 0,
    interpretation: '',
    range: { kind: 'days', days: 30 } as AnalyticsRange,
  }));
  if (lb.ai_share > cfg.max_ai_dependency) {
    active.push({
      reason: 'high_ai_dependency',
      metric: round3(lb.ai_share),
      threshold: cfg.max_ai_dependency,
    });
  }

  // (3) inactive — no analytics_events in the last cfg.inactivity_days
  const since = await query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM analytics_events
                     WHERE user_id = $1
                       AND created_at > now() - ($2 || ' days')::interval) AS exists`,
    [studentId, String(cfg.inactivity_days)]
  );
  if (!Boolean(since[0]?.exists)) {
    active.push({
      reason: 'inactive',
      metric: cfg.inactivity_days,
      threshold: cfg.inactivity_days,
    });
  }

  // (4) declining_performance
  const trend = await getAccuracyTrendDelta(studentId, cfg);
  if (trend.deltaPct !== null && -trend.deltaPct > cfg.declining_drop_pct) {
    active.push({
      reason: 'declining_performance',
      metric: round3(trend.deltaPct),
      threshold: cfg.declining_drop_pct,
    });
  }

  return { active };
}

/**
 * Recompute the at-risk alerts for one cohort. Returns counts.
 */
export async function recomputeForCohort(
  cohortId: string,
  cohortSettings: CohortSettings | null | undefined
): Promise<RecomputeResult> {
  const cfg = loadThresholdConfig(cohortSettings);
  const result = emptyRecomputeResult();

  const members = await listMembersForCohort(cohortId);
  const studentIds = members.filter((m) => m.role === 'student').map((m) => m.user_id);
  if (studentIds.length === 0) {
    // Still resolve any stale alerts.
    const stale = await listActiveAlerts(cohortId);
    for (const a of stale) {
      await resolveAlert(cohortId, a.student_id, a.reason);
      result.resolved++;
      result.by_reason[a.reason].resolved++;
    }
    return result;
  }

  // Snapshot pre-existing alerts so we can detect which need resolving.
  const existing = await listActiveAlerts(cohortId);
  const existingByKey = new Map<string, AtRiskAlert>();
  for (const a of existing) existingByKey.set(`${a.student_id}:${a.reason}`, a);

  const activeNow = new Map<string, { metric: number | null; threshold: number | null }>();

  for (const sid of studentIds) {
    const ev = await evaluateStudent(sid, cfg);
    for (const a of ev.active) {
      const key = `${sid}:${a.reason}`;
      activeNow.set(key, { metric: a.metric, threshold: a.threshold });
      const prev = existingByKey.get(key);
      const changed =
        !prev ||
        round3(prev.metric_value ?? -999) !== (a.metric ?? null) ||
        round3(prev.threshold ?? -999) !== (a.threshold ?? null);
      if (changed) {
        await upsertAlert({
          cohortId,
          studentId: sid,
          reason: a.reason,
          metricValue: a.metric,
          threshold: a.threshold,
        });
        result.inserted++;
        result.by_reason[a.reason].inserted++;
      } else {
        result.unchanged++;
      }
    }
  }

  // Resolve anything not active now.
  for (const a of existing) {
    const key = `${a.student_id}:${a.reason}`;
    if (!activeNow.has(key)) {
      await resolveAlert(cohortId, a.student_id, a.reason);
      result.resolved++;
      result.by_reason[a.reason].resolved++;
    }
  }

  return result;
}

/**
 * Update the cohort's at_risk JSONB and recompute alerts in one shot.
 * Used by PATCH /api/cohorts/:id/alerts/config.
 *
 * The patch is translated into the stored shape before it is written,
 * so the name the API uses and the name the JSONB holds cannot drift
 * apart again. The reader accepts both spellings; the writer emits
 * one.
 */
export async function updateCohortThresholds(
  cohortId: string,
  patch: Partial<AlertThresholdConfig> & { inactive_days?: number }
): Promise<AlertThresholdConfig> {
  const stored: Record<string, number | undefined> = { ...patch };
  // The legacy spelling is accepted on the way in and normalised to
  // the canonical one, so a caller using either name gets the same
  // result and the JSONB ends up with a single spelling.
  if (stored.inactive_days !== undefined && stored.inactivity_days === undefined) {
    stored.inactivity_days = stored.inactive_days;
  }
  delete stored.inactive_days;

  const updated = await updateAtRiskSettings(cohortId, stored);
  if (!updated) {
    throw new Error('cohort not found');
  }
  return loadThresholdConfig(updated.settings);
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}