import React from 'react';
import { AssignedFeedSection } from '@/components/practice/AssignedFeedSection';

/**
 * Phase F — Assigned tab is a thin wrapper around the existing
 * `AssignedFeedSection`. Kept as its own component so the parent
 * `PracticePage` shell can stay generic (tab → component mapping).
 *
 * Future work (Phase G+): swap the section's hand-rolled cards for the
 * `Card` + `EmptyState` + `Skeleton` + `ErrorCard` primitives directly
 * inside AssignedFeedSection.
 */
export function AssignedTab() {
  return <AssignedFeedSection />;
}