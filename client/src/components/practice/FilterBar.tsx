import React, { useEffect, useState } from 'react';
import type { Difficulty, QuestionType } from '@shared/types';

export interface FilterValue {
  type?: QuestionType;
  difficulty?: Difficulty;
  answered?: boolean;
  topic?: string;
}

interface Props {
  value: FilterValue;
  onChange: (next: FilterValue) => void;
}

const QUESTION_TYPES: ReadonlyArray<{ value: QuestionType | 'all'; label: string }> = [
  { value: 'all', label: 'All types' },
  { value: 'mcq', label: 'MCQ' },
  { value: 'true_false', label: 'True/False' },
  { value: 'sba', label: 'SBA' },
  { value: 'short_answer', label: 'Short answer' },
  { value: 'case_based', label: 'Case-based' },
  { value: 'clinical_reasoning', label: 'Clinical reasoning' },
  { value: 'viva', label: 'Viva' },
];

const DIFFICULTIES: ReadonlyArray<{ value: Difficulty | 'all'; label: string }> = [
  { value: 'all', label: 'All levels' },
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'hard', label: 'Hard' },
];

const ANSWERED: ReadonlyArray<{ value: 'all' | 'true' | 'false'; label: string }> = [
  { value: 'all', label: 'Any' },
  { value: 'false', label: 'Unanswered' },
  { value: 'true', label: 'Answered' },
];

export function FilterBar({ value, onChange }: Props) {
  // Debounce the topic input so we don't refetch per keystroke.
  const [topicDraft, setTopicDraft] = useState(value.topic ?? '');
  useEffect(() => {
    setTopicDraft(value.topic ?? '');
  }, [value.topic]);

  useEffect(() => {
    const handle = setTimeout(() => {
      const next = (topicDraft ?? '').trim();
      if (next === (value.topic ?? '')) return;
      onChange({ ...value, topic: next.length > 0 ? next : undefined });
    }, 300);
    return () => clearTimeout(handle);
  }, [topicDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="filter-bar">
      <div className="filter-bar__group">
        <label>Type</label>
        <select
          value={value.type ?? 'all'}
          onChange={(e) =>
            onChange({
              ...value,
              type: e.target.value === 'all' ? undefined : (e.target.value as QuestionType),
            })
          }
        >
          {QUESTION_TYPES.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      <div className="filter-bar__group">
        <label>Difficulty</label>
        <select
          value={value.difficulty ?? 'all'}
          onChange={(e) =>
            onChange({
              ...value,
              difficulty:
                e.target.value === 'all' ? undefined : (e.target.value as Difficulty),
            })
          }
        >
          {DIFFICULTIES.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      <div className="filter-bar__group">
        <label>Status</label>
        <select
          value={
            value.answered === true ? 'true' : value.answered === false ? 'false' : 'all'
          }
          onChange={(e) =>
            onChange({
              ...value,
              answered:
                e.target.value === 'true'
                  ? true
                  : e.target.value === 'false'
                  ? false
                  : undefined,
            })
          }
        >
          {ANSWERED.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      <div className="filter-bar__group filter-bar__group--topic">
        <label>Topic</label>
        <input
          value={topicDraft}
          onChange={(e) => setTopicDraft(e.target.value)}
          placeholder="Filter by topic text…"
        />
      </div>
    </div>
  );
}
