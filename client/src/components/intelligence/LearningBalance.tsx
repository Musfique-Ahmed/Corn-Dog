import React from 'react';
// Imported from the modules directly rather than the `@/components/ui`
// barrel — a re-export makes the whole primitive set reachable from the
// importer, which put thirteen of them in the entry chunk. See `App.tsx`.
import { Skeleton } from '@/components/ui/Skeleton';
import { Chip } from '@/components/ui/Chip';
import { Icons } from '../common/Icon';

interface Balance {
  /**
   * Nullable on the wire. `shared/types.ts` types the at-risk
   * learning balance as `number | null`, and a partial response can
   * omit it entirely — so the value is treated as possibly absent
   * rather than trusted to be a number.
   */
  ai_share: number | null;
  ai_messages: number;
  practice_attempts: number;
  source_verifications: number;
  interpretation: string;
}

interface TopicStat {
  topic: string;
  attempts: number;
  accuracy: number;
  mastery: number;
}

interface Stats {
  total_attempts: number;
  accuracy: number;
  by_topic?: TopicStat[];
}

interface Props {
  balance: Balance | null;
  stats: Stats | null;
}

/** Phase V.E — weak-topic threshold. Matches the at-risk engine's
 *  `low_accuracy` predicate (server/atRisk/) so client + server stay in sync. */
const WEAK_THRESHOLD = 0.6;
const MIN_ATTEMPTS = 3;

export function LearningBalance({ balance, stats }: Props) {
  if (!balance) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Skeleton h={14} w="70%" />
        <Skeleton h={10} />
        <Skeleton h={14} w="55%" />
        <Skeleton h={10} />
        <Skeleton h={14} w="65%" />
        <Skeleton h={10} />
      </div>
    );
  }

  const total = Math.max(
    1,
    balance.ai_messages + balance.practice_attempts + balance.source_verifications
  );

  /**
   * The stacked bar's three segments are handed to CSS as `flex: <share>`.
   * A share that is not a finite number makes React write `flex: NaN`
   * into the style attribute, and the browser rejects the whole
   * declaration — the bar then renders as an empty strip while the
   * legend below still shows percentages. The browser's complaint was
   * `NaN is an invalid value for the flex css style property`.
   *
   * `ai_share` comes off the wire, so it can be absent on a partial
   * response even though the type says otherwise. Every share is
   * therefore coerced to a finite number and clamped to [0, 1] before it
   * reaches the style prop, and a non-finite value falls back to 0 —
   * which is the honest reading of "this segment is empty".
   */
  const share = (value: number | null | undefined): number =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(1, Math.max(0, value))
      : 0;

  const ai = share(balance.ai_share);
  const sources = share(balance.source_verifications / total);
  const practice = share(balance.practice_attempts / total);

  // Phase V.E — weak-topic chip list. Only render topics that meet the
    // `attempts >= 3 AND accuracy < 0.6` predicate so we don't flag a
    // single-attempt topic that happens to be wrong.
  const weakTopics = (stats?.by_topic ?? [])
    .filter((t) => t.attempts >= MIN_ATTEMPTS && t.accuracy < WEAK_THRESHOLD)
    .sort((a, b) => a.accuracy - b.accuracy)
    .slice(0, 3);

  return (
    <div className="learning-balance">
      {/* A stacked bar — the visual equivalent of "71 / 29 / 0" but in
          pixels. Easier to scan than three separate rows for the same
          percentages. */}
      <div className="learning-balance__stack" role="img" aria-label="Learning balance breakdown">
        <div className="learning-balance__seg learning-balance__seg--ai" style={{ flex: ai }} aria-hidden />
        <div className="learning-balance__seg learning-balance__seg--practice" style={{ flex: practice }} aria-hidden />
        <div className="learning-balance__seg learning-balance__seg--sources" style={{ flex: sources }} aria-hidden />
      </div>
      <ul className="learning-balance__legend">
        <li>
          <span className="learning-balance__dot learning-balance__dot--ai" />
          <span className="learning-balance__legend-label">AI-assisted</span>
          <span className="learning-balance__legend-value">{Math.round(ai * 100)}%</span>
        </li>
        <li>
          <span className="learning-balance__dot learning-balance__dot--practice" />
          <span className="learning-balance__legend-label">Independent practice</span>
          <span className="learning-balance__legend-value">{Math.round(practice * 100)}%</span>
        </li>
        <li>
          <span className="learning-balance__dot learning-balance__dot--sources" />
          <span className="learning-balance__legend-label">Source verification</span>
          <span className="learning-balance__legend-value">{Math.round(sources * 100)}%</span>
        </li>
      </ul>
      <div className="learning-balance__stat">
        <span className="learning-balance__stat-num">{stats?.total_attempts ?? 0}</span>
        <span className="learning-balance__stat-label">questions answered</span>
        <span className="learning-balance__stat-divider" />
        <span className="learning-balance__stat-num learning-balance__stat-num--accent">
          {Math.round((stats?.accuracy ?? 0) * 100)}%
        </span>
        <span className="learning-balance__stat-label">accuracy</span>
      </div>
      {balance.interpretation && (
        <p className="learning-balance__interpretation">{balance.interpretation}</p>
      )}
      {weakTopics.length > 0 && (
        <div className="learning-balance__weak">
          <div className="learning-balance__weak-label">Weak topics</div>
          <ul className="learning-balance__weak-list">
            {weakTopics.map((t) => (
              <li key={t.topic}>
                <Chip
                  variant="accent-ai-subtle"
                  size="sm"
                  leadingIcon={<Icons.AlertTriangle size={12} />}
                >
                  {t.topic} · {Math.round(t.accuracy * 100)}%
                </Chip>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
