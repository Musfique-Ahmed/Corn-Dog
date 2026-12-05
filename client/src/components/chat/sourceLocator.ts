import type { SourceAttribution } from '@shared/types';

/**
 * The locator for a source — *where* in the resource the material came
 * from. This is the product's second promise, after the answer itself:
 * "Every answer. Every source. Every page."
 *
 * It used to be a fragment of a metadata line —
 * `{resource_type} · Page {page_number ?? '?'}` — 12px grey text below
 * the resource name. A reader who wanted to check the answer had to
 * find the page number in a line of small print, and a source with no
 * page number rendered the literal string "Page ?", which reads like a
 * broken value rather than an honest "this source has no page".
 *
 * The locator is now a first-class chip beside the evidence-kind chip,
 * and it says the most precise thing the record actually carries:
 *
 *   1. `page_label` — the human label persisted at ingest time
 *      ("Page 412", "Slide 7", "Chapter 3"). Authoritative when set.
 *   2. `page_number` — the numeric page, when there is no label.
 *   3. `seek_seconds` — a timestamp into a video, formatted as
 *      `m:ss`.
 *   4. `section` — a heading or section name for a document with no
 *      pagination.
 *   5. Nothing — the locator is omitted entirely rather than showing a
 *      placeholder. A source that genuinely has no locator is a fact
 *      about the source, and hiding it behind "Page ?" hid a fact.
 */
export interface SourceLocator {
  /** The text to show on the chip. */
  label: string;
  /**
   * What kind of locator it is. The chip's icon and title follow from
   * this, so "Page 12" and "4:31" do not claim to be the same sort of
   * thing.
   */
  kind: 'page' | 'time' | 'section';
  /** The accessible description of the locator, for a title attribute. */
  title: string;
}

/**
 * Formats a number of seconds as `m:ss`, or `h:mm:ss` past an hour.
 */
export function formatTimeSeconds(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return hh > 0
    ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
    : `${mm}:${String(ss).padStart(2, '0')}`;
}

/**
 * The source's locator, or null when the record carries none.
 */
export function sourceLocator(s: SourceAttribution): SourceLocator | null {
  if (s.page_label && s.page_label.trim()) {
    return {
      label: s.page_label.trim(),
      kind: 'page',
      title: `Cited location: ${s.page_label.trim()}`,
    };
  }
  if (s.page_number != null && s.page_number > 0) {
    return {
      label: `Page ${s.page_number}`,
      kind: 'page',
      title: `Cited location: page ${s.page_number}`,
    };
  }
  if (s.seek_seconds != null && s.seek_seconds >= 0) {
    const label = formatTimeSeconds(s.seek_seconds);
    return {
      label,
      kind: 'time',
      title: `Cited location: ${label} into the video`,
    };
  }
  if (s.section && s.section.trim()) {
    return {
      label: s.section.trim(),
      kind: 'section',
      title: `Cited location: ${s.section.trim()}`,
    };
  }
  return null;
}
