import React, { useEffect, useState } from 'react';
import type { PracticeAttempt, PracticeQuestion, QuestionType } from '@shared/types';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';
import { Modal } from '@/components/ui';
import { PracticeAnswerCard } from './PracticeAnswerCard';

interface Props {
  question: PracticeQuestion;
  onClose: () => void;
  onSubmitted?: (attempt: PracticeAttempt) => void;
}

const TYPE_LABEL: Record<QuestionType, string> = {
  mcq: 'Multiple choice',
  true_false: 'True / False',
  sba: 'Single best answer',
  short_answer: 'Short answer',
  clinical_reasoning: 'Clinical reasoning',
  viva: 'Viva voce',
  case_based: 'Case-based',
};

export function QuestionDetailModal({ question, onClose, onSubmitted }: Props) {
  const [reveal, setReveal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Phase V.E — capture the most recent attempt so we can render the
  // amber "Correct" celebration before the modal closes (and still
  // show it after close, while navigating to the next question).
  const [lastAttempt, setLastAttempt] = useState<PracticeAttempt | null>(null);

  useEffect(() => {
    // Fire-and-forget analytics on open.
    api.trackEvent('practice_question_detail_opened', {
      question_id: question.id,
      pool_type: question.pool_type ?? 'ai',
    });
  }, [question.id, question.pool_type]);

  async function submit(answer: unknown) {
    setSubmitting(true);
    try {
      const startedAt = Date.now();
      const attempt = await api.submitAttempt(question.id, answer, Date.now() - startedAt);
      setLastAttempt(attempt);
      onSubmitted?.(attempt);
    } finally {
      setSubmitting(false);
    }
  }

  const pool = question.pool_type ?? 'ai';
  const isShortAnswer = question.question_type === 'short_answer';
  // Show celebration when the server marked the attempt correct.
  // `correct === null` means the question isn't auto-graded (e.g. short answer).
  const celebration = lastAttempt?.correct === true;

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title="Question"
      className="question-detail-modal"
    >
      <div className="question-detail-modal__header">
        <div className="question-detail-modal__chips">
          <span className={`pool-badge pool-badge--${pool}`}>
            {pool === 'exam' ? 'Exam' : 'AI-Generated'}
          </span>
          <span className="question-detail-modal__chip">
            {TYPE_LABEL[question.question_type]}
          </span>
          {question.difficulty ? (
            <span className="question-detail-modal__chip">{question.difficulty}</span>
          ) : null}
          {question.topic ? (
            <span className="question-detail-modal__chip">{question.topic}</span>
          ) : null}
          {question.subtopic ? (
            <span className="question-detail-modal__chip subtle">{question.subtopic}</span>
          ) : null}
        </div>
      </div>

      <h3 className="question-detail-modal__prompt">{question.question}</h3>

      {pool === 'exam' && (
        <div className="question-detail-modal__stats">
          <Stat label="Importance" value={(question.importance ?? 0).toFixed(2)} />
          <Stat label="Probability" value={`${Math.round((question.probability ?? 0) * 100)}%`} />
          <Stat label="Frequency" value={`${question.frequency ?? 0}`} />
          <Stat label="Years" value={formatYears(question.exam_years)} />
          <Stat label="Most recent" value={question.most_recent_year ? String(question.most_recent_year) : '—'} />
        </div>
      )}

      {pool === 'ai' && question.why_this_matters && (
        <div className="question-detail-modal__why">
          <div className="caption">Why this matters</div>
          <p style={{ margin: 0 }}>{question.why_this_matters}</p>
        </div>
      )}

      {(question.resource_ids?.length ?? 0) > 0 && (
        <div className="question-detail-modal__sources">
          <div className="caption">Sources</div>
          <div className="chips-row">
            {question.resource_ids!.map((id) => (
              <span key={id} className="chip" title={id}>
                resource {id.slice(0, 8)}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Phase V.E — amber "Correct" celebration. The whole answer-celebration
          block is hidden until the user submits and the server returns
          correct=true. role="status" announces the moment to screen readers. */}
      {celebration && (
        <div className="answer-celebration" role="status" aria-live="polite">
          <Icons.Check size={20} />
          <span>Correct</span>
        </div>
      )}

      {!reveal ? (
        <PracticeAnswerCard
          question={question}
          onSubmit={submit}
          onReveal={isShortAnswer ? () => setReveal(true) : undefined}
        />
      ) : (
        <div className="question-detail-modal__reveal">
          <div className="caption">Model answer</div>
          <div className="meta" style={{ fontSize: 15, lineHeight: 1.5, marginTop: 4 }}>
            {formatAnswer(question.correct_answer)}
          </div>
          {question.explanation && (
            <>
              <div className="caption" style={{ marginTop: 12 }}>Explanation</div>
              <div className="meta" style={{ lineHeight: 1.5, marginTop: 4 }}>
                {question.explanation}
              </div>
            </>
          )}
        </div>
      )}

      {submitting && (
        <div className="caption" style={{ marginTop: 8 }}>Submitting…</div>
      )}
    </Modal>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="question-detail-modal__stat">
      <div className="subtle" style={{ fontSize: 11 }}>{label}</div>
      <strong>{value}</strong>
    </div>
  );
}

function formatYears(years: number[] | undefined): string {
  if (!Array.isArray(years) || years.length === 0) return '—';
  const min = Math.min(...years);
  const max = Math.max(...years);
  return min === max ? String(min) : `${min}-${max}`;
}

function formatAnswer(a: unknown): string {
  if (a === null || a === undefined) return '—';
  if (typeof a === 'string') return a;
  if (typeof a === 'boolean') return a ? 'True' : 'False';
  if (Array.isArray(a)) return a.join(', ');
  if (typeof a === 'object') return JSON.stringify(a);
  return String(a);
}
