import { useEffect, useState } from 'react';
import { cohortsApi } from '@/lib/apiGroups';
import { Segmented } from '@/components/ui';
import type { LeaderboardEntry, LeaderboardMetric } from '@shared/leaderboard';

/**
 * Phase 8 — Cohort leaderboard tile.
 *
 * Shows the top students in the cohort over a rolling window, with a metric
 * selector. Renders nothing when the cohort has fewer than 3 graded
 * attempts (the API returns an empty list for that case).
 *
 * Ranking formula is documented server-side in
 * `server/leaderboard/service.ts` — the UI never invents numbers.
 */

interface Props {
  cohortId: string | null;
  days: number;
}

const METRICS: Array<{ key: LeaderboardMetric; label: string }> = [
  { key: 'weighted_score', label: 'Weighted' },
  { key: 'accuracy', label: 'Accuracy' },
  { key: 'attempts', label: 'Attempts' },
  { key: 'streak_days', label: 'Streak' },
];

export function LeaderboardTile({ cohortId, days }: Props) {
  const [metric, setMetric] = useState<LeaderboardMetric>('weighted_score');
  const [entries, setEntries] = useState<LeaderboardEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!cohortId) {
      setEntries(null);
      return;
    }
    let cancelled = false;
    setErr(null);
    setEntries(null);
    (async () => {
      try {
        const res = await cohortsApi.leaderboard(cohortId, { days, metric });
        if (!cancelled) setEntries(res.entries);
      } catch (e: any) {
        if (!cancelled) setErr(e?.message ?? 'Failed to load leaderboard');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cohortId, days, metric]);

  return (
    <section className="card" style={{ padding: 18 }} data-testid="leaderboard-tile">
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <h3 style={{ margin: 0 }}>Leaderboard</h3>
        {/*
          The metric picker was four bare `<button>`s carrying a `pill`
          class that no stylesheet defines, so they rendered as default
          browser buttons — no grouping, no selected state, no focus
          ring. It also claimed `role="tablist"`, which promises arrow-key
          navigation between tabs that no code implemented, and `role="tab"`
          without the `tabpanel` a tab is supposed to control.

          `Segmented` is the primitive for exactly this: a pressed-buttons
          group that carries `role="group"` and `aria-pressed`, which is
          the honest semantics for a switcher that re-ranks one table
          rather than moving between panels.
        */}
        <Segmented
          value={metric}
          onChange={setMetric}
          aria-label="Leaderboard metric"
          options={METRICS.map((m) => ({ value: m.key, label: m.label }))}
        />
      </header>
      <p className="muted" style={{ marginTop: 6, marginBottom: 12 }}>
        Top students over the last {days} days. Lower volume = lower weight, even with
        perfect accuracy.
      </p>

      {err && <div className="card error-card" style={{ marginBottom: 12 }}>{err}</div>}

      {!entries ? (
        <p className="muted">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="muted">
          Not enough graded attempts yet. Once the cohort has 3+ practice attempts,
          the leaderboard will populate.
        </p>
      ) : (
        <table className="teacher-table" aria-label="Cohort leaderboard">
          <thead>
            <tr>
              <th style={{ width: 48 }}>#</th>
              <th>Name</th>
              <th style={{ width: 100 }}>Accuracy</th>
              <th style={{ width: 100 }}>Attempts</th>
              <th style={{ width: 100 }}>Streak</th>
              {metric === 'weighted_score' && (
                <th style={{ width: 100 }}>Score</th>
              )}
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.user_id}>
                <td>{e.rank}</td>
                <td>{e.name ?? '—'}</td>
                <td>{Math.round(e.accuracy * 100)}%</td>
                <td>{e.attempts}</td>
                <td>{e.streak_days}d</td>
                {metric === 'weighted_score' && (
                  <td>{e.weighted_score.toFixed(3)}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}