import React from 'react';
import { Tabs } from '@/components/ui';

export type PoolValue = 'exam' | 'ai' | 'all';

const OPTIONS: ReadonlyArray<{ value: PoolValue; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'exam', label: 'Exam' },
  { value: 'ai', label: 'AI-Generated' },
];

interface Props {
  value: PoolValue;
  onChange: (next: PoolValue) => void;
}

export function PoolSelector({ value, onChange }: Props) {
  return (
    <div className="pool-selector">
      <Tabs<PoolValue>
        aria-label="Pool selector"
        value={value}
        onChange={onChange}
        items={OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
      />
    </div>
  );
}
