import type { AtRiskAlert } from '@shared/types';

const percent = (n: number | null) => `${Math.round(Math.abs(n ?? 0) * 100)}%`;

/** Why a student is on the list, in words. */
export function alertReason(alert: AtRiskAlert): string {
  const value = alert.metric_value;
  switch (alert.reason) {
    case 'low_accuracy':
      return `${percent(value)} correct in practice`;
    case 'high_ai_dependency':
      return `${percent(value)} of study time is asking the AI, with little practice`;
    case 'inactive':
      return `No activity for ${Math.round(value ?? alert.threshold ?? 0)} days or more`;
    case 'declining_performance':
      return `Accuracy is down ${percent(value)} on the weeks before`;
    case 'low_engagement':
      return 'Very little activity';
  }
}

/** One entry for each student, with every reason they are listed for. */
export function byStudent(alerts: AtRiskAlert[]): Array<{ id: string; name: string; reasons: string[] }> {
  const students = new Map<string, { id: string; name: string; reasons: string[] }>();
  for (const a of alerts) {
    const entry = students.get(a.student_id) ?? {
      id: a.student_id,
      name: a.student_name ?? 'Student',
      reasons: [],
    };
    entry.reasons.push(alertReason(a));
    students.set(a.student_id, entry);
  }
  return [...students.values()];
}
