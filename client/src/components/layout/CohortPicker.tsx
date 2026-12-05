import React from 'react';
import { useSession } from '@/context/SessionContext';
import { useCohort } from '@/context/CohortContext';
import { Chip, Cluster, EmptyState } from '@/components/ui';
import { Icons } from '@/components/common/Icon';

/**
 * Phase M.G.5 — chip-strip cohort picker.
 *
 * Reads the active cohort id from `<CohortProvider>` (one source of
 * truth across teacher pages) and renders a horizontal `<Cluster>` of
 * `<Chip>`s. Designed to live in the `<PageHeader right>` slot so the
 * picker follows the user across pages without each page reinventing a
 * `<Field><Select>` block.
 *
 * Falls back to an `<EmptyState>` when the teacher has no cohorts.
 */
export function CohortPicker({ className }: { className?: string }) {
  const { cohorts } = useSession();
  const { cohortId, setCohortId } = useCohort();

  if (cohorts.length === 0) {
    return (
      <EmptyState
        compact
        body="No cohorts yet — ask an admin to add you."
      />
    );
  }

  return (
    <Cluster
      gap="xs"
      align="center"
      className={['cohort-picker', className ?? ''].filter(Boolean).join(' ')}
      aria-label="Cohort"
    >
      <Icons.Users size={14} aria-hidden />
      {cohorts.map((c) => (
        <Chip
          key={c.id}
          variant={c.id === cohortId ? 'active' : 'inactive'}
          size="sm"
          onClick={() => setCohortId(c.id)}
          ariaLabel={`Switch to ${c.name}`}
        >
          {c.name}
        </Chip>
      ))}
    </Cluster>
  );
}