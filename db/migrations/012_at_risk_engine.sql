-- Phase 7 — At-risk engine: add 'declining_performance' to the reason
-- check, plus a covering index for active alerts by reason.

ALTER TABLE at_risk_alerts
  DROP CONSTRAINT IF EXISTS at_risk_alerts_reason_check;

ALTER TABLE at_risk_alerts
  ADD CONSTRAINT at_risk_alerts_reason_check
    CHECK (reason IN ('low_accuracy', 'low_engagement', 'high_ai_dependency',
                      'inactive', 'declining_performance'));

CREATE INDEX IF NOT EXISTS idx_at_risk_alerts_active_reason
  ON at_risk_alerts (cohort_id, reason) WHERE resolved_at IS NULL;
