import React, { useEffect, useState } from 'react';
import { useSession } from '@/context/SessionContext';
import { useCohort } from '@/context/CohortContext';
import { CohortPicker } from '@/components/layout/CohortPicker';
import { NoClassYet } from '@/components/teacher/CreateClass';
import { JoinCode } from '@/components/teacher/JoinCode';
import './dashboard.css';
import { Icons } from '@/components/common/Icon';
import {
  Card,
  EmptyState,
  ErrorCard,
  PageBody,
  PageHeader,
  Skeleton,
} from '@/components/ui';
import type { StudentCard } from '@shared/types';
import { studentsApi } from '@/lib/apiGroups';

/** Everyone in the selected class, and the code that brings more in. */
export function StudentsPage() {
  const { cohorts } = useSession();
  const { cohortId } = useCohort();
  const [all, setAll] = useState<StudentCard[]>([]);
  const cards = all.filter((s) => s.cohort_id === cohortId);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await studentsApi.cards();
        if (!cancelled) setAll(list);
      } catch (e: any) {
        if (!cancelled) setErr(e?.message ?? 'Failed to load students');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="teacher-page">
      <PageBody width="wide">
        <PageHeader
          title="Students"
          eyebrow={
            loading || err ? undefined : `${cards.length} ${cards.length === 1 ? 'student' : 'students'}`
          }
          right={cohorts.length > 1 ? <CohortPicker /> : undefined}
        />

        {loading && (
          <Card padded="lg">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Skeleton w="60%" h={14} />
              <Skeleton w="100%" h={72} />
              <Skeleton w="92%" h={72} />
            </div>
          </Card>
        )}

        {err && <ErrorCard title="Couldn't load students" body={err} />}

        {cohorts.length === 0 && <NoClassYet />}

        {cohortId && !loading && !err && (
          <Card padded="lg" className="invite-card">
            <div>
              <h2>Invite students</h2>
              <p>
                They sign up as a student, then enter this code on their home page.
              </p>
            </div>
            <JoinCode cohortId={cohortId} />
          </Card>
        )}

        {cohortId && !loading && !err && cards.length === 0 && (
          <Card padded="lg">
            <EmptyState
              icon={<Icons.Users size={28} />}
              title="No students yet"
              body="Students appear here as soon as they join with the code."
            />
          </Card>
        )}

        {!loading && !err && cards.length > 0 && (
          <div className="card-grid">
            {cards.map((s) => (
              <button
                key={s.id}
                className="student-card"
                onClick={() => (window.location.hash = `#/teacher/student/${s.id}`)}
                aria-label={`Open ${s.name}`}
              >
                <div className="student-card-header">
                  <div className="student-avatar" aria-hidden>{initials(s.name)}</div>
                  <div>
                    <div className="student-name">{s.name}</div>
                    <div className="student-email muted">{s.email}</div>
                  </div>
                  {s.at_risk && (
                    <span className="at-risk-pill" title="At risk">
                      <Icons.AlertOctagon size={12} /> at risk
                    </span>
                  )}
                </div>
                <dl className="student-stats">
                  <div>
                    <dt>Attempts</dt>
                    <dd>{s.total_attempts}</dd>
                  </div>
                  <div>
                    <dt>Accuracy</dt>
                    <dd>{s.accuracy !== null ? `${Math.round(s.accuracy * 100)}%` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Streak</dt>
                    <dd>
                      {s.streak_days} {s.streak_days === 1 ? 'day' : 'days'}
                    </dd>
                  </div>
                  <div>
                    <dt>AI share</dt>
                    <dd>{s.ai_share !== null ? `${Math.round(s.ai_share * 100)}%` : '—'}</dd>
                  </div>
                </dl>
              </button>
            ))}
          </div>
        )}
      </PageBody>
    </div>
  );
}

function initials(name: string): string {
  const parts = name.match(/[\p{L}\p{N}]+/gu)?.slice(0, 2) ?? [];
  return parts.map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}