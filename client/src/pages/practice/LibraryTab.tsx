import React from 'react';
import { PracticeList } from '@/components/practice/PracticeList';

/**
 * Phase F — Library tab wraps `PracticeList` (PoolSelector + FilterBar +
 * SortBar + QuestionList + QuestionDetailModal). The wrapper exists so
 * the parent `PracticePage` shell can map each tab to a single component
 * without knowing the Library internals.
 */
interface Props {
  resourceIds: string[];
}

export function LibraryTab({ resourceIds }: Props) {
  return <PracticeList resourceIds={resourceIds} />;
}