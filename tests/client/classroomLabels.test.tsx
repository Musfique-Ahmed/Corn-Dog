import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';

import { AssignedFeedSection } from '@/components/practice/AssignedFeedSection';
import { ToastProvider } from '@/components/common/Toaster';
import { AssignmentsPage } from '@/pages/teacher/AssignmentsPage';

/** Labels that said something untrue: "Score 0%", and "Nobody has joined". */

const cohort = { id: 'c1', name: 'Year 3' };
vi.mock('@/context/SessionContext', async (original) => ({
  ...(await original<object>()),
  useSession: () => ({ cohorts: [cohort], user: { id: 't', name: 'T', role: 'teacher' } }),
}));
vi.mock('@/context/CohortContext', async (original) => ({
  ...(await original<object>()),
  useCohort: () => ({ cohorts: [cohort], cohort, active: cohort, activeCohort: cohort, activeCohortId: 'c1', cohortId: 'c1' }),
}));

let students: () => Promise<Response>;
const json = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { ok: true, data } : { ok: false, error: 'down' }), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  );
const feedItem = (title: string, score: number | null) => ({
  assignment: { id: title, title, topic: 't', question_type: 'short_answer', difficulty: 'easy', practice_question_id: 'q' },
  teacher_name: 'T',
  cohort_name: 'C',
  progress: { attempt_count: 1, completed_at: '2026-01-01', score, best_score: score },
  badge: 'completed',
});

beforeEach(() => {
  vi.stubGlobal('fetch', (url: string) => {
    if (/assignments\/feed/.test(url)) return json([feedItem('Written', null), feedItem('Wrong', 0)]);
    if (/students/.test(url)) return students();
    return json([]);
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (node: React.ReactElement) => render(<ToastProvider>{node}</ToastProvider>);

describe('an assignment card', () => {
  it('gives a written answer no score, and a wrong answer 0%', async () => {
    show(<AssignedFeedSection />);
    expect(await screen.findByText('Answered, not graded · 1 attempt')).toBeTruthy();
    expect(screen.getAllByText(/Score 0%/)).toHaveLength(1);
  });
});

describe('choosing students for an assignment', () => {
  const open = async () => {
    show(<AssignmentsPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: /New assignment/ }))[0]);
    fireEvent.change(screen.getByLabelText('For'), { target: { value: 'individual' } });
  };

  it('does not say nobody joined while the list loads', async () => {
    students = () => new Promise(() => undefined);
    await open();
    expect(screen.getByText('Loading your students…')).toBeTruthy();
    expect(screen.queryByText(/Nobody has joined/)).toBeNull();
  });

  it('says so when the list fails, and tries again', async () => {
    students = () => json(null, 500);
    await open();
    expect(await screen.findByText(/Could not load your students/)).toBeTruthy();
    students = () => json([{ id: 's1', name: 'Nadia', cohort_id: 'c1' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Nadia')).toBeTruthy();
  });

  it('says nobody joined only when that is true', async () => {
    students = () => json([]);
    await open();
    expect(await screen.findByText('Nobody has joined this class yet.')).toBeTruthy();
  });
});

it('questions are not set in the grey capitals of section labels', () => {
  const css = fs.readFileSync(path.resolve('client/src/styles/global.css'), 'utf8');
  const rule = css.match(/\.page h2\.question-title \{[^}]*\}/)?.[0] ?? '';
  expect(rule).toContain('text-transform: none');
  for (const tab of ['FocusedQuestionTab', 'GeneralTab']) {
    const tsx = fs.readFileSync(path.resolve(`client/src/pages/practice/${tab}.tsx`), 'utf8');
    expect(tsx).toMatch(/<h2 className="question-title">\s*\{question\.question\}/);
  }
});
