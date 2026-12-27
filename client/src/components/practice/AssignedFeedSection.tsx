import React, { useEffect, useState } from 'react';
import { assignmentsApi } from '@/lib/apiGroups';
import { Icons } from '@/components/common/Icon';
import { useToast } from '@/components/common/Toaster';
import type { AssignedFeedItem } from '@shared/types';

/**
 * Phase 7 — Student Assigned feed (Practice → Assigned tab).
 *
 * Calls `GET /api/assignments/feed` and renders one card per item with:
 *   - title · teacher_name · cohort_name · topic · question_type · difficulty · due_at
 *   - status badge (closed / completed / overdue / due-today / due-soon / assigned)
 *   - progress strip: "Not started" / "Score: X% · Y attempts" / "Best: X% · Y attempts"
 *   - Open button → emits `trustcal:practice-seed` so the existing PracticePage
 *     loads the underlying practice_questions row (same hook the old AssignedSection used).
 */
export function AssignedFeedSection() {
  const [items, setItems] = useState<AssignedFeedItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();

  useEffect(() => {
    let cancelled = false;
    assignmentsApi
      .feed()
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch((e: any) => {
        if (!cancelled) setErr(e?.message ?? 'Failed to load assigned items');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (err) {
    return (
      <section className="card" style={{ padding: 16 }}>
        <p className="muted">Could not load assignments: {err}</p>
      </section>
    );
  }
  if (items === null) {
    return (
      <section className="card" style={{ padding: 16 }}>
        <p className="muted">Loading assignments…</p>
      </section>
    );
  }
  if (items.length === 0) {
    return (
      <section className="card" style={{ padding: 16 }}>
        <h3 style={{ marginTop: 0 }}>
          <Icons.ClipboardList size={16} /> Assigned to you
        </h3>
        <p className="muted">No assignments yet. New work from your teacher will appear here.</p>
      </section>
    );
  }

  return (
    <section className="card" style={{ padding: 16 }}>
      <h3 style={{ marginTop: 0 }}>
        <Icons.ClipboardList size={16} /> Assigned to you
      </h3>
      <ul className="card-grid assignment-feed-list">
        {items.map((it) => (
          <AssignedFeedCard key={it.assignment.id} item={it} onOpenError={() => {
            toast.push('Question not ready yet', 'error');
          }} />
        ))}
      </ul>
    </section>
  );
}

function AssignedFeedCard({
  item,
  onOpenError,
}: {
  item: AssignedFeedItem;
  onOpenError: () => void;
}) {
  const { assignment, teacher_name, cohort_name, progress, badge } = item;
  const pqId = assignment.practice_question_id;
  const canOpen = Boolean(pqId);

  // Written answers are never graded, so they have no score. That is not 0%.
  const score = progress?.best_score ?? progress?.score ?? null;

  const progressText = !progress
    ? 'Not started'
    : progress.attempt_count === 0
      ? 'Not started'
      : score === null
        ? `Answered, not graded · ${progress.attempt_count} attempt${progress.attempt_count === 1 ? '' : 's'}`
      : progress.completed_at
        ? `Score ${Math.round((progress.score ?? 0) * 100)}% · ${progress.attempt_count} attempt${progress.attempt_count === 1 ? '' : 's'}`
        : `Best ${Math.round((progress.best_score ?? 0) * 100)}% · ${progress.attempt_count} attempt${progress.attempt_count === 1 ? '' : 's'}`;

  const dueLabel = assignment.due_at
    ? new Date(assignment.due_at).toLocaleDateString()
    : null;

  const onOpen = () => {
    if (!canOpen) {
      onOpenError();
      return;
    }
    window.location.hash = `#/practice/${pqId}`;
  };

  return (
    <li className="card assignment-card">
      <header className="assignment-card-header">
        <div>
          <h4 style={{ margin: 0 }}>{assignment.title}</h4>
          <div className="muted assignment-card-meta">
            {teacher_name} · {cohort_name}
          </div>
        </div>
        <span className={`assignment-badge assignment-badge--${badge}`}>{badgeLabel(badge)}</span>
      </header>
      <div className="assignment-card-meta subtle">
        {assignment.topic} · {assignment.question_type} · {assignment.difficulty}
        {dueLabel ? ` · due ${dueLabel}` : ''}
      </div>
      {assignment.description && <p>{assignment.description}</p>}
      <div className="assignment-progress" aria-label={progressText}>
        <div className="assignment-progress-text">{progressText}</div>
        {progress && progress.attempt_count > 0 && score !== null && (
          <div
            className="assignment-progress-bar"
            style={{
              width: `${Math.round(score * 100)}%`,
            }}
          />
        )}
      </div>
      <button className="btn" onClick={onOpen} disabled={!canOpen}>
        {canOpen ? 'Open' : 'Generating…'}
      </button>
    </li>
  );
}

function badgeLabel(b: AssignedFeedItem['badge']): string {
  switch (b) {
    case 'closed': return 'Closed';
    case 'completed': return 'Completed';
    case 'overdue': return 'Overdue';
    case 'due-today': return 'Due today';
    case 'due-soon': return 'Due soon';
    case 'assigned': return 'Assigned';
  }
}