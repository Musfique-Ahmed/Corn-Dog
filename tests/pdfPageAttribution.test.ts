import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * P0 — the page a citation points at has to be the page the text is on.
 *
 * The extraction used to split pdf-parse's output on the form feed
 * (`\f`). pdf-parse does not emit form feeds: it returns one
 * concatenated string, so the split yielded exactly one page for every
 * document. Every chunk of a 400-page textbook was stamped
 * `page_number: 1`, and the "PDF · Page 42" the interface showed the
 * student was always "Page 1".
 *
 * These tests build a real multi-page PDF, run the real extraction, and
 * assert that the pages come back — and that the page the chunk claims
 * is the page the text is actually on.
 */

import { extractPdfText } from '../server/resources/pdf';
import { chunkText } from '../server/resources/chunking';

/**
 * Builds a multi-page PDF whose pages each carry a unique marker.
 *
 * pdfkit writes the file; pdf.js reads it. (pdfkit's output is not
 * readable by the pdf.js version bundled inside pdf-parse, which is
 * precisely why the extraction moved to pdfjs-dist.)
 */
function buildPdf(filePath: string, pageCount: number): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const PDFDocument = require('pdfkit');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ compress: false });
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);
    for (let i = 1; i <= pageCount; i++) {
      doc.addPage();
      doc.fontSize(14).text(`MARKER PAGE ${i}`);
      doc
        .fontSize(10)
        .text(
          `Body text for page ${i}. Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima.`
        );
    }
    doc.end();
    stream.on('finish', () => resolve());
    stream.on('error', reject);
  });
}

/**
 * The page number of the page that carries `MARKER PAGE n`.
 *
 * pdfkit starts a document with an implicit blank first page, so the
 * marker for page n is not necessarily on PDF page n. The assertions
 * are about the *relationship* between a page's number and its text,
 * which is what the citation depends on — not about where the fixture
 * happens to put its markers.
 */
function pageHoldingMarker(
  pages: Array<{ page_number: number; text: string }>,
  marker: number
): { page_number: number; text: string } | undefined {
  return pages.find((p) => p.text.includes(`MARKER PAGE ${marker}`));
}

function tmpPath(name: string): string {
  return path.join(os.tmpdir(), `trustcal-pdf-${process.pid}-${name}.pdf`);
}

test('a multi-page PDF yields one page per document page', async () => {
  const file = tmpPath('pages');
  await buildPdf(file, 5);
  try {
    const result = await extractPdfText(file);

    assertStrict.ok(
      result.pages.length >= 5,
      `expected at least 5 pages, got ${result.pages.length}`
    );
    assertStrict.ok(
      (result.metadata.numPages as number) >= 5,
      `expected numPages >= 5, got ${String(result.metadata.numPages)}`
    );

    // The page numbers must be 1..N in order — that is what the
    // citation displays.
    const numbers = result.pages.map((p) => p.page_number);
    assertStrict.deepStrictEqual(
      numbers,
      numbers.map((_, i) => i + 1),
      'the page numbers are not 1..N in order'
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('each page carries the text that is actually on that page', async () => {
  const file = tmpPath('content');
  await buildPdf(file, 4);
  try {
    const result = await extractPdfText(file);

    // The page that holds "MARKER PAGE 3" must not be page 1 — which
    // is what the old split produced for every document.
    const markerPage = pageHoldingMarker(result.pages, 3);
    assertStrict.ok(
      markerPage,
      'the third page marker was not found in any page'
    );
    assertStrict.notEqual(
      markerPage.page_number,
      1,
      'every page collapsed onto page 1 — the old split is back'
    );

    // And the page that holds marker N must be the same page as the
    // body text for page N: the marker and its body must never be
    // separated across pages.
    for (const marker of [1, 2, 3, 4]) {
      const page = pageHoldingMarker(result.pages, marker);
      assertStrict.ok(page, `MARKER PAGE ${marker} was not found`);
      assertStrict.match(
        page.text,
        new RegExp(`Body text for page ${marker}\\.`),
        `MARKER PAGE ${marker} was separated from the body text of page ${marker}`
      );
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('a page number is never claimed for a page the text is not on', async () => {
  const file = tmpPath('nofalse');
  await buildPdf(file, 6);
  try {
    const result = await extractPdfText(file);

    // Every page must hold *at most one* marker, and the markers must
    // be spread across distinct pages — one marker per page means the
    // document did not actually get split.
    const seen = new Map<number, number>();
    for (const page of result.pages) {
      const marker = page.text.match(/MARKER PAGE (\d+)/);
      if (!marker) continue;
      const markerNumber = Number(marker[1]);
      assertStrict.ok(
        !seen.has(markerNumber),
        `MARKER PAGE ${markerNumber} appears on more than one page`
      );
      seen.set(markerNumber, page.page_number);
    }

    assertStrict.equal(
      seen.size,
      6,
      `expected all 6 markers to be found, found ${seen.size}`
    );

    // And each marker must sit on the page whose body text accompanies
    // it — the marker and its body are written together.
    for (const [markerNumber, pageNumber] of seen) {
      const page = result.pages.find((p) => p.page_number === pageNumber);
      assertStrict.ok(page, `page ${pageNumber} went missing`);
      assertStrict.match(
        page.text,
        new RegExp(`Body text for page ${markerNumber}\\.`),
        `the page numbered ${pageNumber} holds MARKER PAGE ${markerNumber} but not its body text`
      );
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test("a page's offset points at that page's text in the document text", async () => {
  const file = tmpPath('offsets');
  await buildPdf(file, 4);
  try {
    const result = await extractPdfText(file);

    for (const page of result.pages) {
      if (!page.text) continue;
      const at = result.fullText.slice(
        page.page_start_offset,
        page.page_start_offset + page.text.length
      );
      assertStrict.equal(
        at,
        page.text,
        `the text at the offset of page ${page.page_number} is not that page's text`
      );
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('chunks keep the page number of the page their text is on', async () => {
  const file = tmpPath('chunks');
  await buildPdf(file, 4);
  try {
    const result = await extractPdfText(file);

    for (const page of result.pages) {
      if (!page.text.trim()) continue;
      const chunks = chunkText({
        text: page.text,
        page_number: page.page_number,
        page_label: page.page_label,
        page_start_offset: page.page_start_offset,
      });
      for (const chunk of chunks) {
        assertStrict.equal(
          chunk.page_number,
          page.page_number,
          `a chunk from page ${page.page_number} was stamped page ${chunk.page_number}`
        );
      }
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('a chunk of the third page carries the third page number', async () => {
  // The end-to-end shape of the bug: the whole document came back as
  // one page, so this asserted page 3 and got page 1.
  const file = tmpPath('third');
  await buildPdf(file, 3);
  try {
    const result = await extractPdfText(file);
    const third = result.pages[2];
    assertStrict.ok(third, 'there is no third page');
    assertStrict.equal(third.page_number, 3);

    const chunks = chunkText({
      text: third.text,
      page_number: third.page_number,
      page_label: third.page_label,
      page_start_offset: third.page_start_offset,
    });
    assertStrict.ok(chunks.length > 0, 'the third page produced no chunks');
    assertStrict.equal(chunks[0].page_number, 3);

    // The third page's text must not be the first page's text: the
    // chunk has to come from the page it claims.
    const first = result.pages[0];
    assertStrict.notEqual(
      third.text,
      first.text,
      'the third page holds the first page\'s text'
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('a document pdf.js cannot open reaches the fallback parser', async () => {
  // The fallback was imported by a name the package does not export, so it
  // failed with "is not a function" and hid the real reason.
  const file = path.join(os.tmpdir(), `trustcal-not-a-pdf-${process.pid}.pdf`);
  fs.writeFileSync(file, 'this is not a pdf');
  try {
    await assertStrict.rejects(extractPdfText(file), (err: Error) => {
      assertStrict.doesNotMatch(String(err.message), /is not a function/);
      return true;
    });
  } finally {
    fs.rmSync(file, { force: true });
  }
});
