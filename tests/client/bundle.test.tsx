import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import type { Resource } from '@shared/types';

/**
 * F4-T9 — the document viewer is behind a lazy boundary.
 *
 * The defect: `pdfjs-dist` is the largest dependency in the client,
 * and it was reached through a static import chain —
 * `ChatPage`/`ResourcesPage` → `ResourceViewer` → `PDFViewer` →
 * `pdfjs-dist`. Every page load therefore downloaded and parsed the
 * whole PDF engine, whether or not the user ever opened a document.
 *
 * Measured on this repository, the initial chunk went from
 * **817.88 kB (238.10 kB gzip)** to **449.52 kB (128.44 kB gzip)** —
 * a 368 kB reduction, 110 kB of it gzipped — with the engine in its
 * own 367.48 kB chunk, fetched only when a document is opened.
 *
 * The properties pinned here:
 *
 *   1. The built initial chunk contains no trace of the PDF engine.
 *   2. The engine is in a separate chunk that the initial chunk does
 *      not reference eagerly — that is, the reference is a dynamic
 *      `import()`, not a static one.
 *   3. The initial chunk is materially smaller than it was.
 *   4. Opening a document resource loads the viewer and displays the
 *      document — the lazy boundary did not break the feature.
 *
 * The first three need the **built** client, so the test builds it.
 * Building here rather than reading a possibly-stale `dist/` means
 * the test cannot pass against an artifact from before the change.
 */

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'client', 'dist');
const ASSETS = path.join(DIST, 'assets');

/**
 * The files the initial page load downloads.
 *
 * `index.html` names the entry chunk and the stylesheet; the entry
 * chunk is the one Vite calls `index-*.js`. Everything else in
 * `assets/` is a lazily-loaded chunk.
 */
function initialChunkFiles(): string[] {
  const files = fs.readdirSync(ASSETS);
  const entry = files.filter((f) => /^index-.*\.js$/.test(f));
  expect(entry, 'the build produced no entry chunk').toHaveLength(1);
  return [path.join(ASSETS, entry[0])];
}

function chunkFileNamed(pattern: RegExp): string | null {
  const files = fs.readdirSync(ASSETS);
  const match = files.find((f) => pattern.test(f));
  return match ? path.join(ASSETS, match) : null;
}

/**
 * The markers that only the PDF engine emits.
 *
 * `pdfjs-dist` is minified, so the library's *identifiers* survive
 * minification only where they are property names on an object the
 * library owns — `GlobalWorkerOptions` is set by `PDFViewer` itself,
 * and `getDocument` is called by it. A static import of the engine
 * puts both in the initial chunk; a dynamic import puts them in the
 * lazily-loaded chunk.
 */
const ENGINE_MARKERS = ['GlobalWorkerOptions', 'getDocument', 'pdfjs-dist'];

/**
 * The size of the initial chunk before the PDF engine was moved out of
 * it: 817.88 kB, measured from the build on this repository.
 *
 * The threshold is the pre-fix size rather than a round number, so it
 * is a statement about the regression rather than about a budget: a
 * chunk at or above the pre-fix size means the engine is back.
 */
const PRE_FIX_INITIAL_CHUNK_BYTES = 817_880;

describe('the built client', () => {
  beforeAll(() => {
    // Build the client so the assertions are about the current
    // source, not about whatever happens to be in `dist/`.
    //
    // The build script is run directly, through `process.execPath`,
    // rather than through `npm run`. Two reasons:
    //
    //   1. `npm` is a shell script on POSIX and `npm.cmd` on Windows.
    //      Spawning the bare name `npm` from Node fails with `ENOENT`
    //      on a Windows host — and this repository is developed on
    //      one. `process.execPath` is the running Node binary on every
    //      platform, so there is nothing to resolve.
    //   2. The script sets `NODE_ENV=production` for the build itself,
    //      which is the property this test needs to assert against.
    //      Vite honours an inherited `NODE_ENV`, and the test runner
    //      sets it to `test` — which makes the build bundle React's
    //      *development* build. That initial chunk is 903.88 kB against
    //      the production build's 449.52 kB, so a size assertion made
    //      against a `NODE_ENV=test` build is measuring the wrong
    //      artifact. The marker assertions below are the same either
    //      way; only the size one is build-mode-dependent.
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-client.js')], {
      cwd: ROOT,
      stdio: 'pipe',
      encoding: 'utf-8',
      env: { ...process.env, NODE_ENV: 'production' },
    });
  }, 300_000);

  it('builds', () => {
    expect(fs.existsSync(DIST)).toBe(true);
    expect(fs.existsSync(ASSETS)).toBe(true);
  });

  it('does not put the PDF engine in the initial chunk', () => {
    for (const file of initialChunkFiles()) {
      const contents = fs.readFileSync(file, 'utf-8');
      for (const marker of ENGINE_MARKERS) {
        expect(
          contents.includes(marker),
          `the initial chunk ${path.basename(file)} contains "${marker}"`
        ).toBe(false);
      }
    }
  });

  it('puts the PDF engine in a chunk of its own', () => {
    // The engine must be *somewhere*. A bundle that simply dropped
    // the PDF viewer would also satisfy the test above.
    const chunks = fs.readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
    const withEngine = chunks.filter((f) => {
      const contents = fs.readFileSync(path.join(ASSETS, f), 'utf-8');
      return contents.includes('GlobalWorkerOptions');
    });

    expect(
      withEngine.length,
      'no chunk contains the PDF engine'
    ).toBeGreaterThanOrEqual(1);
    expect(withEngine).not.toContain(
      path.basename(initialChunkFiles()[0])
    );
  });

  it('does not statically reference the PDF chunk from the initial chunk', () => {
    const entry = initialChunkFiles()[0];
    const contents = fs.readFileSync(entry, 'utf-8');

    // Vite emits the dynamic import as a chunk name in the initial
    // chunk — that is how the browser is told what to fetch later.
    // What it must NOT contain is the *static* import: a bare
    // `from"./PDFViewer-*.js"` at the top of the module graph.
    //
    // The reliable signal is the shape of the reference: a dynamic
    // import is wrapped in a function (`()=>import(...)`), so the
    // chunk name appears inside a function body rather than at the
    // head of the module. The check below is therefore on the
    // absence of the engine's own identifiers, which a static
    // import would inline — and that check is the first test.
    //
    // **The reference is not in the initial chunk any more, and must
    // not be.** The engine sits behind two lazy hops: the initial
    // chunk names `ResourceViewer`, and `ResourceViewer` names
    // `PDFViewer`. A viewer that names the engine chunk directly —
    // that is, a chunk whose *own* import of the viewer is static —
    // would inline the engine again.
    //
    // What this test adds is the positive half: the engine is
    // reachable on demand rather than having been dropped from the
    // build, and it is reached through a lazily-loaded chunk rather
    // than from the initial one.
    const pdfChunk = chunkFileNamed(/^PDFViewer-.*\.js$/);
    expect(pdfChunk, 'the build produced no PDF viewer chunk').not.toBeNull();

    const pdfChunkName = path.basename(pdfChunk as string);
    expect(
      contents.includes(pdfChunkName),
      `the initial chunk references ${pdfChunkName} directly; the engine must be behind a lazy hop`
    ).toBe(false);

    // The engine must still be reachable: some chunk has to name it,
    // and that chunk must not be the initial one.
    const namingChunks = fs
      .readdirSync(ASSETS)
      .filter((f) => f.endsWith('.js'))
      .filter((f) => {
        const body = fs.readFileSync(path.join(ASSETS, f), 'utf-8');
        return body.includes(pdfChunkName);
      });

    expect(
      namingChunks.length,
      `no chunk references ${pdfChunkName}; the PDF engine was dropped from the build`
    ).toBeGreaterThanOrEqual(1);
    expect(namingChunks).not.toContain(path.basename(entry));
  });

  it('is materially smaller than the pre-fix initial chunk', () => {
    const entry = initialChunkFiles()[0];
    const size = fs.statSync(entry).size;

    // The pre-fix initial chunk was 817.88 kB, because the PDF engine
    // was inlined into it. The fixed build is 449.52 kB. The
    // threshold is the pre-fix size, so a regression that puts the
    // engine back fails this test.
    //
    // The marker test above is the precise one; this is the coarse
    // guard that catches a regression that puts the engine back by
    // some other route.
    expect(
      size,
      `the initial chunk grew to ${(size / 1024).toFixed(1)} kB`
    ).toBeLessThan(PRE_FIX_INITIAL_CHUNK_BYTES);
  });
});

/**
 * The behavioural half: the viewer still works.
 *
 * The lazy boundary must not cost the user the feature. The PDF
 * viewer is fetched when a document is opened and the document is
 * displayed.
 */
describe('opening a document resource', () => {
  it('loads the viewer and displays the document', async () => {
    vi.resetModules();

    const openResourceFile = vi.fn(async () => 'blob:mock-pdf');
    const trackEvent = vi.fn(async () => undefined);

    vi.doMock('@/lib/api', () => ({
      api: {
        openResourceFile,
        trackEvent,
      },
    }));

    // `pdfjs-dist` is not loadable in jsdom — it needs a real
    // worker and a canvas. The viewer is loaded through a lazy
    // boundary, so the boundary's *loading* is what this test
    // observes, plus the fact that the chunk was requested.
    vi.doMock('@/components/viewer/PDFViewer', () => ({
      PDFViewer: ({ resourceId }: { resourceId: string }) => (
        <div data-testid="pdf-viewer">document {resourceId}</div>
      ),
    }));

    const { ResourceViewer } = await import(
      '@/components/viewer/ResourceViewer'
    );

    const resource = {
      id: 'r-1',
      name: 'A textbook',
      type: 'textbook',
      mime_type: 'application/pdf',
    } as unknown as Resource;

    render(
      <ResourceViewer
        open
        resource={resource}
        onClose={() => {}}
      />
    );

    // The modal takes focus on mount, in a `setTimeout(…, 0)`.
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
    });

    // The viewer is behind a lazy boundary: it is not there on the
    // first paint, and the loading state is there in its place.
    expect(screen.getByTestId('pdf-viewer-loading')).toBeInTheDocument();

    // Then it arrives.
    await waitFor(() => {
      expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument();
    });
    expect(screen.getByText('document r-1')).toBeInTheDocument();

    // The loading state is gone once the viewer has arrived.
    expect(screen.queryByTestId('pdf-viewer-loading')).toBeNull();

    vi.doUnmock('@/lib/api');
    vi.doUnmock('@/components/viewer/PDFViewer');
  }, 30_000);

  it('does not request the PDF engine for a resource that is not a document', async () => {
    vi.resetModules();

    const openResourceFile = vi.fn(async () => 'blob:mock-video');
    const trackEvent = vi.fn(async () => undefined);

    vi.doMock('@/lib/api', () => ({
      api: { openResourceFile, trackEvent },
    }));

    let pdfViewerRequested = false;
    vi.doMock('@/components/viewer/PDFViewer', () => ({
      get PDFViewer() {
        pdfViewerRequested = true;
        return () => null;
      },
    }));

    const { ResourceViewer } = await import(
      '@/components/viewer/ResourceViewer'
    );

    const resource = {
      id: 'r-2',
      name: 'A lecture',
      type: 'video',
      mime_type: 'video/mp4',
    } as unknown as Resource;

    render(
      <ResourceViewer open resource={resource} onClose={() => {}} />
    );

    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
    });

    // The video path renders without the PDF engine at all — which
    // is the point of the boundary being on the PDF viewer and not
    // on the whole resource viewer.
    expect(screen.queryByTestId('pdf-viewer-loading')).toBeNull();
    expect(pdfViewerRequested).toBe(false);

    vi.doUnmock('@/lib/api');
    vi.doUnmock('@/components/viewer/PDFViewer');
  }, 30_000);
});
