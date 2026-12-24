import { answerText } from '@/lib/answerText';
import React, { useEffect, useState } from 'react';
import type { PracticeAttempt, PracticeQuestion } from '@shared/types';
import { api } from '@/lib/api';
import { Icons } from '@/components/common/Icon';
import { Banner, Button, Card, Skeleton } from '@/components/ui';
import { PracticeAnswerCard } from '@/components/practice/PracticeAnswerCard';
import { QUESTION_TYPE_LABELS } from '@/lib/labels';

/**
 * A single question, opened by deep link.
 *
 * `#/practice/<questionId>` is what the assigned-practice feed links to.
 * The router used to throw the id away and render the practice shell
 * instead, so a student who clicked "open" on an assignment landed on
 * the general-practice config form with no sign of the question they
 * had chosen.
 *
 * This tab fetches that one question by id and renders it through the
 * same `PracticeAnswerCard` the general tab uses, so the answer
 * controls and the grading behave identically.
 */
interface Props {
  questionId: string;
}

type View =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'question'; question: PracticeQuestion; startedAt: number }
  | { kind: 'result'; question: PracticeQuestion; attempt: PracticeAttempt; userAnswer: unknown };

export function FocusedQuestionTab({ questionId }: Props) {
  const [view, setView] = useState<View>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setView({ kind: 'loading' });
    api
      .fetchQuestionDetail(questionId)
      .then((q) => {
        if (!cancelled) setView({ kind: 'question', question: q, startedAt: Date.now() });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : 'Could not load this question.';
        setView({ kind: 'error', message });
      });
    return () => {
      cancelled = true;
    };
  }, [questionId]);

  if (view.kind === 'loading') {
    return (
      <Card padded="lg" as="section">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'flex-start' }}>
          <Skeleton w={120} h={14} />
          <Skeleton w="100%" h={20} />
          <Skeleton w="92%" h={20} />
          <Skeleton w="80%" h={20} />
        </div>
      </Card>
    );
  }

  if (view.kind === 'error') {
    return (
      <div data-testid="focused-question-error">
        <Banner tone="danger">{view.message}</Banner>
        <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
          <Button variant="ghost" onClick={() => (window.location.hash = '#/practice')}>
            Back to practice
          </Button>
        </div>
      </div>
    );
  }

  if (view.kind === 'question') {
    return (
      <FocusedQuestion
        question={view.question}
        startedAt={view.startedAt}
        onDone={(question, attempt, userAnswer) =>
          setView({ kind: 'result', question, attempt, userAnswer })
        }
        onError={(message) => setView({ kind: 'error', message })}
      />
    );
  }

  return (
    <FocusedResult
      question={view.question}
      attempt={view.attempt}
      userAnswer={view.userAnswer}
    />
  );
}

/* ---------- the question ---------- */

interface QProps {
  question: PracticeQuestion;
  startedAt: number;
  onDone: (question: PracticeQuestion, attempt: PracticeAttempt, userAnswer: unknown) => void;
  onError: (message: string) => void;
}

function FocusedQuestion({ question: asked, startedAt, onDone, onError }: QProps) {
  const [question, setQuestion] = useState(asked);
  const pool = question.pool_type ?? 'ai';
  const isShort = question.question_type === 'short_answer';
  const [reveal, setReveal] = useState(false);
  const [submitted, setSubmitted] = useState<PracticeAttempt | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setReveal(false);
    setSubmitted(null);
  }, [question.id]);

  async function handleSubmit(answer: unknown) {
    setSubmitting(true);
    try {
      const attempt = await api.submitAttempt(question.id, answer, Date.now() - startedAt);
      // An assigned question only carries its answer once it has been answered.
      const full = question.correct_answer == null ? await api.fetchQuestionDetail(question.id) : question;
      setQuestion(full);
      setSubmitted(attempt);
      window.dispatchEvent(new CustomEvent('trustcal:refresh-intelligence'));
      if (isShort) {
        setReveal(true);
      } else {
        onDone(full, attempt, answer);
      }
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Could not submit answer.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card padded="lg" as="section" data-testid="focused-question-card">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className={`pool-badge pool-badge--${pool}`}>
              {pool === 'exam' ? 'Exam' : 'AI-Generated'}
            </span>
            <span className="subtle" style={{ fontSize: 13 }}>
              {QUESTION_TYPE_LABELS[question.question_type]} · {question.difficulty ?? 'medium'}
              {question.topic ? ` · ${question.topic}` : ''}
            </span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => (window.location.hash = '#/practice')}
            leftIcon={<Icons.ArrowLeft size={14} />}
          >
            Back
          </Button>
        </div>

        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: 1.4 }}>
          {question.question}
        </h2>

        {!reveal ? (
          <PracticeAnswerCard
            question={question}
            onSubmit={handleSubmit}
            afterSubmit={!!submitted}
            onReveal={isShort && submitted ? () => setReveal(true) : undefined}
          />
        ) : (
          <div className="practice-answer-card">
            <div className="subtle" style={{ fontSize: 12 }}>
              Model answer
            </div>
            <div style={{ fontSize: 15, lineHeight: 1.5, marginTop: 4 }}>
              {answerText(question.correct_answer, question)}
            </div>
            {question.explanation && (
              <>
                <div className="subtle" style={{ fontSize: 12, marginTop: 12 }}>
                  Explanation
                </div>
                <div style={{ fontSize: 14, lineHeight: 1.5, marginTop: 4 }}>
                  {question.explanation}
                </div>
              </>
            )}
            {submitted && (
              <div className="subtle" style={{ fontSize: 12, marginTop: 8 }}>
                Submitted ·{' '}
                {submitted.correct === null
                  ? 'not auto-graded'
                  : submitted.correct
                  ? 'correct'
                  : 'incorrect'}
              </div>
            )}
            <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="primary" onClick={() => onDone(question, submitted!, undefined)}>
                See result
              </Button>
            </div>
          </div>
        )}

        {submitting && <div className="subtle">Submitting…</div>}
      </div>
    </Card>
  );
}

/* ---------- the result ---------- */

interface RProps {
  question: PracticeQuestion;
  attempt: PracticeAttempt;
  userAnswer: unknown;
}

function FocusedResult({ question, attempt, userAnswer }: RProps) {
  const correct = attempt.correct === true;
  const ungraded = attempt.correct === null;
  const bannerTone: 'success' | 'danger' | 'warning' = ungraded
    ? 'warning'
    : correct
    ? 'success'
    : 'danger';
  const headline = ungraded ? 'Submitted (not auto-graded)' : correct ? 'Correct' : 'Not quite';

  return (
    <Card padded="lg" as="section" data-testid="focused-question-result">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Banner tone={bannerTone}>
          <strong style={{ fontSize: 16 }}>{headline}</strong>
          <span className="subtle" style={{ marginLeft: 8, fontSize: 13 }}>
            {ungraded
              ? 'See model answer below'
              : `Score: ${Math.round((attempt.score ?? 0) * 100)}%`}
            {attempt.response_time ? ` · ${(attempt.response_time / 1000).toFixed(1)}s` : ''}
          </span>
        </Banner>

        <div
          style={{
            background: 'var(--surface-secondary)',
            padding: 12,
            borderRadius: 'var(--radius-sm)',
          }}
        >
          <div className="subtle" style={{ fontSize: 13 }}>
            Your answer
          </div>
          <div style={{ marginTop: 4 }}>{answerText(userAnswer, question)}</div>
        </div>

        <div
          style={{ background: 'var(--accent-soft)', padding: 12, borderRadius: 'var(--radius-sm)' }}
        >
          <div className="subtle" style={{ fontSize: 13 }}>
            Correct answer
          </div>
          <div style={{ marginTop: 4 }}>
            <strong>{answerText(question.correct_answer, question)}</strong>
          </div>
        </div>

        {question.explanation && (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div className="subtle" style={{ fontSize: 13, marginBottom: 6 }}>
              Explanation
            </div>
            <div style={{ lineHeight: 1.5 }}>{question.explanation}</div>
          </div>
        )}

        <div className="disclaimer">
          Educational use only. Verify important information against your course materials and
          authoritative medical references.
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <Button variant="primary" onClick={() => (window.location.hash = '#/practice')}>
            Back to practice
          </Button>
        </div>
      </div>
    </Card>
  );
}
