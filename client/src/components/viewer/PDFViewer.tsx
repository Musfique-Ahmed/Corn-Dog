import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
// Vite resolves `?url` to a static asset URL at build time — the worker
// gets copied into the dist and served alongside the page. Works without
// any vite.config.ts tweak.
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface Props {
  resourceId: string;
  initialLocator?: { pageNumber?: number; pageLabel?: string };
  /** Optional chunk excerpt to surface alongside the page (side panel). */
  excerpt?: string;
  /** Optional char offsets inside the page text, for best-effort highlight. */
  highlightRange?: { start: number; end: number; pageStart: number; pageEnd: number };
  onOpenLocation?: () => void;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 3;
const STEP = 0.25;

/**
 * Real PDF.js viewer. Fetches the resource file as a blob (one request for
 * the whole PDF — simpler and sufficient for typical textbook sizes per
 * spec §11), then lazily renders pages on demand as the user navigates.
 *
 * Highlighting: best-effort via PDF.js's built-in text layer. We don't try
 * to map `source_start`/`source_end` (char offsets in extracted page text)
 * onto PDF.js's transformed text items — that mapping is unreliable across
 * font/encoding combinations. Instead we render the chunk excerpt alongside
 * the page in a side panel, and rely on the page navigation itself to land
 * the student at the right place.
 */
export function PDFViewer({
  resourceId,
  initialLocator,
  excerpt,
  onOpenLocation,
}: Props) {
  const docRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pageNumber, setPageNumber] = useState<number>(
    Math.max(1, initialLocator?.pageNumber ?? 1)
  );
  const [numPages, setNumPages] = useState<number>(0);
  const [scale, setScale] = useState<number>(1);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const renderedRef = useRef<number>(0);

  // Load the PDF once on mount.
  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setLoading(true);
    api
      .openResourceFile(resourceId)
      .then(async (blobUrl) => {
        if (cancelled) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        url = blobUrl;
        const doc = await pdfjsLib.getDocument({ url: blobUrl }).promise;
        if (cancelled) {
          doc.destroy();
          return;
        }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setLoading(false);
        if (initialLocator?.pageNumber && onOpenLocation) {
          onOpenLocation();
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      if (docRef.current) {
        docRef.current.destroy();
        docRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resourceId]);

  // Render the current page when page or scale changes.
  useEffect(() => {
    const doc = docRef.current;
    if (!doc || numPages === 0) return;
    let cancelled = false;
    let task: ReturnType<typeof doc.getPage> | null = null;
    (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        task = Promise.resolve(page);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.display = 'block';
        canvas.style.boxShadow = '0 2px 8px rgba(0,0,0,0.08)';
        canvas.setAttribute('data-page-number', String(pageNumber));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const container = containerRef.current;
        if (!container) return;
        // Wipe previous canvases
        container.innerHTML = '';
        container.appendChild(canvas);
        renderedRef.current = pageNumber;
        // PDF.js types accept either a CanvasContext or a Path2D context here.
        await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
        if (cancelled) return;
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pageNumber, scale, numPages]);

  const goto = (n: number) => {
    if (n < 1 || n > numPages || n === pageNumber) return;
    setPageNumber(n);
  };

  return (
    <div className="viewer-pdf" data-testid="pdf-viewer">
      <div
        className="pdf-toolbar"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 0',
          borderBottom: '1px solid var(--border-color, #eee)',
          marginBottom: 8,
        }}
      >
        <button
          className="ghost"
          onClick={() => goto(pageNumber - 1)}
          disabled={pageNumber <= 1}
          aria-label="Previous page"
        >
          <Icons.ChevronLeft size={16} />
        </button>
        <span style={{ fontSize: 13, minWidth: 90, textAlign: 'center' }}>
          {numPages > 0 ? `Page ${pageNumber} / ${numPages}` : '—'}
        </span>
        <button
          className="ghost"
          onClick={() => goto(pageNumber + 1)}
          disabled={pageNumber >= numPages}
          aria-label="Next page"
        >
          <Icons.ChevronRight size={16} />
        </button>
        <div style={{ flex: 1 }} />
        <button
          className="ghost"
          onClick={() => setScale((s) => Math.max(MIN_SCALE, s - STEP))}
          aria-label="Zoom out"
        >
          −
        </button>
        <span style={{ fontSize: 12, minWidth: 50, textAlign: 'center' }}>
          {Math.round(scale * 100)}%
        </span>
        <button
          className="ghost"
          onClick={() => setScale((s) => Math.min(MAX_SCALE, s + STEP))}
          aria-label="Zoom in"
        >
          +
        </button>
      </div>
      {error && <div className="disclaimer">PDF error: {error}</div>}
      {loading && !error && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icons.Refresh size={16} /> Loading PDF…
        </div>
      )}
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <div
          ref={containerRef}
          data-testid="pdf-canvas-host"
          style={{ flex: 1, overflow: 'auto', maxHeight: '70vh' }}
        />
        {excerpt && (
          <aside
            style={{
              width: 240,
              maxHeight: '70vh',
              overflow: 'auto',
              padding: 10,
              border: '1px solid var(--border-color, #eee)',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface-muted, #fafafa)',
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: 'var(--text-secondary)',
                marginBottom: 6,
                textTransform: 'uppercase',
                letterSpacing: 0.4,
              }}
            >
              Excerpt
            </div>
            "{excerpt}"
            {initialLocator?.pageLabel && (
              <div
                style={{
                  marginTop: 8,
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                }}
              >
                From {initialLocator.pageLabel}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
