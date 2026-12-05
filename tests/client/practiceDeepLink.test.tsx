import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { parseHash } from '@/App';

/**
 * F4-T16 (2) — `#/practice/<questionId>` was dropped by the router.
 *
 * The id was thrown away, so an assignment's "open" link landed on the
 * general-practice config form instead of the question.
 *
 * The properties are asserted on behaviour, not on the shape of the
 * source.
 */

// ---------------------------------------------------------------------------
// The route keeps the question id
// ---------------------------------------------------------------------------

describe('the practice route', () => {
  it('keeps the question id from a deep link', () => {
    window.location.hash = '#/practice/abc-123';
    const route = parseHash();
    expect(route).toEqual({ name: 'practice', questionId: 'abc-123' });
  });

  it('has no question id on the bare practice route', () => {
    window.location.hash = '#/practice';
    const route = parseHash();
    expect(route).toEqual({ name: 'practice' });
  });

  it('does not mistake a trailing slash for an id', () => {
    window.location.hash = '#/practice/';
    const route = parseHash();
    expect(route).toEqual({ name: 'practice' });
  });

  it('strips a query string from the id', () => {
    window.location.hash = '#/practice/abc-123?tab=general';
    const route = parseHash();
    expect(route).toEqual({ name: 'practice', questionId: 'abc-123' });
  });

  it('still routes the other pages', () => {
    window.location.hash = '#/chat';
    expect(parseHash()).toEqual({ name: 'chat' });
    window.location.hash = '#/resources';
    expect(parseHash()).toEqual({ name: 'resources' });
  });
});

// ---------------------------------------------------------------------------
// The focused question tab loads and renders the question
// ---------------------------------------------------------------------------

describe('the focused question tab', () => {
  let api: typeof import('@/lib/api').api;

  beforeEach(async () => {
    window.localStorage.clear();
    api = (await import('@/lib/api')).api;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches the question by id and shows it', async () => {
    const fetchDetail = vi.spyOn(api, 'fetchQuestionDetail').mockResolvedValue({
      id: 'q-77',
      question: 'Which vitamin deficiency causes scurvy?',
      question_type: 'mcq',
      difficulty: 'easy',
      pool_type: 'exam',
      topic: 'Nutrition',
      options: ['Vitamin A', 'Vitamin C'],
      correct_answer: 'Vitamin C',
      explanation: 'Scurvy is caused by vitamin C deficiency.',
    } as any);

    const { FocusedQuestionTab } = await import('@/pages/practice/FocusedQuestionTab');
    render(<FocusedQuestionTab questionId="q-77" />);

    await waitFor(() => {
      expect(screen.getByTestId('focused-question-card')).toBeInTheDocument();
    });

    expect(fetchDetail).toHaveBeenCalledWith('q-77');
    expect(
      screen.getByText('Which vitamin deficiency causes scurvy?')
    ).toBeInTheDocument();
  });

  it('reports a question that could not be loaded, instead of spinning forever', async () => {
    vi.spyOn(api, 'fetchQuestionDetail').mockRejectedValue(new Error('Question not found'));

    const { FocusedQuestionTab } = await import('@/pages/practice/FocusedQuestionTab');
    render(<FocusedQuestionTab questionId="missing" />);

    await waitFor(() => {
      expect(screen.getByTestId('focused-question-error')).toBeInTheDocument();
    });
    expect(screen.getByText(/question not found/i)).toBeInTheDocument();
  });
});
