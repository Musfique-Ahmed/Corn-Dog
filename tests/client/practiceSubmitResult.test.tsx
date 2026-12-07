import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { api } from '@/lib/api';
import { GeneralTab } from '@/pages/practice/GeneralTab';
import type { PracticeAttempt, PracticeQuestion, Resource } from '@shared/types';

/**
 * F4-T14 — answering a question produced NO feedback.
 *
 * The defect: the practice question view (`QuestionView` in
 * `client/src/pages/practice/GeneralTab.tsx`) submitted the attempt
 * ITSELF. It called `api.submitAttempt` directly, kept the attempt in
 * its own local state, and **never called the `onSubmit` handler it
 * was given**.
 *
 * Two consequences, both invisible to the automated suites:
 *
 *   1. The tab's `submit` handler — the one that moves the page to the
 *      RESULT view, the "Correct" / "Not quite" card with the score
 *      and the explanation — was never reached. `ResultView` was
 *      unreachable code. A student answered a question and the page
 *      sat there: the answer card greyed out, no score, no
 *      explanation, no "Correct" banner.
 *
 *   2. A failed submit was an **unhandled promise rejection**. The
 *      view's own submit handler had no `catch`, so the error escaped
 *      as an unhandled rejection and the user was told nothing.
 *
 * The properties pinned here:
 *
 *   1. Submitting an answer reaches the RESULT view.
 *   2. The result view shows whether the answer was correct.
 *   3. The result view shows the correct answer and the explanation.
 *   4. A failed submit shows the failure — and it is NOT an unhandled
 *      rejection.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const QUESTION: PracticeQuestion = {
  id: 'q-1',
  user_id: 'u-1',
  pool_type: 'ai',
  resource_id: null,
  topic: 'Cardiac cycle phases',
  difficulty: 'medium',
  question_type: 'mcq',
  question: 'Which of the following best describes the two phases of the cardiac cycle?',
  options: [
    'A. Systole and diastole',
    'B. Inflow and outflow',
    'C. Depolarisation and repolarisation',
  ],
  correct_answer: 'A',
  explanation: 'Systole is contraction, diastole is relaxation. [1]',
  source_chunk_ids: [],
  why_this_matters: 'It is the basis of auscultation.',
  exam_years: [],
  frequency: 0,
  probability: 0,
  importance: 0,
  most_recent_year: null,
  created_at: '2026-11-01T00:00:00.000Z',
} as unknown as PracticeQuestion;

const ATTEMPT = {
  id: 'a-1',
  question_id: 'q-1',
  user_id: 'u-1',
  answer: 'A',
  correct: true,
  score: 1,
  response_time: 2500,
  attempted_at: '2026-11-01T00:00:00.000Z',
} as unknown as PracticeAttempt;

const RESOURCES: Resource[] = [];

/**
 * Renders the general practice tab with the API double in place.
 */
function renderTab() {
  return render(
    <GeneralTab
      resources={RESOURCES}
      resourcesLoaded
      resourceIds={[]}
      setResourceIds={() => {}}
      topic="Cardiac cycle phases"
      setTopic={() => {}}
      difficulty="medium"
      setDifficulty={() => {}}
      questionType="mcq"
      setQuestionType={() => {}}
      recent={[]}
    />
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// The result view is reachable
// ---------------------------------------------------------------------------

describe('answering a practice question', () => {
  it('reaches the result view with the verdict', async () => {
    const submit = vi.spyOn(api, 'submitAttempt').mockResolvedValue(ATTEMPT);
    vi.spyOn(api, 'generateQuestion').mockResolvedValue(QUESTION);
    const user = userEvent.setup();

    renderTab();

    // Generate the question.
    await user.click(screen.getByRole('button', { name: /generate question/i }));
    await waitFor(() => {
      expect(screen.getByText(/two phases of the cardiac cycle/i)).toBeInTheDocument();
    });

    // Pick option A, then submit.
    await user.click(screen.getByRole('button', { name: /systole and diastole/i }));
    await user.click(screen.getByRole('button', { name: /submit answer/i }));

    await waitFor(() => {
      expect(screen.getByTestId('practice-result-card')).toBeInTheDocument();
    });

    expect(submit).toHaveBeenCalledWith('q-1', 'A', expect.any(Number));
    // The verdict banner.
    expect(screen.getByText('Correct')).toBeInTheDocument();
  });

  it('shows the correct answer and the explanation on the result view', async () => {
    vi.spyOn(api, 'submitAttempt').mockResolvedValue(ATTEMPT);
    vi.spyOn(api, 'generateQuestion').mockResolvedValue(QUESTION);
    const user = userEvent.setup();

    renderTab();
    await user.click(screen.getByRole('button', { name: /generate question/i }));
    await waitFor(() => {
      expect(screen.getByText(/two phases of the cardiac cycle/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /systole and diastole/i }));
    await user.click(screen.getByRole('button', { name: /submit answer/i }));

    await waitFor(() => {
      expect(screen.getByTestId('practice-result-card')).toBeInTheDocument();
    });
    expect(screen.getByText('Your answer')).toBeInTheDocument();
    expect(screen.getByText('Correct answer')).toBeInTheDocument();
    expect(screen.getByText(/Systole is contraction, diastole is relaxation/)).toBeInTheDocument();
  });

  it('reports an incorrect answer as "Not quite"', async () => {
    vi.spyOn(api, 'submitAttempt').mockResolvedValue({
      ...ATTEMPT,
      correct: false,
      score: 0,
      answer: 'B',
    } as unknown as PracticeAttempt);
    vi.spyOn(api, 'generateQuestion').mockResolvedValue(QUESTION);
    const user = userEvent.setup();

    renderTab();
    await user.click(screen.getByRole('button', { name: /generate question/i }));
    await waitFor(() => {
      expect(screen.getByText(/two phases of the cardiac cycle/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /inflow and outflow/i }));
    await user.click(screen.getByRole('button', { name: /submit answer/i }));

    await waitFor(() => {
      expect(screen.getByText('Not quite')).toBeInTheDocument();
    });
  });

  it('shows the failure when the submit is refused, and does not leave an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      vi.spyOn(api, 'submitAttempt').mockRejectedValue(new Error('submit refused (500)'));
      vi.spyOn(api, 'generateQuestion').mockResolvedValue(QUESTION);
      const user = userEvent.setup();

      renderTab();
      await user.click(screen.getByRole('button', { name: /generate question/i }));
      await waitFor(() => {
        expect(screen.getByText(/two phases of the cardiac cycle/i)).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: /systole and diastole/i }));
      await user.click(screen.getByRole('button', { name: /submit answer/i }));

      // The failure is reported on the page.
      await waitFor(() => {
        expect(screen.getByText(/submit refused/i)).toBeInTheDocument();
      });
      // And the page did not move to the result view.
      expect(screen.queryByTestId('practice-result-card')).not.toBeInTheDocument();

      // Give the microtask queue a chance to surface a rejection.
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
