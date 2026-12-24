import React, { useEffect, useMemo, useState } from 'react';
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
  Modal,
  PageBody,
  PageHeader,
  Select,
  Table,
  Textarea,
  type TableColumn,
} from '@/components/ui';
import type { StudentCard, TeacherNote } from '@shared/types';
import { notesApi, studentsApi } from '@/lib/apiGroups';

/**
 * Phase H — Teacher's private notes.
 *
 * Lists every note authored by the current teacher, with a student filter.
 * "New note" button opens a modal-style form (student dropdown + body).
 * Notes are NEVER visible to students or to other teachers.
 *
 * Page shell uses PageShell + Table primitive; the modal form is migrated
 * to the shared `<Modal>` primitive in Phase I.
 */
export function NotesPage() {
  const { push } = useToast();
  const [notes, setNotes] = useState<TeacherNote[]>([]);
  const [students, setStudents] = useState<StudentCard[]>([]);
  const [studentFilter, setStudentFilter] = useState<string>('');
  const [showForm, setShowForm] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const list = await notesApi.list();
      setNotes(list);
    } catch (e: any) {
      setErr(e?.message ?? 'Failed to load notes');
    }
  };

  useEffect(() => {
    refresh();
    studentsApi
      .cards()
      .then(setStudents)
      .catch(() => {
        /* leave empty */
      });
  }, []);

  const filtered = useMemo(
    () => (studentFilter ? notes.filter((n) => n.student_id === studentFilter) : notes),
    [notes, studentFilter]
  );

  const studentById = (id: string) => students.find((s) => s.id === id);

  const [pendingDelete, setPendingDelete] = useState<TeacherNote | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const confirmDelete = async () => {
    const n = pendingDelete;
    if (!n) return;
    setDeletingId(n.id);
    try {
      await notesApi.remove(n.id);
      push('Note deleted', 'success');
      refresh();
    } catch (e: any) {
      push(e?.message ?? 'Delete failed', 'error');
    } finally {
      setDeletingId(null);
      setPendingDelete(null);
    }
  };

  const columns: TableColumn<TeacherNote>[] = [
    {
      key: 'student_id',
      header: 'Student',
      render: (n) => (
        <span style={{ fontWeight: 600 }}>
          {studentById(n.student_id)?.name ?? n.student_id}
        </span>
      ),
      responsiveLabel: 'Student',
    },
    {
      key: 'body',
      header: 'Note',
      render: (n) => (
        <span style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{n.body}</span>
      ),
      responsiveLabel: 'Note',
    },
    {
      key: 'created_at',
      header: 'Posted',
      render: (n) => new Date(n.created_at).toLocaleString(),
      responsiveLabel: 'Posted',
    },
    {
      key: 'id',
      header: '',
      render: (n) => (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="ghost" size="sm" onClick={() => setPendingDelete(n)}>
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
          title="Private notes"
          eyebrow="Only you can read these"
          actions={
            <Button
              variant="primary"
              onClick={() => setShowForm(true)}
              leftIcon={<Icons.Plus size={14} />}
            >
              New note
            </Button>
          }
        />

        <Card padded="md" style={{ marginBottom: 18 }}>
          <Field label="Filter by student">
            <Select
              value={studentFilter}
              onChange={(e) => setStudentFilter(e.target.value)}
            >
              <option value="">All students</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        </Card>

        {err && <ErrorCard title="Couldn't load notes" body={err} />}

        <Card padded="lg">
          <Table<TeacherNote>
            aria-label="Private notes"
            columns={columns}
            rows={filtered}
            rowKey={(n) => n.id}
            stickyHeader
            responsive
            empty={
              <EmptyState
                icon={<Icons.NotePencil size={28} />}
                title="No notes yet"
                body="Keep track of a conversation or something to follow up. Students never see notes."
                action={
                  <Button
                    variant="primary"
                    leftIcon={<Icons.Plus size={14} />}
                    onClick={() => setShowForm(true)}
                  >
                    New note
                  </Button>
                }
              />
            }
          />
        </Card>

        {showForm && (
        <NoteFormModal
          open={showForm}
          students={students}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            push('Note added', 'success');
            await refresh();
          }}
        />
        )}
      </PageBody>
      <ConfirmDialog
        open={!!pendingDelete}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title="Delete note?"
        body="This will permanently delete the note. This cannot be undone."
        tone="danger"
        confirmLabel="Delete"
        busy={deletingId === pendingDelete?.id}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// NoteFormModal — Phase I.3: migrated to the shared `<Modal>` primitive.
// ---------------------------------------------------------------------------

function NoteFormModal({
  open,
  students,
  onClose,
  onSaved,
}: {
  open: boolean;
  students: StudentCard[];
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const { push } = useToast();
  const [studentId, setStudentId] = useState<string>(students[0]?.id ?? '');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentId || !body.trim()) {
      push('Student and body are required', 'error');
      return;
    }
    setSaving(true);
    try {
      await notesApi.create({ student_id: studentId, body: body.trim() });
      await onSaved();
    } catch (e: any) {
      push(e?.message ?? 'Save failed', 'error');
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New note"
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
            Save
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Field label="Student" required>
          <Select
            value={studentId}
            onChange={(e) => setStudentId(e.target.value)}
            required
          >
            {students.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </Select>
        </Field>
        <Field label="Note" required>
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={5}
            required
          />
        </Field>
      </div>
    </Modal>
  );
}