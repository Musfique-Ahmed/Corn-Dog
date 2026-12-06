import React, { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useToast } from '@/components/common/Toaster';
import { Icons } from '@/components/common/Icon';
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorCard,
  Field,
  PageBody,
  PageHeader,
  Tabs,
  Textarea,
} from '@/components/ui';
import type { PerformanceSnapshot, TeacherNote, User } from '@shared/types';
import { studentsApi, notesApi, reportsApi } from '@/lib/apiGroups';

interface Props {
  studentId: string;
}

interface LearningBalance {
  ai_share: number;
  ai_messages: number;
  practice_attempts: number;
  source_verifications: number;
  interpretation: string;
  range: { kind: 'days'; days: number };
}

type Tab = 'performance' | 'balance' | 'notes';

const TAB_ITEMS: { value: Tab; label: string }[] = [
  { value: 'performance', label: 'Performance' },
  { value: 'balance', label: 'Learning balance' },
];

/**
 * Phase H — Per-student detail. Reuses the same shape as the student
 * performance view (Phase 5) — teacher can also peek at AI share and
 * the teacher's own private notes.
 *
 * Migrated to PageShell + Tabs + Card + EmptyState + ErrorCard +
 * Field/Textarea primitives. The Notes tab is appended inline because
 * its count is dynamic.
 */
export function StudentDetailPage({ studentId }: Props) {
  const { push } = useToast();
  const [student, setStudent] = useState<User | null>(null);
  const [snapshot, setSnapshot] = useState<PerformanceSnapshot | null>(null);
  const [balance, setBalance] = useState<LearningBalance | null>(null);
  const [notes, setNotes] = useState<TeacherNote[]>([]);
  const [tab, setTab] = useState<Tab>('performance');
  const [err, setErr] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [posting, setPosting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [s, snap, lb, ns] = await Promise.all([
          studentsApi.get(studentId),
          studentsApi.performance(studentId, 30),
          studentsApi.learningBalance(studentId, 30),
          studentsApi.notes(studentId),
        ]);
        if (cancelled) return;
        setStudent(s);
        setSnapshot(snap);
        setBalance(lb);
        setNotes(ns);
      } catch (e: any) {
        if (!cancelled) setErr(e?.message ?? 'Failed to load student');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [studentId]);

  const addNote = async () => {
    if (!noteDraft.trim()) return;
    setPosting(true);
    try {
      const n = await notesApi.create({ student_id: studentId, body: noteDraft.trim() });
      setNotes((curr) => [n, ...curr]);
      setNoteDraft('');
      push('Note added', 'success');
    } catch (e: any) {
      push(e?.message ?? 'Failed to add note', 'error');
    } finally {
      setPosting(false);
    }
  };

  const [pendingDeleteNoteId, setPendingDeleteNoteId] = useState<string | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  const confirmRemoveNote = async () => {
    const id = pendingDeleteNoteId;
    if (!id) return;
    setDeletingNoteId(id);
    try {
      await notesApi.remove(id);
      setNotes((curr) => curr.filter((n) => n.id !== id));
      push('Note deleted', 'success');
    } catch (e: any) {
      push(e?.message ?? 'Failed to delete note', 'error');
    } finally {
      setDeletingNoteId(null);
      setPendingDeleteNoteId(null);
    }
  };

  const items = [
    ...TAB_ITEMS,
    { value: 'notes' as const, label: `Notes (${notes.length})` },
  ];

  return (
    <div className="teacher-page">
      <PageBody width="wide">
        <PageHeader
          title={student?.name ?? 'Student'}
          eyebrow={student?.email}
          breadcrumbs={
            <a
              href="#/teacher/students"
              style={{
                fontSize: 13,
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
              aria-label="Back to students"
            >
              <Icons.ArrowLeft size={14} /> Back to students
            </a>
          }
          actions={
            student ? (
              <a
                className="btn"
                href={reportsApi.studentPdfUrl(student.id)}
                target="_blank"
                rel="noreferrer"
              >
                <Icons.FileDown size={14} /> Student PDF
              </a>
            ) : undefined
          }
        />

        {err && <ErrorCard title="Couldn't load student" body={err} />}

        {!err && !student && (
          <Card padded="lg">
            <span className="spinner" /> Loading student…
          </Card>
        )}

        {student && snapshot && (
          <>
            <Tabs<typeof items[number]['value']>
              value={tab}
              onChange={setTab}
              items={items}
              aria-label="Student detail tabs"
            />

            {tab === 'performance' && (
              <Card padded="lg" style={{ marginTop: 14 }}>
                <div className="stat-grid">
                  <div className="stat">
                    <div className="label">Attempts</div>
                    <div className="value">{snapshot.total_attempts}</div>
                  </div>
                  <div className="stat">
                    <div className="label">Graded</div>
                    <div className="value">{snapshot.total_graded_attempts}</div>
                  </div>
                  <div className="stat">
                    <div className="label">Streak</div>
                    <div className="value">{snapshot.streak_days}d</div>
                  </div>
                  <div className="stat">
                    <div className="label">Weak topics</div>
                    <div className="value">{snapshot.weak_topics.length}</div>
                  </div>
                </div>

                <h3 style={{ marginTop: 18 }}>Accuracy by question type</h3>
                {snapshot.accuracy_by_type.length === 0 ? (
                  <EmptyState title="No attempts in this range." />
                ) : (
                  <table className="teacher-table">
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Attempts</th>
                        <th>Accuracy</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.accuracy_by_type.map((row) => (
                        <tr key={row.question_type}>
                          <td>{row.question_type}</td>
                          <td>{row.attempts}</td>
                          <td>
                            {row.accuracy !== null
                              ? `${Math.round(row.accuracy * 100)}%`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                <h3 style={{ marginTop: 18 }}>Weak topics</h3>
                {snapshot.weak_topics.length === 0 ? (
                  <EmptyState title="No weak topics detected." />
                ) : (
                  <ul>
                    {snapshot.weak_topics.map((w) => (
                      <li key={w.topic}>
                        {w.topic} · {w.attempts} attempts ·{' '}
                        {w.accuracy !== null
                          ? `${Math.round(w.accuracy * 100)}%`
                          : '—'}
                      </li>
                    ))}
                  </ul>
                )}

                {snapshot.advice.length > 0 && (
                  <>
                    <h3 style={{ marginTop: 18 }}>Advice</h3>
                    <ul>
                      {snapshot.advice.map((a, i) => (
                        <li key={i}>{a.text}</li>
                      ))}
                    </ul>
                  </>
                )}
              </Card>
            )}

            {tab === 'balance' && balance && (
              <Card padded="lg" style={{ marginTop: 14 }}>
                <div className="stat-grid">
                  <div className="stat">
                    <div className="label">AI share</div>
                    <div className="value">{Math.round(balance.ai_share * 100)}%</div>
                  </div>
                  <div className="stat">
                    <div className="label">AI messages</div>
                    <div className="value">{balance.ai_messages}</div>
                  </div>
                  <div className="stat">
                    <div className="label">Practice attempts</div>
                    <div className="value">{balance.practice_attempts}</div>
                  </div>
                  <div className="stat">
                    <div className="label">Source verifications</div>
                    <div className="value">{balance.source_verifications}</div>
                  </div>
                </div>
                <p className="muted" style={{ marginTop: 12 }}>
                  {balance.interpretation}
                </p>
              </Card>
            )}

            {tab === 'notes' && (
              <Card padded="lg" style={{ marginTop: 14 }}>
                <h3 style={{ marginTop: 0 }}>Private notes</h3>
                <div className="note-composer">
                  <Field label="Write a note">
                    <Textarea
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="Write a note about this student…"
                      rows={3}
                    />
                  </Field>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <Button
                      variant="primary"
                      onClick={addNote}
                      disabled={posting || !noteDraft.trim()}
                      loading={posting}
                    >
                      Add note
                    </Button>
                  </div>
                </div>
                {notes.length === 0 ? (
                  <EmptyState title="No notes yet." />
                ) : (
                  <ul className="note-list">
                    {notes.map((n) => (
                      <li key={n.id} className="note-item">
                        <div className="note-meta muted">
                          {new Date(n.created_at).toLocaleString()}
                        </div>
                        <div className="note-body">{n.body}</div>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setPendingDeleteNoteId(n.id)}
                        >
                          Delete
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}
          </>
        )}
      </PageBody>
      <ConfirmDialog
        open={!!pendingDeleteNoteId}
        onClose={() => setPendingDeleteNoteId(null)}
        onConfirm={confirmRemoveNote}
        title="Delete note?"
        body="This will permanently delete the note. This cannot be undone."
        tone="danger"
        confirmLabel="Delete"
        busy={deletingNoteId === pendingDeleteNoteId}
      />
    </div>
  );
}