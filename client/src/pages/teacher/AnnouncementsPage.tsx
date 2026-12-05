import React, { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/context/SessionContext';
import { useCohort } from '@/context/CohortContext';
import { useToast } from '@/components/common/Toaster';
import { Icons } from '@/components/common/Icon';
import { CohortPicker } from '@/components/layout/CohortPicker';
import {
  Button,
  Card,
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
import type { Announcement } from '@shared/types';

/**
 * Phase H — Teacher announcements page.
 *
 * Cohort picker + announcement list rendered as a Table primitive + a
 * New announcement modal form. Page shell uses PageShell + Table; the
 * modal form is migrated to the shared `<Modal>` primitive in Phase I.
 */
export function AnnouncementsPage() {
  const { cohorts } = useSession();
  const { cohortId } = useCohort();
  const { push } = useToast();
  const [items, setItems] = useState<Announcement[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const refresh = async () => {
    if (!cohortId) return;
    try {
      const list = await api.announcements.list();
      setItems(list.filter((a) => a.cohort_id === cohortId));
    } catch (e: any) {
      setErr(e?.message ?? 'Failed to load announcements');
    }
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cohortId]);

  if (cohorts.length === 0) {
    return (
      <div className="teacher-page">
        <PageBody width="wide">
          <PageHeader title="Announcements" />
          <Card padded="lg">
            <EmptyState
              title="No cohorts yet"
              body="Ask an admin to add you to a cohort."
            />
          </Card>
        </PageBody>
      </div>
    );
  }

  const columns: TableColumn<Announcement>[] = [
    {
      key: 'title',
      header: 'Title',
      render: (a) => <div style={{ fontWeight: 600 }}>{a.title}</div>,
      responsiveLabel: 'Title',
    },
    {
      key: 'body',
      header: 'Body',
      render: (a) => (
        <span style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{a.body}</span>
      ),
      responsiveLabel: 'Body',
    },
    {
      key: 'created_at',
      header: 'Posted',
      render: (a) => new Date(a.created_at).toLocaleString(),
      responsiveLabel: 'Posted',
    },
  ];

  return (
    <div className="teacher-page">
      <PageBody width="wide">
        <PageHeader
          title="Announcements"
          eyebrow={cohorts.find((c) => c.id === cohortId)?.name}
          right={<CohortPicker />}
          actions={
            <Button
              variant="primary"
              onClick={() => setShowForm(true)}
              disabled={!cohortId}
              leftIcon={<Icons.Plus size={14} />}
            >
              New announcement
            </Button>
          }
        />

        {err && <ErrorCard title="Couldn't load announcements" body={err} />}

        <Card padded="lg">
          <Table<Announcement>
            aria-label="Announcements"
            columns={columns}
            rows={items}
            rowKey={(a) => a.id}
            stickyHeader
            responsive
            empty={
              <EmptyState
                icon={<Icons.Megaphone size={28} />}
                title="No announcements yet"
                body="Post one to share updates with the cohort."
                action={
                  <Button
                    variant="primary"
                    leftIcon={<Icons.Plus size={14} />}
                    onClick={() => setShowForm(true)}
                  >
                    New announcement
                  </Button>
                }
              />
            }
          />
        </Card>

        {cohortId && (
          <AnnouncementFormModal
            open={showForm}
            cohortId={cohortId}
            onClose={() => setShowForm(false)}
            onSaved={async () => {
              setShowForm(false);
              push('Announcement posted', 'success');
              await refresh();
            }}
          />
        )}
      </PageBody>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AnnouncementFormModal — Phase I.3: migrated to the shared `<Modal>` primitive.
// ---------------------------------------------------------------------------

function AnnouncementFormModal({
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
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) {
      push('Title and body are required', 'error');
      return;
    }
    setSaving(true);
    try {
      await api.announcements.create({
        cohort_id: cohortId,
        title: title.trim(),
        body: body.trim(),
      });
      await onSaved();
    } catch (e: any) {
      push(e?.message ?? 'Create failed', 'error');
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New announcement"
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
            Post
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
        <Field label="Body" required>
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={6}
            required
          />
        </Field>
      </div>
    </Modal>
  );
}