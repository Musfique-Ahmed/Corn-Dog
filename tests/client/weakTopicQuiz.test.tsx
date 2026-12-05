import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { pickWeakTopic } from '@/lib/weakTopicSeed';

/**
 * F4-T16 (1) — "Quiz me on weak topics" was a no-op.
 *
 * The card dispatched the string 'Quiz me on weak topics'; the handler
 * matched only 'Quiz me', fell through to a prompt ternary that
 * produced '', and returned. The button did nothing at all.
 *
 * The properties are asserted on behaviour, not on the shape of the
 * source.
 */

// ---------------------------------------------------------------------------
// 1. "Quiz me on weak topics"
// ---------------------------------------------------------------------------

describe('the weak-topic quiz', () => {
  it('picks the weakest topic', () => {
    const seed = pickWeakTopic([
      { topic: 'Cardiology', reason: 'low accuracy' },
      { topic: 'Pharmacology', reason: 'low accuracy' },
    ]);
    expect(seed).toEqual({ topic: 'Cardiology', switchTab: 'general' });
  });

  it('prefers a genuine weak topic over the "General" placeholder', () => {
    // The server appends 'General' when there is not enough data to
    // judge anything. It is a fallback, not a weakness.
    const seed = pickWeakTopic([
      { topic: 'General', reason: 'not enough practice data' },
    ]);
    expect(seed).toEqual({ topic: 'General', switchTab: 'general' });

    const withReal = pickWeakTopic([
      { topic: 'General', reason: 'not enough practice data' },
      { topic: 'Neurology', reason: 'low accuracy' },
    ]);
    expect(withReal?.topic).toBe('Neurology');
  });

  it('has nothing to seed when there are no weak topics', () => {
    expect(pickWeakTopic([])).toBeNull();
  });

  it('is dispatched by the hero card under the name the handler matches', async () => {
    // The defect was a NAME MISMATCH: the card dispatched
    // 'Quiz me on weak topics' and the handler matched 'Quiz me'. This
    // pins that the string the card sends is the string the handler
    // listens for.
    const { ChatMessageList } = await import('@/components/chat/ChatMessageList');
    const onSuggestedAction = vi.fn();

    render(
      <ChatMessageList
        messages={[]}
        assistant={null}
        prefs={{ theme: 'light', show_confidence: true, audiobook_enabled: false } as any}
        chatId="c-1"
        ollamaOk
        onOpenSource={() => {}}
        onSuggestedAction={onSuggestedAction}
        onPickDraft={() => {}}
      />
    );

    const user = userEvent.setup();
    await user.click(screen.getByText(/quiz me on weak topics/i));

    expect(onSuggestedAction).toHaveBeenCalledWith('Quiz me on weak topics');
  });
});
