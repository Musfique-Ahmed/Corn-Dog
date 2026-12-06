import React, { useEffect, useState } from 'react';
import { api } from '@/lib/api';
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

/**
 * Phase H — Teacher students page.
 *
 * Card grid of `StudentCard[]` (one tile per student) with name, email,
 * accuracy, streak, AI share, and an at-risk badge. Click a tile to navigate
 * to the StudentDetail page.
 *
 * Migrated to PageShell + Card + EmptyState + ErrorCard primitives.
 * The grid layout (`.card-grid` + `.student-card`) is unchanged — it
 * remains the most scannable treatment for a one-row-per-student layout.
 */
export function StudentsPage() {
  const [cards, setCards] = useState<StudentCard[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await studentsApi.cards();
        if (!cancelled) setCards(list);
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
          eyebrow={`${cards.length} total`}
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

        {!loading && !err && cards.length === 0 && (
          <Card padded="lg">
            <EmptyState
              icon={<Icons.Users size={28} />}
              title="No students yet"
              body="Add students to your cohort to see them here."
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
                    <dd>{s.streak_days}d</dd>
                  </div>
                  <div>
                    <dt>AI share</dt>
                    <dd>{s.ai_share !== null ? `${Math.round(s.ai_share * 100)}%` : '—'}</dd>
                  </div>
                </dl>
                <div className="student-cohort muted">{s.cohort_name}</div>
              </button>
            ))}
          </div>
        )}
      </PageBody>
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}