import React from 'react';
// Imported from the module directly rather than the `@/components/ui`
// barrel — a re-export makes the whole primitive set reachable from the
// importer, which put thirteen of them in the entry chunk. See `App.tsx`.
import { EmptyState } from '@/components/ui/EmptyState';
import { Icons } from '../common/Icon';

interface Props {
  insights: string[];
}

/**
 * Each insight is rendered as a compact card with a left-edge accent
 * bar, a sparkle icon, and the insight text. The previous `.insights-list`
 * was a flat bulleted list — same data, much more visual weight.
 */
export function LearningInsights({ insights }: Props) {
  if (!insights.length) {
    return (
      <EmptyState
        icon={<Icons.Sparkles size={20} />}
        title="No insights yet"
        body="Keep chatting and practicing — insights appear as patterns emerge."
      />
    );
  }
  return (
    <ul className="insights-list">
      {insights.map((s, i) => (
        <li key={i} className="insights-list__item">
          <span className="insights-list__icon" aria-hidden>
            <Icons.Sparkles size={14} />
          </span>
          <span className="insights-list__text">{s}</span>
        </li>
      ))}
    </ul>
  );
}