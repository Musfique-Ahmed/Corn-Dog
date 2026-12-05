/**
 * Heading- and paragraph-aware text chunker.
 * Targets ~800-1200 chars per chunk with overlap, never breaking mid-paragraph
 * unless a single paragraph exceeds the soft cap.
 *
 * Phase 3: also threads source_start / source_end (char offsets within the
 * parent page's text) and passthrough fields (page_label, seek_seconds,
 * duration_seconds) so the Resource Viewer can locate and highlight chunks.
 */

export interface ChunkInput {
  text: string;
  page_number?: number;
  section?: string;
  /**
   * Offset of this page's text within the larger document text. Combined with
   * the per-chunk offset the chunker computes, the result is the chunk's
   * absolute start char within the page text. The viewer uses this to align
   * the chunk with the PDF.js text-layer for optional highlight.
   */
  page_start_offset?: number;
  /** Human-readable page label (e.g. "Page 412"). Passthrough. */
  page_label?: string | null;
  /** First cue start time in seconds — passthrough for video chunks. */
  seek_seconds?: number | null;
  /** Last cue end time in seconds — passthrough for video chunks. */
  duration_seconds?: number | null;
  metadata?: Record<string, unknown>;
}

export interface ChunkOutput {
  content: string;
  page_number?: number;
  section?: string;
  page_label?: string | null;
  source_start?: number;
  source_end?: number;
  seek_seconds?: number | null;
  duration_seconds?: number | null;
  metadata?: Record<string, unknown>;
}

const SOFT_MAX = 1100;
const HARD_MAX = 1800;
const OVERLAP = 150;

export function chunkText(input: ChunkInput): ChunkOutput[] {
  const raw = (input.text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];
  const out: ChunkOutput[] = [];

  // Detect simple section boundaries (lines that look like headings).
  const paragraphs = raw.split(/\n{2,}/);
  let buffer = '';
  // bufferStart tracks where the current buffer began within the page text.
  // It is updated when we flush, and when we carry overlap it advances by the
  // amount of overlap taken from the previous buffer.
  let bufferStart = input.page_start_offset ?? 0;
  let bufPage = input.page_number;
  let bufSection = input.section;
  let bufPageLabel = input.page_label ?? null;
  let bufSeek = input.seek_seconds ?? null;
  let bufDuration = input.duration_seconds ?? null;
  let bufMeta: Record<string, unknown> | undefined = input.metadata;

  const pushChunk = (text: string, start: number) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    out.push({
      content: trimmed,
      page_number: bufPage,
      section: bufSection,
      page_label: bufPageLabel,
      source_start: start,
      source_end: start + trimmed.length,
      seek_seconds: bufSeek,
      duration_seconds: bufDuration,
      metadata: bufMeta,
    });
  };

  const flush = () => {
    if (!buffer.trim()) return;
    pushChunk(buffer, bufferStart);
    // carry overlap
    if (buffer.length > OVERLAP) {
      // The carried text is the tail of the buffer, so the new buffer
      // starts where that tail starts — that is, at the END of the
      // previous buffer minus the overlap. Advancing by
      // `buffer.length - OVERLAP` after the slice would move the start
      // *backwards* by the overlap, because the sliced buffer is only
      // OVERLAP characters long.
      bufferStart += buffer.length - OVERLAP;
      buffer = buffer.slice(-OVERLAP);
    } else {
      buffer = '';
      // Keep bufferStart at the position of the next would-be chunk; safer
      // to leave it as-is and let the next paragraph push it forward.
    }
  };

  /**
   * Finds where `needle` starts in the page text, searching only *after*
   * `from`.
   *
   * `raw.indexOf(needle)` finds the FIRST occurrence, which is the wrong
   * one whenever the text appears more than once — a repeated heading, a
   * boilerplate footer, a definition that is restated. The chunk would
   * then point at an earlier passage than the one it came from. Searching
   * forward from the current position keeps the offsets in order.
   */
  const findFrom = (needle: string, from: number): number => {
    const idx = raw.indexOf(needle, Math.max(0, from));
    return idx >= 0 ? idx : raw.indexOf(needle);
  };

  // The offset within the page text where the next paragraph is expected.
  let cursor = 0;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;

    const heading = detectHeading(trimmed);
    if (heading && buffer.length > 200) {
      flush();
      bufSection = heading.title;
      bufPage = heading.page ?? bufPage;
    } else if (heading) {
      bufSection = heading.title;
      bufPage = heading.page ?? bufPage;
    }

    if (trimmed.length > HARD_MAX) {
      // Split on sentence boundaries within the long paragraph.
      flush();
      const sentences = trimmed.split(/(?<=[.!?])\s+/);
      let chunkBuf = '';
      let chunkStart = bufferStart; // approx; will be corrected by pushChunk
      for (const s of sentences) {
        if (chunkBuf.length + s.length > HARD_MAX) {
          pushChunk(chunkBuf, chunkStart);
          chunkBuf = chunkBuf.slice(-OVERLAP) + s + ' ';
          const found = findFrom(chunkBuf.trim(), cursor);
          chunkStart = (input.page_start_offset ?? 0) + found;
          cursor = found + chunkBuf.trim().length;
        } else {
          chunkBuf += s + ' ';
        }
      }
      if (chunkBuf.trim()) {
        pushChunk(chunkBuf, bufferStart);
      }
      // Reset buffer to empty after a long-paragraph flush; the page-level
      // offset is captured by the next iteration.
      buffer = '';
      const paraIdx = findFrom(trimmed, cursor);
      bufferStart = (input.page_start_offset ?? 0) + paraIdx + trimmed.length;
      cursor = paraIdx + trimmed.length;
      continue;
    }

    if (buffer.length + trimmed.length + 2 > SOFT_MAX) {
      flush();
    }
    if (!buffer) {
      // Re-anchor bufferStart at the start of this paragraph within the page.
      const paraIdx = findFrom(trimmed, cursor);
      bufferStart = (input.page_start_offset ?? 0) + paraIdx;
      cursor = paraIdx;
    }
    buffer += (buffer ? '\n\n' : '') + trimmed;
    cursor += trimmed.length + 2;
  }
  flush();

  if (out.length === 0) return [];
  return out;
}

const HEADING_RE =
  /^(?:(?:#{1,6}\s+)|(?:[A-Z][A-Z0-9 \-:,]{2,80}$)|(?:\d+(?:\.\d+)*\s+[A-Z][^\n]{2,80})|(?:Chapter\s+\d+))/;

function detectHeading(text: string): { title: string; page?: number } | null {
  const firstLine = text.split('\n')[0].trim();
  if (HEADING_RE.test(firstLine) && firstLine.length < 120) {
    const cleaned = firstLine.replace(/^#+\s*/, '').trim();
    return { title: cleaned };
  }
  return null;
}
