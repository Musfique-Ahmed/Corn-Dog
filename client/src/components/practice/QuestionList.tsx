import React from 'react';
import type { PracticePool, PracticeQuestion } from '@shared/types';
import { Icons } from '../common/Icon';
import { EmptyState } from '@/components/ui';

export type PoolListRow = PracticeQuestion & {
  answered?: boolean;
  resource_ids?: string[];
};

interface Props {
  rows: PoolListRow[];
  loading?: boolean;
  onSelect: (row: PoolListRow) => void;
}

const TYPE_LABEL: Record<string, string> = {
  mcq: 'MCQ',
  true_false: 'T/F',
  sba: 'SBA',
  short_answer: 'Short',
  clinical_reasoning: 'Clinical',
  viva: 'Viva',
  case_based: 'Case',
};

export function QuestionList({ rows, loading, onSelect }: Props) {
  if (loading) {
    return (
      <EmptyState compact className="card">
        <span className="spinner" />
        <p className="subtle" style={{ marginTop: 10 }}>Loading questions…</p>
      </EmptyState>
    );
  }
  if (rows.length === 0) {
    return (
      <EmptyState compact className="card" body="No questions match these filters." />
    );
  }
  return (
    <div className="question-list" role="list">
      {rows.map((row) => (
        <QuestionRow key={row.id} row={row} onSelect={onSelect} />
      ))}
    </div>
  );
}

function QuestionRow({
  row,
  onSelect,
}: {
  row: PoolListRow;
  onSelect: (row: PoolListRow) => void;
}) {
  const pool: PracticePool = row.pool_type ?? 'ai';
  const poolLabel = pool === 'exam' ? 'Exam' : 'AI-Generated';
  const years =
    Array.isArray(row.exam_years) && row.exam_years.length > 0
      ? `${Math.min(...row.exam_years)}-${Math.max(...row.exam_years)}`
      : null;
  const importance = typeof row.importance === 'number' ? row.importance.toFixed(2) : '0.00';
  const probability =
    typeof row.probability === 'number' ? `${Math.round(row.probability * 100)}%` : '0%';

  return (
    <button
      type="button"
      className="question-row"
      onClick={() => onSelect(row)}
      role="listitem"
    >
      <div className="question-row__top">
        <span className={`pool-badge pool-badge--${pool}`}>{poolLabel}</span>
        {row.answered ? (
          <span className="pool-badge pool-badge--answered" title="You have attempted this question">
            <Icons.Check size={12} /> Answered
          </span>
        ) : null}
        <span className="question-row__topic">
          {row.topic ?? 'Unspecified topic'}
          {row.subtopic ? ` · ${row.subtopic}` : ''}
        </span>
        <span className="question-row__meta-tag">
          {TYPE_LABEL[row.question_type] ?? row.question_type}
          {row.difficulty ? ` · ${row.difficulty}` : ''}
        </span>
      </div>
      <div className="question-row__body">{row.question}</div>
      <div className="question-row__bottom">
        {pool === 'exam' ? (
          <>
            <span className="question-row__stat" title="Recency-weighted importance">
              Importance <strong>{importance}</strong>
            </span>
            <span className="question-row__stat" title="Years-appeared / years-represented">
              Probability <strong>{probability}</strong>
            </span>
            {years ? (
              <span className="question-row__stat">Years <strong>{years}</strong></span>
            ) : null}
          </>
        ) : (
          <span className="question-row__stat subtle">
            AI-generated — importance is not derived for AI items
          </span>
        )}
      </div>
    </button>
  );
}
