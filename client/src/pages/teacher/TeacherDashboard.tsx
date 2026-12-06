import React, { useCallback, useEffect, useState, lazy, Suspense } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/context/SessionContext';
import { useToast } from '@/components/common/Toaster';
import { useAnalyticsRange, rangeQuery } from '@/lib/analyticsRange';
// Phase 5 PR 15 — leaderboard tile is teacher-only and only renders for
// teachers. Lazy-load it so the leaderboard + analytics chunk only lands
// for users with a teacher/admin role.
const LeaderboardTile = lazy(() =>
  import('@/components/teacher/LeaderboardTile').then((m) => ({ default: m.LeaderboardTile }))
);
import {
  Banner,
  Button,
  Card,
  EmptyState,
  ErrorCard,
  Field,
  PageBody,
  PageHeader,
  Select,
  Skeleton,
  Table,
  type TableColumn,
} from '@/components/ui';
import { Icons } from '@/components/common/Icon';
import type { AtRiskAlert, AssignmentStatsRow } from '@shared/types';
import { cohortsApi, assignmentsApi, reportsApi } from '@/lib/apiGroups';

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
 * Phase H — Teacher dashboard for a single cohort.
 *
 * Cohort picker + range selector. Stat tiles. Two tables: at-risk alerts +
 * weak topics + assignment stats. Reports buttons at the bottom.
 *
 * Uses the `<PageShell>` + `<Card>` + `<Table>` + `<EmptyState>` +
 * `<ErrorCard>` primitives. No backend contract changes.
 */
export function TeacherDashboard() {
  const { cohorts } = useSession();
  const { push } = useToast();
  const { range } = useAnalyticsRange('30d');
  const [cohortId, setCohortId] = useState<string | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [alerts, setAlerts] = useState<AtRiskAlert[]>([]);
  const [assignmentStats, setAssignmentStats] = useState<AssignmentStatsRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [recomputing, setRecomputing] = useState(false);

  useEffect(() => {
    if (!cohortId && cohorts.length > 0) {
      const first = cohorts[0];
      setCohortId(first.id);
    }
  }, [cohorts, cohortId]);

  const refresh = useCallback(async () => {
    if (!cohortId) return;
    setErr(null);
    try {
      const days = range.kind === 'days' ? range.days : 30;
      const [ov, al, st] = await Promise.all([
        cohortsApi.overview(cohortId, days),
        cohortsApi.alerts(cohortId),
        assignmentsApi.cohortStats(cohortId).catch(() => [] as AssignmentStatsRow[]),
      ]);
      setOverview(ov);
      setAlerts(al);
      setAssignmentStats(st);
    } catch (e: any) {
      setErr(e?.message ?? 'Failed to load cohort overview');
    }
  }, [cohortId, range]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const onRecompute = async () => {
    if (!cohortId) return;
    setRecomputing(true);
    try {
      const out = await cohortsApi.recomputeAlerts(cohortId);
      setAlerts(out.alerts);
      push('Alerts recomputed', 'success');
    } catch (e: any) {
      push(e?.message ?? 'Recompute failed', 'error');
    } finally {
      setRecomputing(false);
    }
  };

  const alertColumns: TableColumn<AtRiskAlert>[] = [
    { key: 'reason', header: 'Reason', responsiveLabel: 'Reason' },
    {
      key: 'metric_value',
      header: 'Metric',
      render: (a) => (a.metric_value !== null ? a.metric_value.toFixed(2) : '—'),
      responsiveLabel: 'Metric',
    },
    {
      key: 'threshold',
      header: 'Threshold',
      render: (a) => (a.threshold !== null ? a.threshold.toFixed(2) : '—'),
      responsiveLabel: 'Threshold',
    },
    {
      key: 'computed_at',
      header: 'Computed',
      render: (a) => new Date(a.computed_at).toLocaleDateString(),
      responsiveLabel: 'Computed',
    },
  ];

  const weakColumns: TableColumn<{
    topic: string;
    attempts: number;
    accuracy: number;
    students: number;
  }>[] = [
    { key: 'topic', header: 'Topic', responsiveLabel: 'Topic' },
    { key: 'attempts', header: 'Attempts', responsiveLabel: 'Attempts' },
    {
      key: 'accuracy',
      header: 'Accuracy',
      render: (t) => `${Math.round(t.accuracy * 100)}%`,
      responsiveLabel: 'Accuracy',
    },
    { key: 'students', header: 'Students', responsiveLabel: 'Students' },
  ];

  const assignmentColumns: TableColumn<AssignmentStatsRow>[] = [
    {
      key: 'assignment',
      header: 'Title',
      render: (s) => s.assignment.title,
      responsiveLabel: 'Title',
    },
    {
      key: 'assigned_count',
      header: 'Assigned',
      render: (s) => String(s.assigned_count),
      responsiveLabel: 'Assigned',
    },
    {
      key: 'started_count',
      header: 'Started',
      render: (s) => String(s.started_count),
      responsiveLabel: 'Started',
    },
    {
      key: 'completed_count',
      header: 'Completed',
      render: (s) => String(s.completed_count),
      responsiveLabel: 'Completed',
    },
    {
      key: 'overdue_count',
      header: 'Overdue',
      render: (s) => String(s.overdue_count),
      responsiveLabel: 'Overdue',
    },
    {
      key: 'average_score',
      header: 'Avg score',
      render: (s) =>
        s.average_score !== null ? `${Math.round(s.average_score * 100)}%` : '—',
      responsiveLabel: 'Avg score',
    },
  ];

  return (
    <div className="teacher-page">
      <PageBody width="wide">
        <PageHeader
          title="Cohort dashboard"
          eyebrow={cohorts[0]?.name ?? 'Cohort'}
          actions={
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <a
                className="btn"
                href={
                  cohortId
                    ? `${reportsApi.classPdfUrl(cohortId)}?${rangeQuery(range)}`
                    : '#'
                }
                target="_blank"
                rel="noreferrer"
              >
                <Icons.FileDown size={14} /> Class PDF
              </a>
              <a
                className="btn"
                href={cohortId ? reportsApi.rosterCsvUrl(cohortId) : '#'}
                target="_blank"
                rel="noreferrer"
              >
                <Icons.Download size={14} /> Roster CSV
              </a>
              <a
                className="btn"
                href={cohortId ? reportsApi.atRiskCsvUrl(cohortId) : '#'}
                target="_blank"
                rel="noreferrer"
              >
                <Icons.Download size={14} /> At-risk CSV
              </a>
            </div>
          }
        />

        {cohorts.length === 0 ? (
          <Card padded="lg">
            <EmptyState
              title="No cohorts yet"
              body="Ask an admin to add you to a cohort."
            />
          </Card>
        ) : (
          <>
            <Card padded="md" style={{ marginBottom: 18 }}>
              <Field label="Cohort">
                <Select
                  value={cohortId ?? ''}
                  onChange={(e) => setCohortId(e.target.value)}
                >
                  {cohorts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </Card>

            {err && <ErrorCard title="Couldn't load cohort" body={err} />}

            {overview && (
              <>
                <div className="stat-grid" style={{ marginBottom: 18 }}>
                  <div className="stat">
                    <div className="label">Students</div>
                    <div className="value">{overview.student_count}</div>
                  </div>
                  <div className="stat">
                    <div className="label">Attempts</div>
                    <div className="value">{overview.total_attempts}</div>
                  </div>
                  <div className="stat">
                    <div className="label">Accuracy</div>
                    <div className="value">
                      {overview.accuracy !== null
                        ? `${Math.round(overview.accuracy * 100)}%`
                        : '—'}
                    </div>
                  </div>
                  <div className="stat">
                    <div className="label">Practice streak</div>
                    <div className="value">{overview.practice_streak}d</div>
                  </div>
                  <div className="stat">
                    <div className="label">Avg AI share</div>
                    <div className="value">
                      {overview.avg_ai_share !== null
                        ? `${Math.round(overview.avg_ai_share * 100)}%`
                        : '—'}
                    </div>
                  </div>
                </div>

                <Card padded="lg" style={{ marginBottom: 18 }}>
                  <header
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 12,
                    }}
                  >
                    <h3 style={{ margin: 0 }}>At-risk students</h3>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={onRecompute}
                      loading={recomputing}
                    >
                      Recompute
                    </Button>
                  </header>
                  <Table<AtRiskAlert>
                    aria-label="At-risk alerts"
                    columns={alertColumns}
                    rows={alerts}
                    rowKey={(a) => a.id}
                    stickyHeader
                    responsive
                    empty={
                      <Banner tone="success">
                        No active alerts. Cohort is on track.
                      </Banner>
                    }
                  />
                </Card>

                <Card padded="lg" style={{ marginBottom: 18 }}>
                  <h3 style={{ margin: '0 0 12px' }}>Weak topics</h3>
                  <Table
                    aria-label="Weak topics"
                    columns={weakColumns}
                    rows={overview.weak_topics}
                    rowKey={(t) => t.topic}
                    stickyHeader
                    responsive
                    empty={<EmptyState title="No weak topics yet — keep practicing." />}
                  />
                </Card>

                <Suspense fallback={<Skeleton w="100%" h={120} />}>
                  <LeaderboardTile
                    cohortId={cohortId}
                    days={range.kind === 'days' ? range.days : 30}
                  />
                </Suspense>

                <Card padded="lg" style={{ marginTop: 18 }}>
                  <h3 style={{ margin: '0 0 12px' }}>Assignments</h3>
                  <Table<AssignmentStatsRow>
                    aria-label="Assignment stats"
                    columns={assignmentColumns}
                    rows={assignmentStats}
                    rowKey={(s) => s.assignment.id}
                    stickyHeader
                    responsive
                    empty={
                      <EmptyState title="No assignments yet for this cohort." />
                    }
                  />
                </Card>
              </>
            )}
          </>
        )}
      </PageBody>
    </div>
  );
}