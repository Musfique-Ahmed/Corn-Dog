import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

import type { Message, SourceAttribution } from '@shared/types';
import { AssistantMessage } from '@/components/chat/AssistantMessage';
import { AudiobookProvider } from '@/components/audiobook/AudiobookContext';
import { ToastProvider } from '@/components/common/Toaster';
import { labelForSourceKind } from '@/components/chat/sourceKind';

/**
 * F4-T4 — the chip tells the reader what it is looking at.
 *
 * The defect: the evidence chip has always been able to say "Direct
 * quote", "Paraphrase", "Synthesis" or "Secondary"
 * (`client/src/components/chat/sourceKind.ts`), but there was nothing
 * behind it. The server stored the excerpt and nothing else, so
 * `source_kind` was never set, the client's read fell through to its
 * default, and **every** attribution in the application read as a
 * direct quote.
 *
 * A paraphrase labelled as a quote is a misattribution the reader
 * has no way to detect: the chip is the only thing that says which
 * it is, and it was always wrong in the same direction.
 *
 * The properties pinned here:
 *
 *   1. An attribution recorded as a paraphrase renders the paraphrase
 *      chip.
 *   2. An attribution recorded as a direct quote renders the quote
 *      chip.
 *   3. An attribution recorded without the kind renders the default
 *      chip — the record predates the column, and it was a quote.
 *   4. An attribution recorded with a kind the client does not
 *      recognise renders the default chip rather than a blank one.
 */

/**
 * An attribution with everything but its kind.
 */
function attribution(overrides: Partial<SourceAttribution> = {}): SourceAttribution {
  return {
    resource_id: 'r-1',
    resource_name: 'Guyton and Hall',
    resource_type: 'textbook',
    chunk_id: 'c-1',
    page_number: 42,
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
 *
 * The audiobook and toast providers are mounted because the message
 * reads both.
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
// The chip
// ---------------------------------------------------------------------------

describe('the evidence chip', () => {
  it('renders the paraphrase chip for a paraphrase', () => {
    renderMessage([attribution({ source_kind: 'paraphrase' })]);

    expect(screen.getByText('Paraphrase')).toBeInTheDocument();
    expect(screen.queryByText('Direct quote')).not.toBeInTheDocument();
  });

  it('renders the quote chip for a direct quote', () => {
    renderMessage([attribution({ source_kind: 'direct' })]);

    expect(screen.getByText('Direct quote')).toBeInTheDocument();
    expect(screen.queryByText('Paraphrase')).not.toBeInTheDocument();
  });

  it('renders the default chip when the record carries no kind', () => {
    // A record written before the column existed. It was a quote, so
    // it keeps reading as one.
    renderMessage([attribution()]);

    expect(screen.getByText('Direct quote')).toBeInTheDocument();
  });

  it('renders the default chip for a kind it does not recognise', () => {
    // The server's CHECK constraint limits the column to four values,
    // but a record could carry one the client has not learned yet.
    // A blank chip would be worse than the default.
    renderMessage([
      attribution({ source_kind: 'unknown-kind' as SourceAttribution['source_kind'] }),
    ]);

    expect(screen.getByText('Direct quote')).toBeInTheDocument();
  });

  it('renders a chip for each source', () => {
    renderMessage([
      attribution({ source_kind: 'direct', resource_id: 'r-1' }),
      attribution({ source_kind: 'paraphrase', resource_id: 'r-2' }),
      attribution({ source_kind: 'secondary', resource_id: 'r-3' }),
    ]);

    expect(screen.getByText('Direct quote')).toBeInTheDocument();
    expect(screen.getByText('Paraphrase')).toBeInTheDocument();
    expect(screen.getByText('Secondary')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// The mapping itself
// ---------------------------------------------------------------------------

describe('the label mapping', () => {
  it('maps each kind to its own label', () => {
    expect(labelForSourceKind(attribution({ source_kind: 'direct' })).label).toBe(
      'Direct quote'
    );
    expect(labelForSourceKind(attribution({ source_kind: 'paraphrase' })).label).toBe(
      'Paraphrase'
    );
    expect(labelForSourceKind(attribution({ source_kind: 'synthesis' })).label).toBe(
      'Synthesis'
    );
    expect(labelForSourceKind(attribution({ source_kind: 'secondary' })).label).toBe(
      'Secondary'
    );
  });

  it('gives each kind its own chip variant', () => {
    const variants = (
      ['direct', 'paraphrase', 'synthesis', 'secondary'] as const
    ).map((k) => labelForSourceKind(attribution({ source_kind: k })).variant);
    expect(new Set(variants).size).toBe(4);
  });

  it('falls back to the direct-quote label when the kind is absent', () => {
    expect(labelForSourceKind(attribution()).label).toBe('Direct quote');
    expect(labelForSourceKind(attribution()).variant).toBe('evidence-direct');
  });
});
