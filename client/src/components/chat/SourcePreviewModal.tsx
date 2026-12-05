import React, { useEffect, useMemo, useState } from 'react';
import type { ResourceLocator, SourceAttribution } from '@shared/types';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';
import { useToast } from '../common/Toaster';
import { Button, Modal, Skeleton } from '@/components/ui';

interface ChunkResponse {
  id: string;
  content: string;
  page_number: number | null;
  section: string | null;
  page_label: string | null;
  source_start: number | null;
  source_end: number | null;
  seek_seconds: number | null;
  duration_seconds: number | null;
}

interface Props {
  open: boolean;
  source: SourceAttribution | null;
  onClose: () => void;
  /**
   * Called when the user clicks "Go to Page N" / "Go to MM:SS". The parent
   * (ChatPage) is expected to close this modal and open the Resource Viewer
   * at the given locator.
   */
  onGoToSource?: (locator: ResourceLocator & {
    resourceId: string;
    resourceName: string;
    resourceType: SourceAttribution['resource_type'];
    excerpt: string;
  }) => void;
}

/**
 * Phase I — Migrated to the shared `<Modal>` primitive. Focus trap, ESC,
 * and click-outside are now handled centrally. The "Used in this answer"
 * excerpt + Go-to-source footer are preserved.
 */
export function SourcePreviewModal({ open, source, onClose, onGoToSource }: Props) {
  const [chunk, setChunk] = useState<ChunkResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const toast = useToast();

  useEffect(() => {
    if (!open) return;
    // Guard: parent sometimes passes `source={null as any}` for the brief
    // moment between `setPreviewSource(s)` and the conditional re-render.
    if (!source || !source.resource_id) return;
    let cancelled = false;
    setLoading(true);
    api
      .getChunk(source.resource_id, source.chunk_id)
      .then((c) => {
        if (cancelled) return;
        setChunk(c as ChunkResponse);
        setLoading(false);
        // analytics: source opened — the actual interaction that lands here
        api.trackEvent('source_opened', {
          resource_id: source.resource_id,
          chunk_id: source.chunk_id,
          resource_type: source.resource_type,
        });
      })
      .catch(() => {
        if (cancelled) return;
        toast.push('Could not load source preview', 'error');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, source?.resource_id, source?.chunk_id]);

  const locator = useMemo(
    () => (source ? deriveLocator(source, chunk) : null),
    [source, chunk]
  );
  const goLabel = source ? locatorLabel(locator, source.resource_type) : null;
  const canGo = locator != null && !!source;

  const titleNode = source ? (
    <>
      <div style={{ fontWeight: 700 }}>{source.resource_name}</div>
      <div className="subtle" style={{ fontSize: 13, marginTop: 2 }}>
        {source.resource_type}
        {locator?.pageLabel
          ? ` · ${locator.pageLabel}`
          : locator?.pageNumber
          ? ` · Page ${locator.pageNumber}`
          : source.page_number
          ? ` · Page ${source.page_number}`
          : ''}
        {locator?.seekSeconds != null ? ` · ${formatTime(locator.seekSeconds)}` : ''}
        {source.section ? ` · ${source.section}` : ''}
      </div>
    </>
  ) : (
    <div style={{ fontWeight: 700 }}>Source</div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={titleNode}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="primary"
            disabled={!canGo || !onGoToSource || !source}
            leftIcon={<Icons.Eye size={14} />}
            onClick={() => {
              if (!locator || !onGoToSource || !source) return;
              onGoToSource({
                resourceId: source.resource_id,
                resourceName: source.resource_name,
                resourceType: source.resource_type,
                excerpt: chunk?.content ?? source.excerpt ?? '',
                ...locator,
              });
            }}
          >
            {goLabel ?? 'Open resource'}
          </Button>
        </>
      }
    >
      {loading && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Skeleton w="40%" h={14} />
          <Skeleton w="100%" h={120} />
        </div>
      )}
      {!loading && chunk && (
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
            <strong>Used in this answer</strong>
          </div>
          <div className="card" style={{ padding: 14, whiteSpace: 'pre-wrap', fontSize: 14 }}>
            {chunk.content}
          </div>
          <div className="subtle" style={{ marginTop: 10 }}>
            Excerpt length: {chunk.content.length} characters
          </div>
          {!canGo && (
            <div className="subtle" style={{ marginTop: 10 }}>
              This resource has no precise location metadata; the Go-to button is disabled.
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function deriveLocator(
  source: SourceAttribution,
  chunk: ChunkResponse | null
): ResourceLocator | null {
  // Prefer the chunk's persisted fields when available; fall back to the
  // SourceAttribution shape (stream-time snapshot).
  const pageLabel = chunk?.page_label ?? source.page_label ?? null;
  const pageNumber = chunk?.page_number ?? source.page_number ?? null;
  const seekSeconds = chunk?.seek_seconds ?? source.seek_seconds ?? null;
  if (pageLabel || (pageNumber != null && pageNumber > 0)) {
    return {
      pageNumber: pageNumber ?? undefined,
      pageLabel: pageLabel ?? undefined,
    };
  }
  if (seekSeconds != null) {
    return { seekSeconds };
  }
  return null;
}

function locatorLabel(
  locator: ResourceLocator | null,
  resourceType: SourceAttribution['resource_type']
): string | null {
  if (!locator) return null;
  if (locator.pageLabel) {
    return `Go to ${locator.pageLabel}`;
  }
  if (locator.pageNumber) {
    return `Go to Page ${locator.pageNumber}`;
  }
  if (locator.seekSeconds != null) {
    if (resourceType === 'youtube') return `Go to ${formatTime(locator.seekSeconds)}`;
    return `Open at ${formatTime(locator.seekSeconds)}`;
  }
  return null;
}

function formatTime(s: number): string {
  const total = Math.max(0, Math.floor(s));
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return hh > 0
    ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
    : `${mm}:${String(ss).padStart(2, '0')}`;
}