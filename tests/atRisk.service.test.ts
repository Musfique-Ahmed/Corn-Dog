import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 7 — at-risk recompute contract pins.
 *
 * The threshold config is imported from the shipped implementation, not
 * re-implemented. The previous copy of `loadThresholdConfig` in this
 * file read `raw.inactive_days` while the shipped one read the same
 * key — and both were wrong in the same way, so the test passed while
 * the product ignored the setting. A test that re-implements the code
 * it is meant to pin cannot catch that.
 *
 * The per-student predicate evaluation is still mirrored here: the
 * real service queries the database, and these pins are about the
 * decision logic, not the SQL.
 */

import { loadThresholdConfig, DEFAULT_THRESHOLDS } from '../server/atRisk/service';

type AlertThresholdConfig = typeof DEFAULT_THRESHOLDS;

interface CohortSettings {
  at_risk?: {
    min_accuracy?: number;
    min_attempts?: number;
    max_ai_dependency?: number;
    inactivity_days?: number;
    inactive_days?: number;
    declining_drop_pct?: number;
    declining_window_days?: number;
  };
}

type AtRiskReason =
  | 'low_accuracy'
  | 'low_engagement'
  | 'high_ai_dependency'
  | 'inactive'
  | 'declining_performance';

const DEFAULTS: AlertThresholdConfig = DEFAULT_THRESHOLDS;

interface StudentMetrics {
  totalAttempts: number;
  accuracy: number;
  aiShare: number;
  hasRecentEvent: boolean;
  trend: { recent: number | null; prior: number | null; deltaPct: number | null };
}

function evaluateStudent(
  metrics: StudentMetrics,
  cfg: AlertThresholdConfig
): { reason: AtRiskReason; metric: number; threshold: number }[] {
  const active: { reason: AtRiskReason; metric: number; threshold: number }[] = [];

  if (metrics.totalAttempts >= cfg.min_attempts && metrics.accuracy < cfg.min_accuracy) {
    active.push({ reason: 'low_accuracy', metric: round3(metrics.accuracy), threshold: cfg.min_accuracy });
  }
  if (metrics.aiShare > cfg.max_ai_dependency) {
    active.push({ reason: 'high_ai_dependency', metric: round3(metrics.aiShare), threshold: cfg.max_ai_dependency });
  }
  if (!metrics.hasRecentEvent) {
    active.push({ reason: 'inactive', metric: cfg.inactivity_days, threshold: cfg.inactivity_days });
  }
  if (
    metrics.trend.deltaPct !== null &&
    metrics.trend.deltaPct < 0 &&
    -metrics.trend.deltaPct > cfg.declining_drop_pct
  ) {
    active.push({ reason: 'declining_performance', metric: round3(metrics.trend.deltaPct), threshold: cfg.declining_drop_pct });
  }

  return active;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// ---------- loadThresholdConfig ----------

test('loadThresholdConfig: empty settings → defaults', () => {
  const cfg = loadThresholdConfig(null);
  assertStrict.deepEqual(cfg, DEFAULTS);
});

test('loadThresholdConfig: empty at_risk → defaults', () => {
  const cfg = loadThresholdConfig({ at_risk: {} });
  assertStrict.deepEqual(cfg, DEFAULTS);
});

test('loadThresholdConfig: merges partial overrides on top of defaults', () => {
  const cfg = loadThresholdConfig({
    at_risk: { min_accuracy: 0.4, inactivity_days: 3 },
  });
  assertStrict.equal(cfg.min_accuracy, 0.4);
  assertStrict.equal(cfg.inactivity_days, 3);
  assertStrict.equal(cfg.max_ai_dependency, 0.75); // default
  assertStrict.equal(cfg.declining_drop_pct, 0.15);
});

test('loadThresholdConfig: the inactivity setting the API returns is honoured', () => {
  // The defect this pins: `AlertThresholdConfig` — the type the API
  // responds with and the type a client sends back — calls the
  // threshold `inactivity_days`, but the reader looked for
  // `inactive_days`. A cohort configured to flag students inactive
  // after 3 days was stored, echoed back, and silently ignored; it
  // kept the 7-day default.
  const cfg = loadThresholdConfig({
    at_risk: {
      min_accuracy: 0.55,
      min_attempts: 10,
      max_ai_dependency: 0.75,
      inactivity_days: 3,
      declining_drop_pct: 0.15,
      declining_window_days: 14,
    },
  });
  assertStrict.equal(
    cfg.inactivity_days,
    3,
    'the inactivity threshold was ignored and the default used'
  );
});

test('loadThresholdConfig: the legacy inactive_days spelling is still read', () => {
  // Settings stored under the old name must keep working.
  const cfg = loadThresholdConfig({ at_risk: { inactive_days: 4 } });
  assertStrict.equal(cfg.inactivity_days, 4);
});

test('loadThresholdConfig: inactivity_days wins when both spellings are present', () => {
  const cfg = loadThresholdConfig({
    at_risk: { inactivity_days: 3, inactive_days: 9 },
  });
  assertStrict.equal(cfg.inactivity_days, 3);
});

test('loadThresholdConfig: clamps ratios to [0, 1]', () => {
  const cfg = loadThresholdConfig({
    at_risk: { min_accuracy: 1.5, declining_drop_pct: -0.5 },
  });
  assertStrict.equal(cfg.min_accuracy, 1);
  assertStrict.equal(cfg.declining_drop_pct, 0);
});

test('loadThresholdConfig: minimum of 1 for days / attempts', () => {
  const cfg = loadThresholdConfig({
    at_risk: { min_attempts: 0, inactivity_days: -5, declining_window_days: 0 },
  });
  assertStrict.equal(cfg.min_attempts, 1);
  assertStrict.equal(cfg.inactivity_days, 1);
  assertStrict.equal(cfg.declining_window_days, 1);
});

// ---------- evaluateStudent ----------

test('low_accuracy: fires when attempts ≥ min_attempts AND accuracy < min_accuracy', () => {
  const cfg = DEFAULTS;
  const out = evaluateStudent(
    { totalAttempts: 10, accuracy: 0.5, aiShare: 0.1, hasRecentEvent: true, trend: { recent: null, prior: null, deltaPct: null } },
    cfg
  );
  assertStrict.ok(out.some((a) => a.reason === 'low_accuracy'));
});

test('low_accuracy: skipped when attempts < min_attempts', () => {
  const cfg = DEFAULTS;
  const out = evaluateStudent(
    { totalAttempts: 5, accuracy: 0.1, aiShare: 0.1, hasRecentEvent: true, trend: { recent: null, prior: null, deltaPct: null } },
    cfg
  );
  assertStrict.ok(!out.some((a) => a.reason === 'low_accuracy'));
});

test('high_ai_dependency: fires when aiShare > threshold', () => {
  const out = evaluateStudent(
    { totalAttempts: 50, accuracy: 0.9, aiShare: 0.9, hasRecentEvent: true, trend: { recent: null, prior: null, deltaPct: null } },
    DEFAULTS
  );
  assertStrict.ok(out.some((a) => a.reason === 'high_ai_dependency'));
});

test('high_ai_dependency: skipped when aiShare ≤ threshold', () => {
  const out = evaluateStudent(
    { totalAttempts: 50, accuracy: 0.9, aiShare: 0.7, hasRecentEvent: true, trend: { recent: null, prior: null, deltaPct: null } },
    DEFAULTS
  );
  assertStrict.ok(!out.some((a) => a.reason === 'high_ai_dependency'));
});

test('inactive: fires when hasRecentEvent is false', () => {
  const out = evaluateStudent(
    { totalAttempts: 5, accuracy: 0.9, aiShare: 0.1, hasRecentEvent: false, trend: { recent: null, prior: null, deltaPct: null } },
    DEFAULTS
  );
  assertStrict.ok(out.some((a) => a.reason === 'inactive'));
});

test('declining_performance: fires only when deltaPct is meaningfully negative', () => {
  // Drop of 0.25 (-25%) > 0.15 threshold → fires.
  const out = evaluateStudent(
    { totalAttempts: 50, accuracy: 0.9, aiShare: 0.1, hasRecentEvent: true, trend: { recent: 0.5, prior: 0.75, deltaPct: (0.5 - 0.75) / 0.75 } },
    DEFAULTS
  );
  assertStrict.ok(out.some((a) => a.reason === 'declining_performance'));
});

test('declining_performance: skipped when deltaPct > -threshold', () => {
  // Drop of 0.1 (-10%) < 0.15 threshold → no fire.
  const out = evaluateStudent(
    { totalAttempts: 50, accuracy: 0.9, aiShare: 0.1, hasRecentEvent: true, trend: { recent: 0.6, prior: 0.7, deltaPct: (0.6 - 0.7) / 0.7 } },
    DEFAULTS
  );
  assertStrict.ok(!out.some((a) => a.reason === 'declining_performance'));
});

test('declining_performance: skipped when deltaPct is null (insufficient data)', () => {
  const out = evaluateStudent(
    { totalAttempts: 50, accuracy: 0.9, aiShare: 0.1, hasRecentEvent: true, trend: { recent: null, prior: null, deltaPct: null } },
    DEFAULTS
  );
  assertStrict.ok(!out.some((a) => a.reason === 'declining_performance'));
});

test('declining_performance: skipped when accuracy is improving (positive delta)', () => {
  const out = evaluateStudent(
    { totalAttempts: 50, accuracy: 0.7, aiShare: 0.1, hasRecentEvent: true, trend: { recent: 0.85, prior: 0.6, deltaPct: (0.85 - 0.6) / 0.6 } },
    DEFAULTS
  );
  assertStrict.ok(!out.some((a) => a.reason === 'declining_performance'));
});

test('all four reasons can fire simultaneously for a struggling inactive student', () => {
  const out = evaluateStudent(
    {
      totalAttempts: 20,
      accuracy: 0.3,
      aiShare: 0.9,
      hasRecentEvent: false,
      trend: { recent: 0.4, prior: 0.7, deltaPct: (0.4 - 0.7) / 0.7 },
    },
    DEFAULTS
  );
  const reasons = new Set(out.map((a) => a.reason));
  assertStrict.ok(reasons.has('low_accuracy'));
  assertStrict.ok(reasons.has('high_ai_dependency'));
  assertStrict.ok(reasons.has('inactive'));
  assertStrict.ok(reasons.has('declining_performance'));
});