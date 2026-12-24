import { query } from '../db/pool';
import type { AtRiskAlert, AtRiskReason } from '../../shared/types';

/**
 * Phase 6 — at-risk alerts repository.
 *
 * Idempotent UPSERT keyed on (cohort_id, student_id, reason) so a
 * recompute can re-flag the same student without producing duplicates.
 * Resolved alerts stay in the table for audit history.
 */

export async function upsertAlert(input: {
  cohortId: string;
  studentId: string;
  reason: AtRiskReason;
  metricValue: number | null;
  threshold: number | null;
}): Promise<AtRiskAlert> {
  const rows = await query<AtRiskAlert>(
    `INSERT INTO at_risk_alerts
       (cohort_id, student_id, reason, metric_value, threshold)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (cohort_id, student_id, reason) DO UPDATE
       SET metric_value = EXCLUDED.metric_value,
           threshold    = EXCLUDED.threshold,
           computed_at  = now(),
           resolved_at  = NULL
     RETURNING *`,
    [
      input.cohortId,
      input.studentId,
      input.reason,
      input.metricValue,
      input.threshold,
    ]
  );
  return rows[0];
}

export async function resolveAlert(
  cohortId: string,
  studentId: string,
  reason: AtRiskReason
): Promise<void> {
  await query(
    `UPDATE at_risk_alerts
        SET resolved_at = now()
      WHERE cohort_id = $1 AND student_id = $2 AND reason = $3`,
    [cohortId, studentId, reason]
  );
}

export async function listActiveAlerts(cohortId: string): Promise<AtRiskAlert[]> {
  return query<AtRiskAlert>(
    `SELECT a.*, u.name AS student_name
       FROM at_risk_alerts a
       JOIN users u ON u.id = a.student_id
      WHERE a.cohort_id = $1 AND a.resolved_at IS NULL
      ORDER BY a.computed_at DESC`,
    [cohortId]
  );
}

export async function listAlertsForStudent(
  cohortId: string,
  studentId: string
): Promise<AtRiskAlert[]> {
  return query<AtRiskAlert>(
    `SELECT * FROM at_risk_alerts
      WHERE cohort_id = $1 AND student_id = $2
      ORDER BY computed_at DESC`,
    [cohortId, studentId]
  );
}
