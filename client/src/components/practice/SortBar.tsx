import React from 'react';
import { Tabs } from '@/components/ui';

export type SortValue = 'importance' | 'probability' | 'most_recent_year' | 'created_at';

const OPTIONS: ReadonlyArray<{ value: SortValue; label: string; examOnly?: boolean }> = [
  { value: 'importance', label: 'Importance' },
  { value: 'probability', label: 'Probability', examOnly: true },
  { value: 'most_recent_year', label: 'Most recent year', examOnly: true },
  { value: 'created_at', label: 'Recently added' },
];

interface Props {
  value: SortValue;
  onChange: (next: SortValue) => void;
  /** When the active pool is `ai`, only sort options available to that pool are enabled. */
  pool: 'exam' | 'ai' | 'all';
}

export function SortBar({ value, onChange, pool }: Props) {
  const aiPool = pool === 'ai';
  return (
    <div className="sort-bar">
      <Tabs<SortValue>
        scrollable
        aria-label="Sort selector"
        value={value}
        onChange={onChange}
        items={OPTIONS.map((o) => ({
          value: o.value,
          label: o.label,
          disabled: aiPool && !!o.examOnly,
          title:
            aiPool && o.examOnly
              ? `${o.label} is only available for exam pool questions`
              : undefined,
        }))}
      />
    </div>
  );
}
