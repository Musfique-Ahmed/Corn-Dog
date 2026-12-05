import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

/**
 * Multiple-choice options are labelled by position.
 *
 * The label used to be the option's first character, which broke in two
 * ways at once. "Vitamin A" and "Vitamin C" both got the letter "V", so
 * they shared a React key and were rendered as the same option; and
 * both submitted "V", so the server could not tell which one the
 * student picked. The server grades an MCQ by comparing that letter
 * against the stored `correct_answer` ("A"), so the letter has to be
 * the positional one.
 */

// ---------------------------------------------------------------------------
// Multiple-choice options are labelled by position
// ---------------------------------------------------------------------------

describe('the multiple-choice picker', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gives two options that start with the same letter different labels', async () => {
    const { PracticeAnswerCard } = await import('@/components/practice/PracticeAnswerCard');
    const onSubmit = vi.fn();

    render(
      <PracticeAnswerCard
        question={
          {
            id: 'q-1',
            question: 'Which vitamin deficiency causes scurvy?',
            question_type: 'mcq',
            options: ['A. Vitamin A', 'B. Vitamin C'],
            correct_answer: 'B',
          } as any
        }
        onSubmit={onSubmit}
      />
    );

    // The labels are positional. The old code took the option's first
    // character, so "A. Vitamin A" and "B. Vitamin C" would have been
    // labelled "A" and "B" — but an exam-pool question whose options
    // were "Vitamin A" and "Vitamin C" would both have been labelled
    // "V": the same React key, the same submitted answer, and two
    // options the student could not tell apart.
    expect(screen.getByText(/Vitamin A/)).toBeInTheDocument();
    expect(screen.getByText(/Vitamin C/)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /vitamin c/i }));
    await user.click(screen.getByRole('button', { name: /submit answer/i }));

    expect(onSubmit).toHaveBeenCalledWith('B');
  });

  it('submits the positional letter for options with no letter prefix', async () => {
    const { PracticeAnswerCard } = await import('@/components/practice/PracticeAnswerCard');
    const onSubmit = vi.fn();

    render(
      <PracticeAnswerCard
        question={
          {
            id: 'q-2',
            question: 'Which one?',
            question_type: 'mcq',
            options: ['Vitamin A', 'Vitamin C'],
            correct_answer: 'B',
          } as any
        }
        onSubmit={onSubmit}
      />
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /vitamin c/i }));
    await user.click(screen.getByRole('button', { name: /submit answer/i }));

    // 'B', not 'V'. The server grades by comparing this letter with
    // the stored `correct_answer`.
    expect(onSubmit).toHaveBeenCalledWith('B');
  });
});
