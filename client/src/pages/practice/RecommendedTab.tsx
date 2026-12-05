import React from 'react';
import { RecommendedSection } from '@/components/practice/RecommendedSection';

/**
 * Phase F — Recommended tab is a thin wrapper around the existing
 * `RecommendedSection`. See AssignedTab for the same primitive-migration
 * rationale.
 */
export function RecommendedTab() {
  return <RecommendedSection />;
}