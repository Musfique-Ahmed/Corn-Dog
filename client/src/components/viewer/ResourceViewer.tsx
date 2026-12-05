import React, { Suspense, lazy, useEffect, useRef } from 'react';
import type { Resource, ResourceLocator } from '@shared/types';
import { api } from '../../lib/api';
import { VideoViewer } from './VideoViewer';
import { YouTubeEmbed } from './YouTubeEmbed';
import { FallbackTextViewer } from './FallbackTextViewer';
import { Modal, Skeleton } from '@/components/ui';

/**
 * F4-T9 — the PDF viewer is loaded lazily.
 *
 * `PDFViewer` is the only consumer of `pdfjs-dist`, and that library is
 * the single largest dependency in the client bundle. It was reached
 * through a static import chain — `ChatPage`/`ResourcesPage` →
 * `ResourceViewer` → `PDFViewer` → `pdfjs-dist` — so every page load
 * downloaded and parsed the whole PDF engine, whether or not the user
 * ever opened a document.
 *
 * The boundary is here rather than at the page, for two reasons:
 *
 *  - Both pages render `<ResourceViewer>` unconditionally (with
 *    `open={!!resource}`), so a lazy boundary at the page would still
 *    fetch the library on every page load. The library has to be
 *    behind the boundary *inside* the viewer for it to be fetched
 *    only when a document is actually opened.
 *
 *  - The other three viewers — video, YouTube and the text fallback —
 *    are light, and they are what a user most often opens. Making
 *    them lazy too would add a spinner to the common case to save
 *    bytes in the rare one.
 */
const PDFViewer = lazy(() =>
  import('./PDFViewer').then((m) => ({ default: m.PDFViewer }))
);

interface Props {
  open: boolean;
  resource: Resource;
  initialLocator?: ResourceLocator;
  /** Optional excerpt to display alongside the PDF page. */
  excerpt?: string;
  onClose: () => void;
}

/**
 * Phase I — Migrated to the shared `<Modal>` primitive. Focus trap, ESC,
 * click-outside, and aria-modal are all centralized now.
 *
 * Routes to the right specialized viewer based on the resource's
 * `type` and `source_url`. Fires `resource_viewed` exactly once per open.
 */
export function ResourceViewer({ open, resource, initialLocator, excerpt, onClose }: Props) {
  const viewedRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (!resource) return;
    if (viewedRef.current) return;
    viewedRef.current = true;
    api.trackEvent('resource_viewed', {
      resource_id: resource.id,
      type: resource.type,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resource?.id]);

  if (!resource) {
    return <Modal open={open} onClose={onClose} title="Resource" />;
  }

  const viewer = pickViewer(resource, initialLocator, excerpt);

  const titleNode = (
    <>
      <div style={{ fontWeight: 700 }}>{resource.name}</div>
      <div className="subtle" style={{ fontSize: 13, marginTop: 2 }}>
        {describeLocator(resource, initialLocator)}
      </div>
    </>
  );

  return (
    <Modal open={open} onClose={onClose} title={titleNode} wide hideCloseButton={false}>
      {viewer}
    </Modal>
  );
}

function describeLocator(resource: Resource, locator?: ResourceLocator): string {
  const isVideo = isVideoResource(resource);
  if (resource.type === 'pdf' || resource.type === 'textbook') {
    if (locator?.pageLabel) return `PDF · ${locator.pageLabel}`;
    if (locator?.pageNumber) return `PDF · Page ${locator.pageNumber}`;
    return 'PDF';
  }
  if (resource.type === 'youtube') {
    if (locator?.seekSeconds != null) {
      return `YouTube · ${formatTime(locator.seekSeconds)}`;
    }
    return 'YouTube';
  }
  if (isVideo) {
    if (locator?.seekSeconds != null) {
      return `Video · ${formatTime(locator.seekSeconds)}`;
    }
    return 'Video';
  }
  return resource.type;
}

function isVideoResource(r: Resource): boolean {
  const mime = (r.mime_type || '').toLowerCase();
  if (mime.startsWith('video/')) return true;
  const p = r.source_url || r.file_path || '';
  if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(p)) return true;
  return false;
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

function pickViewer(
  resource: Resource,
  initialLocator: ResourceLocator | undefined,
  excerpt: string | undefined
): React.ReactNode {
  if (resource.type === 'pdf' || resource.type === 'textbook') {
    return (
      // F4-T9 — the PDF engine is fetched here, when a document is
      // opened, rather than on every page load. The fallback is the
      // same `<Skeleton>` the route uses for its own loading state.
      <Suspense
        fallback={
          <div data-testid="pdf-viewer-loading">
            <Skeleton w="40%" h={20} />
            <div style={{ height: 12 }} />
            <Skeleton w="100%" h={120} />
          </div>
        }
      >
        <PDFViewer
          resourceId={resource.id}
          initialLocator={{
            pageNumber: initialLocator?.pageNumber,
            pageLabel: initialLocator?.pageLabel,
          }}
          excerpt={excerpt}
          onOpenLocation={() => {
            api.trackEvent('source_location_opened', {
              resource_id: resource.id,
              page_number: initialLocator?.pageNumber ?? null,
              page_label: initialLocator?.pageLabel ?? null,
            });
          }}
        />
      </Suspense>
    );
  }
  if (resource.type === 'youtube') {
    return (
      <YouTubeEmbed
        resourceId={resource.id}
        initialLocator={{ seekSeconds: initialLocator?.seekSeconds }}
        onOpenLocation={() => {
          api.trackEvent('source_location_opened', {
            resource_id: resource.id,
            seek_seconds: initialLocator?.seekSeconds ?? null,
          });
        }}
      />
    );
  }
  if (isVideoResource(resource)) {
    return (
      <VideoViewer
        resourceId={resource.id}
        initialLocator={{ seekSeconds: initialLocator?.seekSeconds }}
        onOpenLocation={() => {
          api.trackEvent('source_location_opened', {
            resource_id: resource.id,
            seek_seconds: initialLocator?.seekSeconds ?? null,
          });
        }}
        onSeekToSource={(seconds) => {
          api.trackEvent('video_seek_to_source', {
            resource_id: resource.id,
            seconds,
          });
        }}
      />
    );
  }
  return <FallbackTextViewer resourceId={resource.id} initialLocator={initialLocator} />;
}