import React, { useEffect, useState } from 'react';
import type {
  Difficulty,
  PracticeAttempt,
  PracticeQuestion,
  QuestionType,
  Resource,
} from '@shared/types';
import { api } from '@/lib/api';
import { Icons } from '@/components/common/Icon';
import {
  Banner,
  Button,
  Card,
  Field,
  Input,
  Segmented,
  Select,
  Skeleton,
} from '@/components/ui';
import { PracticeAnswerCard } from '@/components/practice/PracticeAnswerCard';

/**
 * Phase F — General practice tab (config → question → result flow).
 * Compose-only: holds view state, calls the same `/api/practice/*` endpoints
 * the old inline PracticePage used.
 *
 * Receives `resourceIds` from the parent PracticePage shell so the user can
 * scope questions to specific resources. The "Ground in resources" chip
 * selector is rendered inside the config card.
 */

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  mcq: 'Multiple choice',
  true_false: 'True / False',
  sba: 'Single best answer',
  short_answer: 'Short answer',
  clinical_reasoning: 'Clinical reasoning',
  viva: 'Viva voce',
  case_based: 'Case-based',
};

export const DIFFICULTY_OPTIONS: Array<{ value: Difficulty; label: string }> = [
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'hard', label: 'Hard' },
];

interface GeneralTabProps {
  resources: Resource[];
  resourceIds: string[];
  setResourceIds: (ids: string[]) => void;
  /** Pre-seeded from a ChatPage "Quiz me" or Recommended click. */
  topic: string;
  setTopic: (t: string) => void;
  difficulty: Difficulty;
  setDifficulty: (d: Difficulty) => void;
  questionType: QuestionType;
  setQuestionType: (q: QuestionType) => void;
  /** Recent attempts summary, displayed at the bottom of the config view. */
  recent: PracticeAttempt[];
}

type View =
  | { kind: 'config' }
  | { kind: 'loading' }
  | { kind: 'question'; question: PracticeQuestion; startedAt: number }
  | { kind: 'result'; question: PracticeQuestion; attempt: PracticeAttempt; userAnswer: unknown };

export function GeneralTab({
  resources,
  resourceIds,
  setResourceIds,
  topic,
  setTopic,
  difficulty,
  setDifficulty,
  questionType,
  setQuestionType,
  recent,
}: GeneralTabProps) {
  const [view, setView] = useState<View>({ kind: 'config' });
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    setError(null);
    setView({ kind: 'loading' });
    try {
      const q = await api.generateQuestion({
        topic: topic || 'General medicine',
        difficulty,
        question_type: questionType,
        resource_ids: resourceIds.length > 0 ? resourceIds : undefined,
      });
      setView({ kind: 'question', question: q, startedAt: Date.now() });
    } catch (err: any) {
      setError(err?.message ?? 'Could not generate a question.');
      setView({ kind: 'config' });
    }
  }

  /**
   * Submits the answer and moves to the result view.
   *
   * F4-T14 — the tab owns the request, and the answer card's view
   * calls THIS. The view used to submit the attempt itself and never
   * call the handler it was given, so the result view below was
   * unreachable and a failed submit was an unhandled rejection.
   *
   * The rejection is re-thrown so the view can report it; the tab
   * records it in its own error banner as well.
   */
  async function submit(answer: unknown): Promise<void> {
    if (view.kind !== 'question') return;
    const response_time_ms = Date.now() - view.startedAt;
    try {
      const attempt = await api.submitAttempt(view.question.id, answer, response_time_ms);
      setView({ kind: 'result', question: view.question, attempt, userAnswer: answer });
      window.dispatchEvent(new CustomEvent('trustcal:refresh-intelligence'));
    } catch (err: any) {
      setError(err?.message ?? 'Could not submit answer.');
      throw err;
    }
  }

  if (view.kind === 'config') {
    return (
      <>
        {error && (
          <div style={{ marginBottom: 12 }}>
            <Banner tone="danger">{error}</Banner>
          </div>
        )}
        <ConfigView
          resources={resources}
          resourceIds={resourceIds}
          setResourceIds={setResourceIds}
          topic={topic}
          setTopic={setTopic}
          difficulty={difficulty}
          setDifficulty={setDifficulty}
          questionType={questionType}
          setQuestionType={setQuestionType}
          onGenerate={generate}
          recent={recent}
        />
      </>
    );
  }
  if (view.kind === 'loading') {
    return (
      <Card padded="lg">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'flex-start' }}>
          <Skeleton w={120} h={14} />
          <Skeleton w="100%" h={20} />
          <Skeleton w="92%" h={20} />
          <Skeleton w="80%" h={20} />
          <p style={{ marginTop: 8 }} className="muted">
            Generating question…
          </p>
        </div>
      </Card>
    );
  }
  if (view.kind === 'question') {
    return (
      <QuestionView
        question={view.question}
        onSubmit={submit}
        error={error}
        onSkip={() => setView({ kind: 'config' })}
      />
    );
  }
  return (
    <ResultView
      question={view.question}
      attempt={view.attempt}
      userAnswer={view.userAnswer}
      onNext={() => setView({ kind: 'config' })}
      onRetry={generate}
    />
  );
}

/* ---------- Config ---------- */

interface ConfigProps {
  resources: Resource[];
  resourceIds: string[];
  setResourceIds: (ids: string[]) => void;
  topic: string;
  setTopic: (t: string) => void;
  difficulty: Difficulty;
  setDifficulty: (d: Difficulty) => void;
  questionType: QuestionType;
  setQuestionType: (q: QuestionType) => void;
  onGenerate: () => void;
  recent: PracticeAttempt[];
}

function ConfigView(p: ConfigProps) {
  const readyResources = p.resources.filter((r) => r.status === 'ready');
  return (
    <>
      <Card padded="lg" as="section" data-testid="practice-config-card">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Field label="Topic">
            <Input
              value={p.topic}
              onChange={(e) => p.setTopic(e.target.value)}
              placeholder="e.g. Cardiac cycle, Vitamin C deficiency, Stroke management"
            />
          </Field>
          <Field label="Difficulty">
            <Segmented<Difficulty>
              value={p.difficulty}
              onChange={p.setDifficulty}
              options={DIFFICULTY_OPTIONS}
              aria-label="Difficulty"
            />
          </Field>
          <Field label="Question type">
            <Select
              value={p.questionType}
              onChange={(e) => p.setQuestionType(e.target.value as QuestionType)}
            >
              {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map((t) => (
                <option key={t} value={t}>
                  {QUESTION_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`Ground in resources (${p.resourceIds.length} selected)`}>
            {readyResources.length === 0 ? (
              <Banner tone="info">
                No processed resources yet. Add some in the Resources tab to ground questions in
                your materials.
              </Banner>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {readyResources.map((r) => {
                  const sel = p.resourceIds.includes(r.id);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      className={`chip ${sel ? 'selected' : ''}`}
                      onClick={() =>
                        p.setResourceIds(
                          sel
                            ? p.resourceIds.filter((x) => x !== r.id)
                            : [...p.resourceIds, r.id]
                        )
                      }
                      aria-pressed={sel}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 'var(--radius-pill)',
                        border: '1px solid var(--border)',
                        background: sel ? 'var(--accent-soft)' : 'var(--surface)',
                        color: sel ? 'var(--accent)' : 'var(--text-primary)',
                        cursor: 'pointer',
                        fontSize: 13,
                      }}
                    >
                      {r.name}
                    </button>
                  );
                })}
              </div>
            )}
          </Field>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button variant="primary" onClick={p.onGenerate} leftIcon={<Icons.Sparkles size={14} />}>
              Generate question
            </Button>
          </div>
        </div>
      </Card>

      {p.recent.length > 0 && (
        <section style={{ marginTop: 24 }}>
          <h2 style={{ margin: '0 0 12px' }}>Recent attempts</h2>
          <Card padded="sm">
            {p.recent.map((a) => (
              <RecentAttemptRow attempt={a} key={a.id} />
            ))}
          </Card>
        </section>
      )}
    </>
  );
}

function RecentAttemptRow({ attempt }: { attempt: PracticeAttempt }) {
  const text: string | null = (attempt as { question_text?: string | null }).question_text ?? null;
  const topic: string | null = (attempt as { question_topic?: string | null }).question_topic ?? null;
  const answerStr: string | null =
    typeof attempt.answer === 'string'
      ? attempt.answer
      : attempt.answer == null
      ? null
      : String(attempt.answer);
  const qLabel: string = text ? truncate(text, 140) : '(question unavailable)';
  const metaLabel: string =
    topic || answerStr
      ? `${topic ?? ''}${topic && answerStr ? ' · ' : ''}${
          answerStr ? `answer: ${answerStr.slice(0, 24)}` : ''
        }`
      : '';
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 12,
        padding: '10px 4px',
        borderBottom: '1px solid var(--border)',
        fontSize: 14,
      }}
    >
      <span style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flex: 1, minWidth: 0 }}>
        {attempt.correct ? (
          <span style={{ color: 'var(--accent)', flexShrink: 0 }}>
            <Icons.Check size={16} />
          </span>
        ) : (
          <span style={{ color: 'var(--danger)', flexShrink: 0 }}>
            <Icons.X size={16} />
          </span>
        )}
        <span style={{ minWidth: 0 }}>
          <span
            style={{
              display: 'block',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              color: 'var(--text-primary)',
            }}
          >
            {qLabel}
          </span>
          {metaLabel && (
            <span className="muted" style={{ fontSize: 12 }}>
              {metaLabel}
            </span>
          )}
        </span>
      </span>
      <span className="subtle" style={{ flexShrink: 0 }}>
        {attempt.response_time ? `${(attempt.response_time / 1000).toFixed(1)}s` : ''}
      </span>
    </div>
  );
}

/* ---------- Question ---------- */

interface QuestionProps {
  question: PracticeQuestion;
  /**
   * Submits the answer. The tab owns the request and the transition
   * to the result view; this component only renders.
   */
  onSubmit: (answer: unknown) => Promise<void>;
  /** The tab's error message, shown above the answer card. */
  error: string | null;
  onSkip: () => void;
}

function QuestionView({ question, onSubmit, error, onSkip }: QuestionProps) {
  const pool = question.pool_type ?? 'ai';
  const isShort = question.question_type === 'short_answer';
  const [reveal, setReveal] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setReveal(false);
    setSubmitted(false);
  }, [question.id]);

  /**
   * F4-T14 — the answer goes back to the tab, not around it.
   *
   * The view used to submit the attempt ITSELF: it called
   * `api.submitAttempt` itself, kept the attempt in its own
   * `submitted` state, and **never called the `onSubmit` it was
   * given**. Two things followed:
   *
   *   1. The tab's `submit` handler — the one that moves the page to
   *      the RESULT view, the "Correct" / "Not quite" card with the
   *      score and the explanation — was never reached. The result
   *      card was unreachable code: a student answered a question
   *      and the page just sat there, with the answer card greyed
   *      out and no feedback at all.
   *   2. A failed submit was an **unhandled promise rejection**: the
   *      view's own `handleSubmit` had no `catch`, so the error
   *      escaped as an unhandled rejection and the user was told
   *      nothing.
   *
   * The view now submits through the tab's handler, which owns the
   * request, the error banner, and the transition to the result view.
   */
  async function handleSubmit(answer: unknown) {
    setSubmitting(true);
    try {
      await onSubmit(answer);
      setSubmitted(true);
      if (isShort) setReveal(true);
    } catch {
      // The tab records the failure in its own error banner, which is
      // rendered above this card. Nothing more to do here — and the
      // rejection is caught, so it is not an unhandled rejection.
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card padded="lg" as="section">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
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
            onClick={onSkip}
            leftIcon={<Icons.ArrowLeft size={14} />}
          >
            Back
          </Button>
        </div>

        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: 1.4 }}>
          {question.question}
        </h2>

        {error && (
          <Banner tone="danger">{error}</Banner>
        )}

        {pool === 'ai' && question.why_this_matters && (
          <div
            style={{
              background: 'var(--surface-secondary)',
              padding: 12,
              borderRadius: 'var(--radius-sm)',
            }}
          >
            <div className="subtle" style={{ fontSize: 12, marginBottom: 4 }}>
              Why this matters
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.5 }}>{question.why_this_matters}</div>
          </div>
        )}

        {!reveal ? (
          <PracticeAnswerCard
            question={question}
            onSubmit={handleSubmit}
            afterSubmit={submitted}
            onReveal={isShort && submitted ? () => setReveal(true) : undefined}
          />
        ) : (
          <div className="practice-answer-card">
            <div className="subtle" style={{ fontSize: 12 }}>
              Model answer
            </div>
            <div style={{ fontSize: 15, lineHeight: 1.5, marginTop: 4 }}>
              {formatAnswer(question.correct_answer)}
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
                Submitted
              </div>
            )}
          </div>
        )}

        {submitting && <div className="subtle">Submitting…</div>}
      </div>
    </Card>
  );
}

/* ---------- Result ---------- */

interface ResultProps {
  question: PracticeQuestion;
  attempt: PracticeAttempt;
  userAnswer: unknown;
  onNext: () => void;
  onRetry: () => void;
}

function ResultView({ question, attempt, userAnswer, onNext, onRetry }: ResultProps) {
  const correct = attempt.correct === true;
  const ungraded = attempt.correct === null;
  const bannerTone: 'success' | 'danger' | 'warning' = ungraded ? 'warning' : correct ? 'success' : 'danger';
  const headline = ungraded
    ? 'Submitted (not auto-graded)'
    : correct
    ? 'Correct'
    : 'Not quite';
  const Icon = ungraded ? Icons.Sparkles : correct ? Icons.Check : Icons.X;
  // F4-T5 — the token here was `--text-subtle`, which no stylesheet
  // defines. The declaration resolved to nothing, so the icon fell
  // back to the inherited colour rather than the muted text colour
  // that was intended. `--text-secondary` is the token that exists.
  const iconColor = ungraded ? 'var(--text-secondary)' : correct ? 'var(--accent)' : 'var(--danger)';

  return (
    <Card padded="lg" as="section" data-testid="practice-result-card">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Banner
          tone={bannerTone}
          icon={<span style={{ color: iconColor }}><Icon size={22} /></span>}
        >
          <strong style={{ fontSize: 16 }}>{headline}</strong>
          <span className="subtle" style={{ marginLeft: 8, fontSize: 13 }}>
            {ungraded ? 'See model answer below' : `Score: ${Math.round((attempt.score ?? 0) * 100)}%`}
            {attempt.response_time ? ` · ${(attempt.response_time / 1000).toFixed(1)}s` : ''}
          </span>
        </Banner>

        <div style={{ background: 'var(--surface-secondary)', padding: 12, borderRadius: 'var(--radius-sm)' }}>
          <div className="subtle" style={{ fontSize: 13 }}>
            Your answer
          </div>
          <div style={{ marginTop: 4 }}>{formatAnswer(userAnswer)}</div>
        </div>

        <div style={{ background: 'var(--accent-soft)', padding: 12, borderRadius: 'var(--radius-sm)' }}>
          <div className="subtle" style={{ fontSize: 13 }}>
            Correct answer
          </div>
          <div style={{ marginTop: 4 }}>
            <strong>{formatAnswer(question.correct_answer)}</strong>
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
          <Button variant="ghost" onClick={onRetry} leftIcon={<Icons.Refresh size={14} />}>
            Try another
          </Button>
          <Button variant="primary" onClick={onNext}>
            Back to practice
          </Button>
        </div>
      </div>
    </Card>
  );
}

/* ---------- helpers ---------- */

function formatAnswer(a: unknown): string {
  if (a === null || a === undefined) return '—';
  if (typeof a === 'string') return a;
  if (typeof a === 'boolean') return a ? 'True' : 'False';
  if (Array.isArray(a)) return a.join(', ');
  if (typeof a === 'object') return JSON.stringify(a);
  return String(a);
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}