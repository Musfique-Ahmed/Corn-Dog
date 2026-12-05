import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import type { PracticeAttempt, PracticeQuestion, PracticePool } from '@shared/types';
import { PoolSelector, type PoolValue } from './PoolSelector';
import { FilterBar, type FilterValue } from './FilterBar';
import { SortBar, type SortValue } from './SortBar';
import { QuestionList, type PoolListRow } from './QuestionList';
import { QuestionDetailModal } from './QuestionDetailModal';

interface Props {
  /** Currently selected resources — used as the M:N scope filter. */
  resourceIds: string[];
}

const DEFAULT_FILTER: FilterValue = {};
const DEFAULT_POOL: PoolValue = 'all';
const DEFAULT_SORT: SortValue = 'importance';

export function PracticeList({ resourceIds }: Props) {
  const [pool, setPool] = useState<PoolValue>(DEFAULT_POOL);
  const [filter, setFilter] = useState<FilterValue>(DEFAULT_FILTER);
  const [sort, setSort] = useState<SortValue>(DEFAULT_SORT);
  const [rows, setRows] = useState<PoolListRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<PoolListRow | null>(null);

  // Reset sorts that don't apply to the current pool.
  useEffect(() => {
    if (pool === 'ai' && (sort === 'most_recent_year' || sort === 'probability')) {
      setSort('importance');
    }
  }, [pool, sort]);

  // Debounced fetch whenever inputs change.
  const resourceKey = useMemo(() => resourceIds.slice().sort().join(','), [resourceIds]);
  useEffect(() => {
    let cancelled = false;
    const handle = setTimeout(() => {
      setLoading(true);
      api
        .listPoolQuestions({
          pool: pool === 'all' ? 'all' : (pool as PracticePool),
          type: filter.type,
          difficulty: filter.difficulty,
          answered: filter.answered,
          topic: filter.topic,
          sort,
          resource_ids: resourceIds.length > 0 ? resourceIds : undefined,
        })
        .then((items) => {
          if (!cancelled) setRows(items as PoolListRow[]);
        })
        .catch(() => {
          if (!cancelled) setRows([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [pool, filter, sort, resourceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fire-and-forget analytics when filter changes (debounced).
  const filterKey = useMemo(
    () => JSON.stringify({ pool, filter, sort }),
    [pool, filter, sort]
  );
  useEffect(() => {
    const handle = setTimeout(() => {
      api.trackEvent('practice_question_filtered', {
        pool,
        sort,
        type: filter.type,
        difficulty: filter.difficulty,
        answered: filter.answered,
        topic: filter.topic,
      });
    }, 600);
    return () => clearTimeout(handle);
  }, [filterKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="practice-list">
      <PoolSelector value={pool} onChange={setPool} />
      <FilterBar value={filter} onChange={setFilter} />
      <SortBar value={sort} onChange={setSort} pool={pool} />
      <QuestionList rows={rows} loading={loading} onSelect={setSelected} />
      {selected && (
        <QuestionDetailModal
          question={selected as PracticeQuestion}
          onClose={() => setSelected(null)}
          onSubmitted={(attempt: PracticeAttempt) => {
            // Mark as answered locally without re-fetching.
            setRows((prev) =>
              prev.map((r) =>
                r.id === selected.id ? { ...r, answered: attempt.correct !== null } : r
              )
            );
            setSelected(null);
            window.dispatchEvent(new CustomEvent('trustcal:refresh-intelligence'));
          }}
        />
      )}
    </div>
  );
}