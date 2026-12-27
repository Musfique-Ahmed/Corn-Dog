import React, { useEffect, useState, lazy, Suspense } from 'react';
import { useSession } from '@/context/SessionContext';
import { useCohort } from '@/context/CohortContext';
import { CohortPicker } from '@/components/layout/CohortPicker';
import { CreateClassButton, NoClassYet } from '@/components/teacher/CreateClass';
import { JoinCode } from '@/components/teacher/JoinCode';
import { byStudent } from '@/lib/atRisk';
import { useToast } from '@/components/common/Toaster';
import { useAnalyticsRange, rangeQuery } from '@/lib/analyticsRange';
// Phase 5 PR 15 — leaderboard tile is teacher-only and only renders for
// teachers. Lazy-load it so the leaderboard + analytics chunk only lands
// for users with a teacher/admin role.
const LeaderboardTile = lazy(() =>
  import('@/components/teacher/LeaderboardTile').then((m) => ({ default: m.LeaderboardTile }))
);
import {
  Button,
  Card,
  EmptyState,
  ErrorCard,
  PageBody,
  PageHeader,
  Skeleton,
} from '@/components/ui';
import { Icons } from '@/components/common/Icon';
import type { AtRiskAlert, AssignmentStatsRow } from '@shared/types';
import { cohortsApi, assignmentsApi, reportsApi } from '@/lib/apiGroups';
import './dashboard.css';

interface OverviewResponse {
  cohort_id: string;
  student_count: number;
  range: { kind: 'days'; days: number };
  total_attempts: number;
  total_graded_attempts: number;
  accuracy: number | null;
  practice_streak: number;
  avg_ai_share: number | null;
  weak_topics: Array<{ topic: string; attempts: number; accuracy: number; students: number }>;
  top_topics: Array<{ topic: string; attempts: number }>;
}

/**
 * The class dashboard.
 *
 * The panel at the top says how the class is doing and holds the code
 * students join with. Below, in the order a teacher acts on them: who needs
 * attention, what the class finds hard, how the assignments are going, and
 * the leaderboard.
 */
export function TeacherDashboard() {
  const { cohorts } = useSession();
  const { cohortId } = useCohort();
  const { push } = useToast();
  const { range } = useAnalyticsRange('30d');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [alerts, setAlerts] = useState<AtRiskAlert[]>([]);
  const [assignmentStats, setAssignmentStats] = useState<AssignmentStatsRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const days = range.kind === 'days' ? range.days : 30;

  useEffect(() => {
    if (!cohortId) return;
    let live = true;
    setErr(null);
    setOverview(null);
    Promise.all([
      cohortsApi.overview(cohortId, days),
      cohortsApi.alerts(cohortId),
      assignmentsApi.cohortStats(cohortId).catch(() => [] as AssignmentStatsRow[]),
    ])
      .then(([ov, al, st]) => {
        if (!live) return;
        setOverview(ov);
        setAlerts(al);
        setAssignmentStats(st);
      })
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [cohortId, days]);

  async function checkNow() {
    if (!cohortId) return;
    setChecking(true);
    try {
      await cohortsApi.recomputeAlerts(cohortId);
      const found = await cohortsApi.alerts(cohortId);
      setAlerts(found);
      push(found.length ? 'List updated.' : 'Nobody needs attention right now.', 'success');
    } catch (e) {
      push(e instanceof Error ? e.message : 'Could not check the class.', 'error');
    } finally {
      setChecking(false);
    }
  }

  const cohort = cohorts.find((c) => c.id === cohortId);
  const attention = byStudent(alerts);

  return (
    <div className="teacher-page dash">
      <PageBody width="wide">
        <PageHeader
          title="Class dashboard"
          right={cohorts.length > 1 ? <CohortPicker /> : undefined}
          actions={cohorts.length > 0 ? <CreateClassButton variant="secondary" /> : undefined}
        />

        {cohorts.length === 0 && <NoClassYet />}
        {err && <ErrorCard title="Couldn't load this class" body={err} />}

        {cohortId && cohort && (
          <section className="dash-hero" aria-label={cohort.name}>
            <div className="dash-hero__main">
              <h2>{cohort.name}</h2>
              <p>
                {[cohort.institution, cohort.academic_year].filter(Boolean).join(', ') ||
                  `Last ${days} days`}
              </p>
              <dl className="dash-numbers">
                <Figure label={overview?.student_count === 1 ? 'student' : 'students'} value={overview?.student_count} />
                <Figure label="answers" value={overview?.total_attempts} />
                <Figure label="correct" value={overview && percent(overview.accuracy)} />
                <Figure
                  label="of activity is asking the AI"
                  value={overview && percent(overview.avg_ai_share)}
                />
              </dl>
            </div>
            <JoinCode cohortId={cohortId} />
          </section>
        )}

        {cohortId && !overview && !err && <Skeleton w="100%" h={220} />}

        {cohortId && overview && overview.student_count === 0 && (
          <Card padded="lg">
            <EmptyState
              icon={<Icons.Users size={28} />}
              title="No students yet"
              body="Share the class code above. Students enter it on their home page after they sign up."
            />
          </Card>
        )}

        {cohortId && overview && overview.student_count > 0 && (
          <>
            <div className="dash-columns">
              <Card as="section" padded="lg">
                <header className="dash-title">
                  <h3>Needs attention</h3>
                  <Button variant="secondary" size="sm" onClick={checkNow} loading={checking}>
                    Check now
                  </Button>
                </header>
                {attention.length === 0 ? (
                  <p className="dash-empty">Nobody is on the list. It fills in when a student falls behind.</p>
                ) : (
                  <ul className="dash-people">
                    {attention.map((s) => (
                      <li key={s.id}>
                        <a href={`#/teacher/student/${s.id}`}>
                          <span>
                            <strong>{s.name}</strong>
                            {s.reasons.map((r) => (
                              <span key={r}>{r}</span>
                            ))}
                          </span>
                          <Icons.ChevronRight size={18} aria-hidden="true" />
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card as="section" padded="lg">
                <header className="dash-title">
                  <h3>Hardest topics</h3>
                </header>
                {overview.weak_topics.length === 0 ? (
                  <p className="dash-empty">
                    Not enough answers yet to tell. Topics appear once students have practised them a few times.
                  </p>
                ) : (
                  <ul className="dash-topics">
                    {overview.weak_topics.map((t) => (
                      <li key={t.topic}>
                        <div>
                          <strong>{t.topic}</strong>
                          <span>{percent(t.accuracy)} correct</span>
                        </div>
                        <div className="dash-meter" aria-hidden="true">
                          <span style={{ width: percent(t.accuracy) }} />
                        </div>
                        <small>
                          {t.attempts} answers from {t.students} {t.students === 1 ? 'student' : 'students'}
                        </small>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>

            <Card as="section" padded="lg">
              <header className="dash-title">
                <h3>Assignments</h3>
                <a className="btn btn--secondary btn--sm" href="#/teacher/assignments">
                  Manage assignments
                </a>
              </header>
              {assignmentStats.length === 0 ? (
                <p className="dash-empty">Nothing assigned yet.</p>
              ) : (
                <ul className="dash-topics">
                  {assignmentStats.map((s) => {
                    const share = s.assigned_count ? s.completed_count / s.assigned_count : 0;
                    return (
                      <li key={s.assignment.id}>
                        <div>
                          <strong>{s.assignment.title}</strong>
                          <span>
                            {s.completed_count} of {s.assigned_count} done
                          </span>
                        </div>
                        <div className="dash-meter dash-meter--good" aria-hidden="true">
                          <span style={{ width: percent(share) }} />
                        </div>
                        <small>
                          {[
                            s.average_score !== null
                              ? `Average score ${percent(s.average_score)}`
                              : s.completed_count > 0 && 'Written answers are not graded',
                            s.started_count > s.completed_count &&
                              `${s.started_count - s.completed_count} started`,
                            s.overdue_count > 0 && `${s.overdue_count} overdue`,
                          ]
                            .filter(Boolean)
                            .join(', ') || 'Nobody has started'}
                        </small>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>

            <Suspense fallback={<Skeleton w="100%" h={120} />}>
              <LeaderboardTile cohortId={cohortId} days={days} />
            </Suspense>

            <Card as="section" padded="lg">
              <header className="dash-title">
                <h3>Downloads</h3>
              </header>
              <div className="dash-downloads">
                <Download href={`${reportsApi.classPdfUrl(cohortId)}?${rangeQuery(range)}`}>
                  Class report (PDF)
                </Download>
                <Download href={reportsApi.rosterCsvUrl(cohortId)}>Student list (CSV)</Download>
                <Download href={reportsApi.atRiskCsvUrl(cohortId)}>Needs attention (CSV)</Download>
              </div>
            </Card>
          </>
        )}
      </PageBody>
    </div>
  );
}

function percent(n: number | null): string {
  return n === null ? '–' : `${Math.round(n * 100)}%`;
}

function Figure({ label, value }: { label: string; value: string | number | null | undefined }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value ?? '–'}</dd>
    </div>
  );
}

function Download({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a className="btn btn--secondary btn--md" href={href} target="_blank" rel="noreferrer">
      <Icons.Download size={14} /> {children}
    </a>
  );
}
