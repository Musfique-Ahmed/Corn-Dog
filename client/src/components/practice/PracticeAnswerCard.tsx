import React, { useState } from 'react';
import type { PracticeQuestion, QuestionType } from '@shared/types';

interface Props {
  question: PracticeQuestion;
  onSubmit: (answer: unknown) => void;
  /** If set, this is a follow-up attempt (post-submit). Shows reveal CTA when applicable. */
  afterSubmit?: boolean;
  /** Called when the user clicks the reveal CTA on a short_answer question. */
  onReveal?: () => void;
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

/**
 * The option labels for a multiple-choice question, by position.
 *
 * The server stores the correct option as its letter ("A"), and grades
 * a submitted answer by comparing that letter, so the label the
 * student picks must be the positional one.
 */
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;

export function PracticeAnswerCard({ question, onSubmit, afterSubmit, onReveal }: Props) {
  const type = question.question_type;
  if (type === 'mcq' || type === 'sba' || type === 'case_based') {
    const opts = (question.options ?? []) as string[];
    return <MCQPicker options={opts} typeLabel={TYPE_LABEL[type]} onSubmit={onSubmit} disabled={!!afterSubmit} />;
  }
  if (type === 'true_false') {
    return (
      <TrueFalsePicker
        onSubmit={onSubmit}
        disabled={!!afterSubmit}
      />
    );
  }
  if (type === 'short_answer') {
    return (
      <ShortAnswerBlock
        onSubmit={onSubmit}
        afterSubmit={afterSubmit}
        onReveal={onReveal}
      />
    );
  }
  // clinical_reasoning / viva: free-text input, auto-graded via lexical overlap.
  return <FreeTextInput onSubmit={onSubmit} disabled={!!afterSubmit} />;
}

function MCQPicker({
  options,
  typeLabel,
  onSubmit,
  disabled,
}: {
  options: string[];
  typeLabel: string;
  onSubmit: (a: string) => void;
  disabled?: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <div className="practice-answer-card">
      <div className="subtle" style={{ fontSize: 12 }}>{typeLabel}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {options.map((opt, index) => {
          // The letter is POSITIONAL — A, B, C, D by index.
          //
          // It used to be the option's first character, which broke in
          // two ways at once. "Vitamin A" and "Vitamin C" both got the
          // letter "V", so they shared a React key and were rendered
          // as the same option; and both submitted "V", so the server
          // could not tell which one the student picked. The server
          // grades MCQ by comparing this letter against the stored
          // `correct_answer` ("A"), so the letter has to be the
          // positional one.
          const letter = OPTION_LETTERS[index] ?? String(index + 1);
          // The stored option may already carry its own label
          // ("A. Vitamin A"), or may not ("Vitamin A"). Strip a leading
          // label so the rendered text is the option's text and not the
          // label twice.
          //
          // Only a label from the positional set is stripped, and only
          // when it is followed by a separator — so an option whose own
          // text begins "e.g. ..." is left alone.
          const rest = opt.replace(/^\s*[A-H][.)]\s+/, '').trim();
          const isPicked = picked === letter;
          return (
            <button
              key={letter}
              type="button"
              onClick={() => !disabled && setPicked(letter)}
              className={`mcq-option ${isPicked ? 'selected' : ''}`}
              style={{
                textAlign: 'left',
                padding: '10px 12px',
                borderRadius: 'var(--radius-md)',
                border: `1.5px solid ${isPicked ? 'var(--accent)' : 'var(--border)'}`,
                background: isPicked ? 'var(--accent-soft)' : 'var(--surface)',
                cursor: disabled ? 'not-allowed' : 'pointer',
                fontSize: 14,
                color: 'var(--text-primary)',
                opacity: disabled ? 0.6 : 1,
              }}
            >
              <strong style={{ marginRight: 8 }}>{letter}.</strong>
              {rest}
            </button>
          );
        })}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          className="primary"
          type="button"
          disabled={!picked || disabled}
          onClick={() => picked && onSubmit(picked)}
        >
          Submit answer
        </button>
      </div>
    </div>
  );
}

function TrueFalsePicker({
  onSubmit,
  disabled,
}: {
  onSubmit: (a: boolean | string) => void;
  disabled?: boolean;
}) {
  const [picked, setPicked] = useState<'true' | 'false' | null>(null);
  return (
    <div className="practice-answer-card">
      <div className="subtle" style={{ fontSize: 12 }}>True / False</div>
      <div style={{ display: 'flex', gap: 8 }}>
        {(['true', 'false'] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => !disabled && setPicked(v)}
            disabled={disabled}
            style={{
              flex: 1,
              padding: '12px 14px',
              borderRadius: 'var(--radius-md)',
              border: `1.5px solid ${picked === v ? 'var(--accent)' : 'var(--border)'}`,
              background: picked === v ? 'var(--accent-soft)' : 'var(--surface)',
              color: 'var(--text-primary)',
              fontSize: 15,
              fontWeight: 600,
              cursor: disabled ? 'not-allowed' : 'pointer',
            }}
          >
            {v === 'true' ? 'True' : 'False'}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          className="primary"
          type="button"
          disabled={!picked || disabled}
          onClick={() => picked && onSubmit(picked === 'true')}
        >
          Submit answer
        </button>
      </div>
    </div>
  );
}

function ShortAnswerBlock({
  onSubmit,
  afterSubmit,
  onReveal,
}: {
  onSubmit: (a: string) => void;
  afterSubmit?: boolean;
  onReveal?: () => void;
}) {
  const [text, setText] = useState('');
  return (
    <div className="practice-answer-card">
      <div className="subtle" style={{ fontSize: 12 }}>Short answer — not auto-graded</div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Write your answer here…"
        rows={4}
        disabled={!!afterSubmit}
        style={{
          width: '100%',
          padding: 10,
          borderRadius: 'var(--radius-sm)',
          border: '1px solid var(--border)',
          fontFamily: 'inherit',
          fontSize: 14,
          opacity: afterSubmit ? 0.6 : 1,
        }}
      />
      {!afterSubmit ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="primary"
            disabled={text.trim().length < 1}
            onClick={() => onSubmit(text.trim())}
          >
            Submit (will reveal model answer)
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="primary" onClick={onReveal}>
            Reveal model answer
          </button>
        </div>
      )}
    </div>
  );
}

function FreeTextInput({
  onSubmit,
  disabled,
}: {
  onSubmit: (a: string) => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState('');
  return (
    <div className="practice-answer-card">
      <div className="subtle" style={{ fontSize: 12 }}>Free-text — auto-graded via lexical overlap</div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Write your answer here…"
        rows={4}
        disabled={disabled}
        style={{
          width: '100%',
          padding: 10,
          borderRadius: 'var(--radius-sm)',
          border: '1px solid var(--border)',
          fontFamily: 'inherit',
          fontSize: 14,
          opacity: disabled ? 0.6 : 1,
        }}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="primary"
          disabled={text.trim().length < 1 || disabled}
          onClick={() => onSubmit(text.trim())}
        >
          Submit answer
        </button>
      </div>
    </div>
  );
}
