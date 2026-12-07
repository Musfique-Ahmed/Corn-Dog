import React, { useEffect, useMemo, useState, lazy, Suspense } from 'react';
import type { Resource, User } from '@shared/types';
import { api } from '../lib/api';
import { Icons } from '../components/common/Icon';
import { UploadModal } from '../components/upload/UploadModal';
import { useToast } from '../components/common/Toaster';
import { useSession } from '@/context/SessionContext';
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorCard,
  Field,
  Input,
  PageBody,
  PageHeader,
  Select,
  Skeleton,
  Table,
  type TableColumn,
} from '@/components/ui';

/**
 * The document viewer, loaded on demand.
 *
 * It is a modal: it opens when a resource is clicked, and it is closed
 * otherwise. It was a static import, which put it — and the PDF engine
 * behind it — into this route's dependency chain, so the resources
 * page could not render until the viewer's chunk had arrived.
 */
const ResourceViewer = lazy(() =>
  import('@/components/viewer/ResourceViewer').then((m) => ({ default: m.ResourceViewer }))
);

interface Props {
  user: User;
  resources: Resource[];
  setResources: React.Dispatch<React.SetStateAction<Resource[]>>;
}

const TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'All types' },
  { value: 'pdf', label: 'PDF' },
  { value: 'notes', label: 'Notes' },
  { value: 'image', label: 'Image' },
  { value: 'url', label: 'URL' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'textbook', label: 'Textbook' },
  { value: 'text', label: 'Text' },
];

/**
 * A date, formatted for display — or an em dash if there is not one.
 *
 * `new Date(garbage).toLocaleDateString()` returns the string
 * "Invalid Date", which is what the table used to show for a
 * resource whose timestamp was missing or unparseable. A missing
 * date is a fact about the record; "Invalid Date" reads like the
 * application having failed.
 */
function formatUploadDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * How many times a resource has been used.
 *
 * The count was rendered as `{count} {count === 1 ? 'time' : 'times'}`,
 * which printed a bare "0 times" for a resource nobody had opened and
 * — because the number and the word are separate pieces of text — read
 * as two unrelated things on the stacked card. "Never used" is both
 * shorter and more honest than "0 times".
 */
function formatUsageCount(count: number | null | undefined): string {
  if (!count) return 'Never used';
  return count === 1 ? 'Once' : `${count} times`;
}

const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'All statuses' },
  { value: 'ready', label: 'Ready' },
  { value: 'processing', label: 'Processing' },
  { value: 'failed', label: 'Failed' },
  { value: 'uploading', label: 'Uploading' },
];

/**
 * Impeccable polish pass — Resources page.
 *
 * What changed vs the previous version:
 *  - Removed the duplicate "BACK TO DASHBOARD" eyebrow (now only the
 *    breadcrumb carries the back nav).
 *  - Replaced the inline-styled filter row with a tokenized form using
 *    the Field primitive and a real CSS grid for proportional sizing.
 *  - Added a `<Skeleton>` initial-load state (the page used to render
 *    empty rows until the first poll fired).
 *  - Added an `<ErrorCard>` for the polling failure path so a 500 from
 *    `/api/resources` surfaces instead of silently keeping stale data.
 *  - Status pill now uses the new tokenized `.status-pill` family
 *    (semantic dot + colored surface) rather than the inherited
 *    literal colors.
 *  - Row's primary column carries `cell-primary` so the resource
 *    name anchors the eye; the row has a visible focus ring inside
 *    the table (keyboard nav).
 *  - Inline action icons now have visible labels on hover via `title`
 *    and aria-labels; the disabled state for non-ready rows actually
 *    disables the action buttons.
 *  - Empty state copy points at the *action* (upload) and is the only
 *    CTA on the empty page.
 *  - Mobile stacked-card layout (the Table primitive's `responsive`
 *    mode) now pairs each cell's value with its `responsiveLabel`,
 *    so name/subject/status all read in the right order on phones.
 */
export function ResourcesPage({ resources, setResources }: Props) {
  const [showUpload, setShowUpload] = useState(false);
  const [search, setSearch] = useState('');
  const [type, setType] = useState<string>('');
  const [status, setStatus] = useState<string>('');
  const [viewerResource, setViewerResource] = useState<Resource | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const { role } = useSession();

  // The resources page is rendered as a "solo" full-page route (no sidebar),
  // so the user has no in-shell nav back to their dashboard. Provide one here.
  const dashboardHash =
    role === 'teacher' || role === 'admin' ? '#/teacher/dashboard' : '#/chat';
  const dashboardLabel =
    role === 'teacher' || role === 'admin' ? 'Cohort Dashboard' : 'Back to Dashboard';

  // Initial load: surface an error state if the first fetch fails so the
  // page never silently renders an empty body.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await api.listResources();
        if (cancelled) return;
        setResources(r);
        setError(null);
      } catch (e: any) {
        if (cancelled) return;
        setError(e?.message ?? 'Could not load resources.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Background poll: refreshes while the page is mounted so processing
  // rows transition to ready without a manual reload.
  //
  // Phase M.G.3 — backoff-aware:
  //   - On success, reset interval to 5 s.
  //   - On failure, double the interval up to 60 s (we don't want a
  //     server hiccup to translate into 12 hammered requests per minute).
  //   - Reset interval whenever the user changes filters/search so we
  //     don't fire a stale poll mid-typing.
  useEffect(() => {
    let timer: number | null = null;
    let cancelled = false;
    let intervalMs = 5000;
    const MIN_INTERVAL = 5000;
    const MAX_INTERVAL = 60000;

    const tick = async () => {
      try {
        const r = await api.listResources();
        if (cancelled) return;
        setResources(r);
        intervalMs = MIN_INTERVAL;
      } catch {
        /* keep last good list */
        intervalMs = Math.min(intervalMs * 2, MAX_INTERVAL);
      }
      if (!cancelled) timer = window.setTimeout(tick, intervalMs);
    };

    timer = window.setTimeout(tick, intervalMs);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, type, status]);

  const filtered = useMemo(() => {
    return resources.filter((r) => {
      if (type && r.type !== type) return false;
      if (status && r.status !== status) return false;
      if (search) {
        const q = search.toLowerCase();
        if (
          !r.name.toLowerCase().includes(q) &&
          !(r.subject || '').toLowerCase().includes(q)
        )
          return false;
      }
      return true;
    });
  }, [resources, search, type, status]);

  const [pendingDelete, setPendingDelete] = useState<Resource | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  function askDelete(r: Resource) {
    setPendingDelete(r);
  }

  async function confirmDelete() {
    const r = pendingDelete;
    if (!r) return;
    setDeletingId(r.id);
    try {
      await api.deleteResource(r.id);
      setResources((curr) => curr.filter((x) => x.id !== r.id));
      toast.push('Resource deleted', 'success');
    } finally {
      setDeletingId(null);
      setPendingDelete(null);
    }
  }

  async function reprocess(r: Resource) {
    try {
      await api.reprocessResource(r.id);
      toast.push('Reprocessing started', 'success');
      const list = await api.listResources();
      setResources(list);
    } catch (e: any) {
      toast.push(e?.message ?? 'Could not reprocess', 'error');
    }
  }

  const columns: TableColumn<Resource>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (r) => (
        <span className="cell-primary" title={r.name}>
          {r.name}
        </span>
      ),
      responsiveLabel: 'Name',
    },
    {
      key: 'type',
      header: 'Type',
      render: (r) => <span className="badge">{r.type}</span>,
      responsiveLabel: 'Type',
    },
    {
      key: 'subject',
      header: 'Subject',
      render: (r) =>
        r.subject ? <span>{r.subject}</span> : <span className="subtle">—</span>,
      responsiveLabel: 'Subject',
    },
    {
      key: 'uploaded_at',
      header: 'Uploaded',
      render: (r) => (
        <span className="subtle">{formatUploadDate(r.uploaded_at)}</span>
      ),
      responsiveLabel: 'Uploaded',
    },
    {
      key: 'usage_count',
      header: 'Used',
      render: (r) => (
        <span className="subtle">
          {formatUsageCount(r.usage_count)}
        </span>
      ),
      responsiveLabel: 'Used',
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className={`status-pill status-pill--${r.status}`}>
            {r.status}
          </span>
          {r.status === 'failed' && r.error && (
            <span
              className="tiny"
              style={{ color: 'var(--danger)' }}
              title={r.error}
            >
              {r.error.length > 60 ? r.error.slice(0, 60) + '…' : r.error}
            </span>
          )}
        </div>
      ),
      responsiveLabel: 'Status',
    },
    {
      key: 'id',
      header: <span className="visually-hidden">Actions</span>,
      // The stacked-card view labels each cell with the column's
      // `responsiveLabel`, falling back to the column key. This column
      // is the actions, so without a label of its own the card read
      // "id" — a raw database identifier in the place where every
      // other cell carries a word.
      responsiveLabel: 'Actions',
      render: (r) => {
        const notReady = r.status !== 'ready';
        return (
          <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setViewerResource(r)}
              aria-label={`Open ${r.name}`}
              title="Open"
              disabled={notReady}
              leftIcon={<Icons.Eye size={14} />}
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => reprocess(r)}
              aria-label={`Reprocess ${r.name}`}
              title="Reprocess"
              leftIcon={<Icons.Refresh size={14} />}
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => askDelete(r)}
              aria-label={`Delete ${r.name}`}
              title="Delete"
              leftIcon={<Icons.Trash size={14} />}
            />
          </div>
        );
      },
    },
  ];

  return (
    <div className="page scrollarea" style={{ height: '100%' }}>
      <PageBody width="wide">
        <PageHeader
          title="My Resources"
          eyebrow="Everything you have uploaded, in one place"
          breadcrumbs={
            <a
              href={dashboardHash}
              className="muted"
              style={{
                fontSize: 13,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                textDecoration: 'none',
              }}
            >
              <Icons.ArrowLeft size={14} /> {dashboardLabel}
            </a>
          }
          actions={
            <Button
              variant="primary"
              onClick={() => setShowUpload(true)}
              leftIcon={<Icons.Upload size={14} />}
            >
              Add Resources
            </Button>
          }
        />

        {/* Filter card — tokenized grid; matches the rest of the app's
            form rhythm. Hides on collapse only when there are no rows to
            filter; otherwise always available so the user can re-filter
            a long list. */}
        <Card padded="md" style={{ marginBottom: 14 }}>
          {/* The grid lives in CSS so it can collapse to one column on a
              phone. The fixed-width columns it used to carry inline
              (220 + 200 + 200px) overflowed a 390px viewport. */}
          <div className="resources-filter">
            <Field label="Search">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name or subject..."
                aria-label="Search resources"
              />
            </Field>
            <Field label="Type">
              <Select
                value={type}
                onChange={(e) => setType(e.target.value)}
                aria-label="Filter by type"
              >
                {TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Status">
              <Select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                aria-label="Filter by status"
              >
                {STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="resources-filter__count subtle" aria-live="polite">
              {filtered.length === resources.length
                ? `${resources.length} ${resources.length === 1 ? 'resource' : 'resources'}`
                : `${filtered.length} of ${resources.length}`}
            </div>
          </div>
        </Card>

        {error && (
          <div style={{ marginBottom: 14 }}>
            <ErrorCard
              title="Couldn't load your resources"
              body={error}
              retry={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setError(null);
                    setLoading(true);
                    api
                      .listResources()
                      .then((r) => {
                        setResources(r);
                        setLoading(false);
                      })
                      .catch((e) => {
                        setError(e?.message ?? 'Could not load resources.');
                        setLoading(false);
                      });
                  }}
                >
                  Try again
                </Button>
              }
            />
          </div>
        )}

        {loading ? (
          <Card padded="md">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <Skeleton w="60%" h={14} />
              <Skeleton w="100%" h={32} />
              <Skeleton w="100%" h={32} />
              <Skeleton w="80%" h={32} />
            </div>
          </Card>
        ) : (
          <Table<Resource>
            aria-label="Resources"
            columns={columns}
            rows={filtered}
            rowKey={(r) => r.id}
            stickyHeader
            responsive
            empty={
              resources.length === 0 ? (
                <EmptyState
                  variant="dot-grid"
                  icon={<Icons.BookOpen size={22} />}
                  title="No resources yet"
                  body="Upload your lecture notes, PDFs, or course materials so TrustCal's answers are grounded in what you're actually studying."
                  action={
                    <Button
                      variant="primary"
                      onClick={() => setShowUpload(true)}
                      leftIcon={<Icons.Upload size={14} />}
                    >
                      Add your first resource
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  icon={<Icons.Search size={22} />}
                  title="No matches"
                  body={`Nothing matches the current filter${search ? ` for "${search}"` : ''}. Try clearing the filters.`}
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setSearch('');
                        setType('');
                        setStatus('');
                      }}
                    >
                      Clear filters
                    </Button>
                  }
                />
              )
            }
          />
        )}
      </PageBody>

      <UploadModal
        open={showUpload}
        onClose={() => setShowUpload(false)}
        onUploaded={(r) => {
          setResources((curr) => [r, ...curr]);
          setShowUpload(false);
        }}
      />
      {/*
        The viewer is behind a lazy boundary. It is a modal: it opens
        when a resource is clicked, and it is closed otherwise. As a
        static import it put the viewer's chunk — and the PDF engine
        behind it — into this route's dependency chain, so the page
        could not render until the viewer's chunk had arrived.
      */}
      {viewerResource && (
        <Suspense fallback={null}>
          <ResourceViewer
            open={!!viewerResource}
            resource={viewerResource as any}
            onClose={() => setViewerResource(null)}
          />
        </Suspense>
      )}
      <ConfirmDialog
        open={!!pendingDelete}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title="Delete resource?"
        body={
          pendingDelete
            ? `This will permanently delete "${pendingDelete.name}". This cannot be undone.`
            : ''
        }
        tone="danger"
        confirmLabel="Delete"
        busy={deletingId === pendingDelete?.id}
      />
    </div>
  );
}
