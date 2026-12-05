import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

import type { Message, SourceAttribution } from '@shared/types';
import { AssistantMessage } from '@/components/chat/AssistantMessage';
import { AudiobookProvider } from '@/components/audiobook/AudiobookContext';
import { ToastProvider } from '@/components/common/Toaster';
import { sourceLocator, formatTimeSeconds } from '@/components/chat/sourceLocator';

/**
 * The source locator — *where* in a resource the cited material came
 * from.
 *
 * The defect: the locator was a fragment of a metadata line,
 * `{resource_type} · Page {page_number ?? '?'}`, set in 12px grey text
 * under the resource name. Three things were wrong with it.
 *
 *   1. It was the least prominent thing on the row, while the
 *      product's promise is "Every answer. Every source. Every page."
 *      A page number a reader has to hunt for is not a page number a
 *      reader checks.
 *   2. It rendered the literal string "Page ?" for a source with no
 *      page. "?" reads like a broken value, not like an honest "this
 *      source has no page".
 *   3. The persisted source rows and the live source rows computed
 *      the locator *differently*: the live rows preferred
 *      `page_label`, then `page_number`, then a video timestamp; the
 *      persisted rows showed `Page N` or nothing at all — so the same
 *      source read differently before and after a reload, and a video
 *      source lost its timestamp entirely on reload.
 *
 * The properties pinned here:
 *
 *   1. The persisted row renders the locator as a chip, beside the
 *      evidence chip.
 *   2. `page_label` wins — it is the human label persisted at ingest
 *      time.
 *   3. `page_number` is the fallback when there is no label.
 *   4. A video's `seek_seconds` is the fallback when there is no
 *      page, formatted as `m:ss`.
 *   5. `section` is the last fallback.
 *   6. A source with no locator renders *no* locator — never "Page ?".
 *   7. The live and the persisted rows agree, because they share one
 *      helper.
 */

/**
 * An attribution with everything but its locator.
 */
function attribution(overrides: Partial<SourceAttribution> = {}): SourceAttribution {
  return {
    resource_id: 'r-1',
    resource_name: 'Guyton and Hall',
    resource_type: 'textbook',
    chunk_id: 'c-1',
    page_number: null,
    section: null,
    excerpt: 'The stroke volume is the volume of blood pumped by the ventricle.',
    relevance_score: 0.91,
    ...overrides,
  };
}

/**
 * A message carrying the given sources.
 */
function messageWith(sources: SourceAttribution[]): Message {
  return {
    id: 'm-1',
    chat_id: 'ch-1',
    role: 'assistant',
    content: 'The stroke volume is the volume of blood pumped by the ventricle [1].',
    created_at: '2026-01-01T00:00:00.000Z',
    generation_meta: { sources },
  } as Message;
}

/**
 * Renders an assistant message with the given sources.
 */
function renderMessage(sources: SourceAttribution[]) {
  return render(
    <AudiobookProvider>
      <ToastProvider>
        <AssistantMessage message={messageWith(sources)} chatId="ch-1" />
      </ToastProvider>
    </AudiobookProvider>
  );
}

// ---------------------------------------------------------------------------
// The locator chip on the source row
// ---------------------------------------------------------------------------

describe('the locator chip', () => {
  it('renders the page number as a chip on the source row', () => {
    renderMessage([attribution({ page_number: 42 })]);

    // The locator is now its own element, not a line of small print.
    const locator = screen.getByText('Page 42');
    expect(locator).toBeInTheDocument();
    expect(locator.closest('.chip')).not.toBeNull();
    expect(locator.closest('.chip')!.className).toContain('chip--locator');
  });

  it('renders beside the evidence chip, not in the metadata line', () => {
    renderMessage([attribution({ page_number: 42, source_kind: 'direct' })]);

    expect(screen.getByText('Direct quote')).toBeInTheDocument();
    const locator = screen.getByText('Page 42');
    expect(locator.closest('.source-row__name')).not.toBeNull();
  });

  it('prefers the human page label over the page number', () => {
    renderMessage([attribution({ page_label: 'Slide 7', page_number: 42 })]);

    expect(screen.getByText('Slide 7')).toBeInTheDocument();
    expect(screen.queryByText('Page 42')).not.toBeInTheDocument();
  });

  it('falls back to the page number when there is no label', () => {
    renderMessage([attribution({ page_number: 42 })]);

    expect(screen.getByText('Page 42')).toBeInTheDocument();
  });

  it('renders a video timestamp as the locator', () => {
    renderMessage([
      attribution({ resource_type: 'youtube', seek_seconds: 271, page_number: null }),
    ]);

    expect(screen.getByText('4:31')).toBeInTheDocument();
  });

  it('falls back to the section when there is no page', () => {
    renderMessage([attribution({ section: 'Haemodynamics' })]);

    expect(screen.getByText('Haemodynamics')).toBeInTheDocument();
  });

  it('renders no locator at all when the source has none', () => {
    // The defect: this row used to read "textbook · Page ?". A
    // question mark reads like a broken value; omitting the locator
    // says the truth — this source has no page.
    renderMessage([attribution()]);

    expect(screen.queryByText(/Page \?/)).not.toBeInTheDocument();
    expect(document.querySelector('.chip--locator')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The helper
// ---------------------------------------------------------------------------

describe('the locator helper', () => {
  it('returns the page label when the record carries one', () => {
    const locator = sourceLocator(attribution({ page_label: 'Page 412', page_number: 7 }));
    expect(locator).not.toBeNull();
    expect(locator!.label).toBe('Page 412');
    expect(locator!.kind).toBe('page');
  });

  it('returns the page number when there is no label', () => {
    const locator = sourceLocator(attribution({ page_number: 7 }));
    expect(locator).not.toBeNull();
    expect(locator!.label).toBe('Page 7');
    expect(locator!.kind).toBe('page');
  });

  it('returns a timestamp for a video source', () => {
    const locator = sourceLocator(attribution({ seek_seconds: 90 }));
    expect(locator).not.toBeNull();
    expect(locator!.label).toBe('1:30');
    expect(locator!.kind).toBe('time');
  });

  it('returns the section as the last resort', () => {
    const locator = sourceLocator(attribution({ section: 'Cardiac output' }));
    expect(locator).not.toBeNull();
    expect(locator!.label).toBe('Cardiac output');
    expect(locator!.kind).toBe('section');
  });

  it('returns null when the record carries no locator', () => {
    expect(sourceLocator(attribution())).toBeNull();
  });

  it('ignores an empty or whitespace-only label', () => {
    // A label of "   " is not a label. It must fall through to the
    // page number rather than rendering a chip that says nothing.
    const locator = sourceLocator(attribution({ page_label: '   ', page_number: 7 }));
    expect(locator).not.toBeNull();
    expect(locator!.label).toBe('Page 7');
  });

  it('treats a zero page number as no page', () => {
    // Page 0 is not a page. A record carrying 0 is a record with no
    // page, and "Page 0" would be a false claim.
    const locator = sourceLocator(attribution({ page_number: 0 }));
    expect(locator).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The timestamp format
// ---------------------------------------------------------------------------

describe('the timestamp format', () => {
  it('formats seconds as m:ss', () => {
    expect(formatTimeSeconds(0)).toBe('0:00');
    expect(formatTimeSeconds(9)).toBe('0:09');
    expect(formatTimeSeconds(71)).toBe('1:11');
    expect(formatTimeSeconds(599)).toBe('9:59');
  });

  it('formats past an hour as h:mm:ss', () => {
    expect(formatTimeSeconds(3661)).toBe('1:01:01');
  });

  it('does not render a negative time', () => {
    expect(formatTimeSeconds(-5)).toBe('0:00');
  });
});
