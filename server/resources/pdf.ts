import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import pdf from 'pdf-parse';
import { log } from '../logger';

/**
 * Build the canonical page label for a PDF page. Phase 3 keeps the rule
 * simple — "Page N" — because pdf-parse doesn't expose per-page custom
 * labels and the surrounding UI never assumed anything richer.
 */
export function canonicalPageLabel(pageNumber: number): string {
  return `Page ${pageNumber}`;
}

export interface PdfPage {
  page_number: number;
  page_label: string;
  page_start_offset: number;
  text: string;
}

export interface ExtractedPdf {
  fullText: string;
  pages: PdfPage[];
  metadata: Record<string, unknown>;
}

/**
 * Joins the pages into one document text and computes each page's offset
 * within it.
 *
 * The offset is what the Resource Viewer uses to line a chunk up with the
 * PDF.js text layer. It has to be the offset into the *same string* the
 * chunker measured against, so the page texts and the joined text are
 * built from one list — never recomputed independently.
 */
function assemblePages(pageTexts: string[]): {
  fullText: string;
  pages: PdfPage[];
} {
  // The separator is part of the joined text, so it has to be counted
  // in the offsets too — otherwise every page after the first carries
  // an offset that is short by one character per preceding page, and
  // the viewer's highlight lands on the wrong span.
  const SEPARATOR = '\n';
  const pages: PdfPage[] = [];
  let cursor = 0;
  for (let i = 0; i < pageTexts.length; i++) {
    const text = pageTexts[i] ?? '';
    // A page with no extractable text (a cover image, a blank sheet) is
    // still a real page: it holds a position in the document, and the
    // pages after it must not shift up to fill the gap. Keep it, but
    // leave it out of the chunk stream — the chunker skips empty text
    // anyway, and an empty page contributes nothing to retrieve.
    pages.push({
      page_number: i + 1,
      page_label: canonicalPageLabel(i + 1),
      page_start_offset: cursor,
      text,
    });
    cursor += text.length + SEPARATOR.length;
  }
  const fullText = pageTexts.join(SEPARATOR);
  return { fullText, pages };
}

/**
 * A real `import()`.
 *
 * TypeScript compiles `import()` in a CommonJS module to `require()`, and
 * loading an ES module that way is refused by some hosts (Vercel) and older
 * Node versions. Building the call at run time keeps the compiler from
 * rewriting it.
 */
const importEsm = new Function('url', 'return import(url)') as (url: string) => Promise<unknown>;

/**
 * Extracts the text of one page with pdf.js.
 *
 * pdfjs-dist is loaded with a dynamic import because it ships as ESM
 * only, and this module is compiled to CommonJS. The project already
 * uses dynamic import() for the same reason elsewhere.
 */
async function extractPageTexts(
  data: Uint8Array
): Promise<{ texts: string[]; numPages: number; info: Record<string, unknown> }> {
  const pdfjs = (await importEsm(
    pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href
  )) as typeof import('pdfjs-dist/legacy/build/pdf.mjs');

  // pdf.js needs the standard font data and the character maps to
  // decode a PDF's text layer. They ship inside pdfjs-dist, so they are
  // pointed at directly — no network fetch, no browser APIs.
  const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));

  const doc = await pdfjs.getDocument({
    data,
    // The server has no DOM and no fonts to install; the standard
    // fonts pdf.js ships with are enough for the text layer, and asking
    // pdf.js to use system fonts it cannot enumerate only produces
    // warnings.
    useSystemFonts: false,
    isEvalSupported: false,
    // pdf.js appends the font filename to this URL, so it has to be a
    // directory URL with a trailing slash.
    standardFontDataUrl: pathToFileURL(
      path.join(pdfjsRoot, 'standard_fonts') + path.sep
    ).href,
    cMapUrl: pathToFileURL(path.join(pdfjsRoot, 'cmaps') + path.sep).href,
    cMapPacked: true,
  }).promise;

  try {
    const texts: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      try {
        const content = await page.getTextContent();
        // Reconstruct the reading order from the text items. Items on
        // the same line share a baseline (transform[5]), so a newline
        // belongs between different baselines only.
        let lastY: number | null = null;
        let text = '';
        for (const item of content.items) {
          if (!('str' in item)) continue;
          const y = item.transform?.[5];
          if (lastY !== null && y !== lastY) text += '\n';
          text += item.str;
          lastY = typeof y === 'number' ? y : lastY;
        }
        texts.push(text);
      } finally {
        page.cleanup();
      }
    }

    let info: Record<string, unknown> = {};
    try {
      const meta = await doc.getMetadata();
      info = (meta?.info ?? {}) as Record<string, unknown>;
    } catch {
      // Metadata is decoration. A document whose metadata cannot be
      // read is still perfectly readable.
    }

    return { texts, numPages: doc.numPages, info };
  } finally {
    await doc.destroy();
  }
}

/**
 * Extract text from a PDF, one entry per page, so the chunker can
 * attribute text to specific pages.
 *
 * **Why this exists.** pdf-parse returns one concatenated string — it
 * does not emit the form feeds (`\f`) that the old splitter looked for.
 * Splitting its output on `\f` therefore yielded exactly one page for
 * every document, which stamped `page_number: 1` on every chunk of a
 * 400-page textbook. The page number was decorative: it was always 1.
 *
 * pdf.js (pdfjs-dist) is the parser that knows where the pages are, so
 * it does the page splitting here. pdf-parse is kept as the fallback
 * for the case where pdf.js cannot open the document at all — a
 * damaged file should still yield searchable text rather than nothing.
 *
 * The page count is cross-checked against the number of pages actually
 * extracted. A mismatch means the attribution would be wrong, so it is
 * reported rather than silently shipped.
 */
export async function extractPdfText(filePath: string): Promise<ExtractedPdf> {
  const buf = fs.readFileSync(filePath);

  try {
    const { texts, numPages, info } = await extractPageTexts(new Uint8Array(buf));
    const { fullText, pages } = assemblePages(texts);

    if (pages.length !== numPages) {
      // Should not happen — the loop above reads exactly doc.numPages
      // pages — but a mismatch means every page number after the gap is
      // wrong, and a wrong citation is worse than a missing one.
      throw new Error(
        `extracted ${pages.length} pages but the document declares ${numPages}`
      );
    }

    return {
      fullText,
      pages,
      metadata: {
        info,
        numPages,
        source: path.basename(filePath),
      },
    };
  } catch (err) {
    // pdf.js could not read the document. Fall back to pdf-parse, which
    // is more forgiving. The text is there; only the page boundaries
    // are lost, and they are reported as such rather than invented.
    log.warn('pdf.js could not read a document; trying pdf-parse', {
      err: err instanceof Error ? err.message : String(err),
    });
    const data = await pdf(buf);
    const text = data.text ?? '';
    const { fullText, pages } = assemblePages([text]);

    return {
      fullText,
      pages,
      metadata: {
        info: data.info ?? {},
        numPages: data.numpages ?? pages.length,
        source: path.basename(filePath),
        page_attribution: 'unavailable',
        page_attribution_reason:
          err instanceof Error ? err.message : String(err),
      },
    };
  }
}
