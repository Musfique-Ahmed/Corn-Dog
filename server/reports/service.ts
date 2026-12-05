import type { Request, Response } from 'express';
import { generateClassReport, generateStudentReport } from './pdf';
import { atRiskCsv, rosterCsv, type RosterRow } from './csv';
import { getClassOverview } from '../cohorts/service';
import { listActiveAlerts } from '../atRisk/repository';
import { listMembersForCohort } from '../cohorts/repository';
import { getUserById } from '../users/repository';
import { getStudentPerformance, getStudentLearningBalance } from '../teacher/service';
import { HttpError } from '../utils/httpError';
import { requireTeacher } from '../middleware/auth';
import { requireStudentVisibleToTeacher } from '../middleware/auth';
import { requireCohortMember } from '../middleware/auth';
import type { AnalyticsRange } from '../analytics/service';
import type { CohortMember } from '../../shared/types';

/**
 * Phase 6 — report streaming handlers.
 *
 * Mirrors the `GET /api/resources/:id/file` streaming pattern:
 *  - sets Content-Type + Content-Disposition: attachment
 *  - writes the buffer/CSV in one shot (these reports are small)
 *
 * Authorization is identical to the JSON endpoints — same helpers from
 * middleware/auth.ts. The handler signatures match Express's `(req, res)`
 * so the route file can just `router.get('/path', handler)`.
 */

function safeFilenameSegment(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 64) || 'cohort';
}

function rangeFromQuery(q: Record<string, unknown>): AnalyticsRange {
  const daysRaw = q.days;
  const from = typeof q.from === 'string' ? q.from : null;
  const to = typeof q.to === 'string' ? q.to : null;
  if (from && to) return { kind: 'range', from, to };
  if (typeof daysRaw === 'string') {
    const n = Number(daysRaw);
    if (Number.isFinite(n) && n > 0 && n <= 365) return { kind: 'days', days: Math.floor(n) };
  }
  return { kind: 'days', days: 30 };
}

/**
 * Streaming class PDF. Teacher-of the cohort OR admin only.
 */
export async function classPdfStream(req: Request, res: Response): Promise<void> {
  const cohortId = req.params.id;
  if (!cohortId) throw HttpError.badRequest('cohort id is required');
  const range = rangeFromQuery((req.query ?? {}) as Record<string, unknown>);

  // requireCohortMember returns 404 when cohort is missing; admin always passes.
  // For teacher-only authorization on top of that, re-check the role here so
  // a student member can't download the class PDF.
  requireTeacher(req);
  const { cohort } = await requireCohortMember(req, cohortId);

  const overview = await getClassOverview(
    cohort.id,
    await listMembersForCohort(cohort.id),
    [], // not needed for the aggregate path — studentsById is unused
    range
  );
  const alerts = await listActiveAlerts(cohort.id);

  const buffer = await generateClassReport({
    cohort,
    range,
    studentCount: overview.student_count,
    totalAttempts: overview.total_attempts,
    accuracy: overview.accuracy,
    practiceStreak: overview.practice_streak,
    avgAiShare: overview.avg_ai_share,
    weakTopics: overview.weak_topics,
    topTopics: overview.top_topics,
    alerts,
  });

  const filename = `trustcal-class-${safeFilenameSegment(cohort.name)}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', String(buffer.length));
  res.end(buffer);
}

/**
 * Streaming student PDF. Teacher-of-shared-cohort OR admin OR self.
 */
export async function studentPdfStream(req: Request, res: Response): Promise<void> {
  const studentId = req.params.id;
  if (!studentId) throw HttpError.badRequest('student id is required');
  const range = rangeFromQuery((req.query ?? {}) as Record<string, unknown>);

  const { student } = await requireStudentVisibleToTeacher(req, studentId);
  const snapshot = await getStudentPerformance(studentId, range);
  const _lb = await getStudentLearningBalance(studentId, range);
  void _lb;

  const buffer = await generateStudentReport({ student, snapshot, range });
  const filename = `trustcal-student-${safeFilenameSegment(student.name || student.id)}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', String(buffer.length));
  res.end(buffer);
}

/**
 * Roster CSV — joins cohort_members with users so teachers see a name+email
 * column. Teacher-of the cohort OR admin.
 */
export async function rosterCsvStream(req: Request, res: Response): Promise<void> {
  const cohortId = req.params.id;
  if (!cohortId) throw HttpError.badRequest('cohort id is required');
  requireTeacher(req);
  const { cohort } = await requireCohortMember(req, cohortId);
  const members: CohortMember[] = await listMembersForCohort(cohort.id);

  // Join users in parallel — bounded N+1.
  const rows: RosterRow[] = await Promise.all(
    members.map(async (m) => {
      const u = await getUserById(m.user_id);
      return {
        user_id: m.user_id,
        email: u?.email ?? '',
        name: u?.name ?? '',
        role: m.role,
        joined_at: m.joined_at,
      };
    })
  );

  const csv = rosterCsv(rows);
  const filename = `trustcal-roster-${safeFilenameSegment(cohort.name)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.end(csv);
}

/**
 * At-risk CSV — only the active (unresolved) alerts. Teacher-of the cohort
 * OR admin.
 */
export async function atRiskCsvStream(req: Request, res: Response): Promise<void> {
  const cohortId = req.params.id;
  if (!cohortId) throw HttpError.badRequest('cohort id is required');
  requireTeacher(req);
  const { cohort } = await requireCohortMember(req, cohortId);
  const alerts = await listActiveAlerts(cohort.id);

  const csv = atRiskCsv(alerts);
  const filename = `trustcal-at-risk-${safeFilenameSegment(cohort.name)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.end(csv);
}

// Re-exports kept minimal — route files use these via the service directly.
export { getClassOverview };
