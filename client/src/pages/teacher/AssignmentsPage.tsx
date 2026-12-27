import React, { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/context/SessionContext';
import { useCohort } from '@/context/CohortContext';
import { useToast } from '@/components/common/Toaster';
import { Icons } from '@/components/common/Icon';
import { NoClassYet } from '@/components/teacher/CreateClass';
import { CohortPicker } from '@/components/layout/CohortPicker';
import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorCard,
  Field,
  Input,
  Modal,
  PageBody,
  PageHeader,
  Select,
  Table,
  Textarea,
  type TableColumn,
} from '@/components/ui';
import type { Assignment, Difficulty, Resource, PracticeQuestion, StudentCard } from '@shared/types';
import { assignmentsApi, studentsApi } from '@/lib/apiGroups';
import { questionTypeLabel } from '@/lib/labels';

const QUESTION_TYPES = [
  { value: 'sba', label: 'Single best answer' },
  { value: 'true_false', label: 'True / false' },
  { value: 'case_based', label: 'Case-based' },
  { value: 'short_answer', label: 'Short answer' },
] as const;

const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];

/**
 * Phase H — Teacher assignments page.
 *
 * Cohort picker → list of assignments for that cohort. New Assignment
 * button opens a modal-style form. The page shell uses the PageShell +
 * Table primitives; the modal form is migrated to the shared `<Modal>`
 * primitive as part of Phase I.
 */
export function AssignmentsPage() {
  const { cohorts } = useSession();
  const { cohortId } = useCohort();
  const { push } = useToast();
  const [items, setItems] = useState<Assignment[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const refresh = async () => {
    if (!cohortId) return;
    try {
      const list = await assignmentsApi.forCohort(cohortId);
      setItems(list);
    } catch (e: any) {
      setErr(e?.message ?? 'Failed to load assignments');
    }
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cohortId]);

  const [pendingDelete, setPendingDelete] = useState<Assignment | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const confirmDelete = async () => {
    const a = pendingDelete;
    if (!a) return;
    setDeletingId(a.id);
    try {
      await assignmentsApi.remove(a.id);
      push('Assignment deleted', 'success');
      refresh();
    } catch (e: any) {
      push(e?.message ?? 'Delete failed', 'error');
    } finally {
      setDeletingId(null);
      setPendingDelete(null);
    }
  };

  if (cohorts.length === 0) {
    return (
      <div className="teacher-page">
        <PageBody width="wide">
          <PageHeader title="Assignments" />
          <NoClassYet />
        </PageBody>
      </div>
    );
  }

  const columns: TableColumn<Assignment>[] = [
    {
      key: 'title',
      header: 'Title',
      render: (a) => (
        <div>
          <div style={{ fontWeight: 600 }}>{a.title}</div>
          <div className="muted" style={{ fontSize: 13 }}>
            {a.topic}, {a.difficulty}, {questionTypeLabel(a.question_type).toLowerCase()}
            {a.due_at ? `, due ${new Date(a.due_at).toLocaleDateString()}` : ''}
          </div>
        </div>
      ),
      responsiveLabel: 'Title',
    },
    {
      key: 'description',
      header: 'Description',
      render: (a) =>
        a.description ? (
          <span style={{ fontSize: 13 }}>{a.description}</span>
        ) : (
          <span className="muted">—</span>
        ),
      responsiveLabel: 'Description',
    },
    {
      key: 'status',
      header: 'Status',
      render: (a) => (
        <span className={`assignment-status assignment-status--${a.status}`}>
          {a.status}
        </span>
      ),
      responsiveLabel: 'Status',
    },
    {
      key: 'id',
      header: '',
      render: (a) => (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="ghost" size="sm" onClick={() => setPendingDelete(a)}>
            Delete
          </Button>
        </div>
      ),
      responsiveLabel: 'Actions',
    },
  ];

  return (
    <div className="teacher-page">
      <PageBody width="wide">
        <PageHeader
          title="Assignments"
          eyebrow={cohorts.find((c) => c.id === cohortId)?.name}
          right={cohorts.length > 1 ? <CohortPicker /> : undefined}
          actions={
            <Button
              variant="primary"
              onClick={() => setShowForm(true)}
              disabled={!cohortId}
              leftIcon={<Icons.Plus size={14} />}
            >
              New assignment
            </Button>
          }
        />

        {err && <ErrorCard title="Couldn't load assignments" body={err} />}

        <Card padded="lg">
          <Table<Assignment>
            aria-label="Assignments"
            columns={columns}
            rows={items}
            rowKey={(a) => a.id}
            stickyHeader
            responsive
            empty={
              <EmptyState
                icon={<Icons.ClipboardList size={28} />}
                title="No assignments yet"
                body="Give the class a practice question to answer by a date you choose."
                action={
                  <Button
                    variant="primary"
                    leftIcon={<Icons.Plus size={14} />}
                    onClick={() => setShowForm(true)}
                  >
                    New assignment
                  </Button>
                }
              />
            }
          />
        </Card>

        {cohortId && showForm && (
          <AssignmentFormModal
            open={showForm}
            cohortId={cohortId}
            onClose={() => setShowForm(false)}
            onSaved={async () => {
              setShowForm(false);
              await refresh();
            }}
          />
        )}
      </PageBody>
      <ConfirmDialog
        open={!!pendingDelete}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title="Delete assignment?"
        body={
          pendingDelete
            ? `This will permanently delete "${pendingDelete.title}". This cannot be undone.`
            : ''
        }
        tone="danger"
        confirmLabel="Delete"
        busy={deletingId === pendingDelete?.id}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// AssignmentFormModal — Phase I.3: migrated to the shared `<Modal>` primitive.
// Focus trap, ESC, click-outside, and aria-modal are handled centrally.
// ---------------------------------------------------------------------------

function AssignmentFormModal({
  open,
  cohortId,
  onClose,
  onSaved,
}: {
  open: boolean;
  cohortId: string;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const { push } = useToast();
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [questionType, setQuestionType] = useState<typeof QUESTION_TYPES[number]['value']>('sba');
  const [dueAt, setDueAt] = useState('');
  const [targetKind, setTargetKind] = useState<'cohort' | 'individual'>('cohort');
  // Phase 7 — assignment generation source.
  const [generatorMode, setGeneratorMode] = useState<'ai_generated' | 'mapped_exam'>('ai_generated');
  const [resourceIds, setResourceIds] = useState<string[]>([]);
  const [examQuestionId, setExamQuestionId] = useState<string>('');
  const [resources, setResources] = useState<Resource[]>([]);
  const [examQuestions, setExamQuestions] = useState<PracticeQuestion[]>([]);
  const [saving, setSaving] = useState(false);
  const [students, setStudents] = useState<StudentCard[] | null>(null);
  const [studentsFailed, setStudentsFailed] = useState(false);
  const [studentsTry, setStudentsTry] = useState(0);
  const [studentIds, setStudentIds] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    setStudentIds([]);
    setSaving(false);
  }, [open, cohortId]);

  // An empty list means nobody joined. Loading and failing are kept apart from it.
  useEffect(() => {
    if (!open) return;
    let live = true;
    setStudents(null);
    setStudentsFailed(false);
    studentsApi
      .cards()
      .then((all) => live && setStudents(all.filter((s) => s.cohort_id === cohortId)))
      .catch(() => live && setStudentsFailed(true));
    return () => {
      live = false;
    };
  }, [open, cohortId, studentsTry]);

  // Phase 7 — load resources + exam pool once on mount.
  useEffect(() => {
    (async () => {
      try {
        const [r, e] = await Promise.all([
          api.listResources(),
          api.listPoolQuestions({ pool: 'exam' }).catch(() => [] as PracticeQuestion[]),
        ]);
        setResources(r);
        setExamQuestions(e);
      } catch {
        // Non-fatal — chips remain empty.
      }
    })();
  }, []);

  const readyResources = resources.filter((r) => r.status === 'ready');

  const toggleResource = (id: string) => {
    setResourceIds((curr) =>
      curr.includes(id) ? curr.filter((x) => x !== id) : [...curr, id]
    );
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !topic.trim()) {
      push('Title and topic are required', 'error');
      return;
    }
    if (generatorMode === 'ai_generated' && resourceIds.length === 0) {
      push('Select at least one resource for AI generation', 'error');
      return;
    }
    if (targetKind === 'individual' && studentIds.length === 0) {
      push('Choose at least one student', 'error');
      return;
    }
    if (generatorMode === 'mapped_exam' && !examQuestionId) {
      push('Pick an exam question to map', 'error');
      return;
    }
    setSaving(true);
    try {
      const created = await assignmentsApi.create({
        cohort_id: cohortId,
        title: title.trim(),
        topic: topic.trim(),
        difficulty,
        question_type: questionType,
        target_kind: targetKind,
        student_ids: targetKind === 'individual' ? studentIds : undefined,
        due_at: dueAt ? new Date(dueAt).toISOString() : null,
        status: 'active',
        // Phase 7 fields — assignment generation source.
        resource_ids: generatorMode === 'ai_generated' ? resourceIds : [],
        generator_mode: generatorMode,
        exam_question_id: generatorMode === 'mapped_exam' ? examQuestionId : null,
      });
      await onSaved();
      // Phase 7 — the server kicks off async generation for ai_generated;
      // surface a toast so the teacher knows the question isn't ready yet.
      if (created.generator_mode === 'ai_generated' && !created.practice_question_id) {
        push('Assignment created. Question generating…', 'info');
      } else {
        push('Assignment created', 'success');
      }
    } catch (e: any) {
      push(e?.message ?? 'Create failed', 'error');
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New assignment"
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={onSubmit}
            disabled={saving}
            loading={saving}
          >
            Create
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Field label="Title" required>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </Field>
        <Field label="Topic" required>
          <Input
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            required
          />
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          <Field label="Difficulty">
            <Select
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value as Difficulty)}
            >
              {DIFFICULTIES.map((d) => (
                <option key={d} value={d}>{d[0].toUpperCase() + d.slice(1)}</option>
              ))}
            </Select>
          </Field>
          <Field label="Question type">
            <Select
              value={questionType}
              onChange={(e) => setQuestionType(e.target.value as typeof questionType)}
            >
              {QUESTION_TYPES.map((q) => (
                <option key={q.value} value={q.value}>{q.label}</option>
              ))}
            </Select>
          </Field>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          <Field label="Due date (optional)">
            <Input
              type="datetime-local"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
            />
          </Field>
          <Field label="For">
            <Select
              value={targetKind}
              onChange={(e) => setTargetKind(e.target.value as 'cohort' | 'individual')}
            >
              <option value="cohort">Whole class</option>
              <option value="individual">Specific students</option>
            </Select>
          </Field>
        </div>

        {targetKind === 'individual' && (
          <fieldset className="pick-list">
            <legend>Students</legend>
            {studentsFailed ? (
              <p className="muted" role="alert">
                Could not load your students.{' '}
                <Button type="button" size="sm" variant="ghost" onClick={() => setStudentsTry((n) => n + 1)}>
                  Try again
                </Button>
              </p>
            ) : students === null ? (
              <p className="muted" role="status">Loading your students…</p>
            ) : (
              students.length === 0 && <p className="muted">Nobody has joined this class yet.</p>
            )}
            {students?.map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={studentIds.includes(s.id)}
                  onChange={() =>
                    setStudentIds((ids) =>
                      ids.includes(s.id) ? ids.filter((x) => x !== s.id) : [...ids, s.id]
                    )
                  }
                />
                {s.name}
              </label>
            ))}
          </fieldset>
        )}

        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
            Source
          </legend>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <input
              type="radio"
              name="generator_mode"
              value="ai_generated"
              checked={generatorMode === 'ai_generated'}
              onChange={() => setGeneratorMode('ai_generated')}
            />
            <span>Written by the AI from your resources</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 0 }}>
            <input
              type="radio"
              name="generator_mode"
              value="mapped_exam"
              checked={generatorMode === 'mapped_exam'}
              onChange={() => setGeneratorMode('mapped_exam')}
            />
            <span>From your exam questions</span>
          </label>
        </fieldset>

        {generatorMode === 'ai_generated' && (
          <Field label={`Resources (${resourceIds.length} selected)`}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 160, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 8 }}>
              {readyResources.length === 0 && (
                <p className="muted" style={{ margin: 4 }}>The AI writes the question from a document. <a href="#/resources">Add one in Resources</a> first.</p>
              )}
              {readyResources.map((r) => {
                const active = resourceIds.includes(r.id);
                return (
                  <button
                    type="button"
                    key={r.id}
                    onClick={() => toggleResource(r.id)}
                    aria-pressed={active}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 'var(--radius-pill)',
                      border: '1px solid var(--border)',
                      background: active
                        ? 'color-mix(in srgb, var(--accent) 20%, transparent)'
                        : 'var(--surface)',
                      color: active ? 'var(--accent)' : 'var(--text-primary)',
                      cursor: 'pointer',
                      font: 'inherit',
                      fontSize: 13,
                    }}
                  >
                    {r.name || 'Resource'}
                  </button>
                );
              })}
            </div>
          </Field>
        )}

        {generatorMode === 'mapped_exam' && (
          <Field label="Exam question">
            <Select
              value={examQuestionId}
              onChange={(e) => setExamQuestionId(e.target.value)}
            >
              <option value="">Pick a question…</option>
              {examQuestions.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.topic}, {q.difficulty}, {questionTypeLabel(q.question_type).toLowerCase()}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Modal>
  );
}