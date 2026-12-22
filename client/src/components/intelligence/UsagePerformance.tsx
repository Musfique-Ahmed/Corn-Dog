import React, { useMemo } from 'react';
// Imported from the module directly rather than the `@/components/ui`
// barrel — a re-export makes the whole primitive set reachable from the
// importer, which put thirteen of them in the entry chunk. See `App.tsx`.
import { Skeleton } from '@/components/ui/Skeleton';

interface Usage {
  totals?: Record<string, number>;
  daily?: Array<{ day: string; event_type: string; count: number }>;
}

interface Props {
  usage: Usage | null;
}

/** The day keys are UTC dates, so the label has to be read in UTC too. */
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });

/**
 * Simple SVG line chart for the 7-day trend.
 */
export function UsagePerformance({ usage }: Props) {
  if (!usage) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
        <Skeleton w={130} h={130} radius="50%" />
        <Skeleton w="100%" h={80} />
      </div>
    );
  }

  const aiMessages = usage.totals?.['ai_response_generated'] ?? 0;

  const days = useMemo(() => {
    const map = new Map<string, { ai: number; practice: number; sources: number }>();
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const day = d.toISOString().slice(0, 10);
      map.set(day, { ai: 0, practice: 0, sources: 0 });
    }
    if (usage.daily) {
      for (const row of usage.daily) {
        const cur = map.get(row.day);
        if (!cur) continue;
        if (row.event_type === 'ai_response_generated') cur.ai += row.count;
        else if (
          row.event_type === 'practice_question_submitted' ||
          row.event_type === 'answer_correct' ||
          row.event_type === 'answer_incorrect'
        )
          cur.practice += row.count;
        else if (
          row.event_type === 'source_opened' ||
          row.event_type === 'source_previewed'
        )
          cur.sources += row.count;
      }
    }
    return Array.from(map.entries()).map(([day, v]) => ({ day, ...v }));
  }, [usage]);

  // Build polyline points
  const maxY = Math.max(1, ...days.map((d) => Math.max(d.ai, d.practice, d.sources)));
  const W = 240;
  const H = 80;
  const PAD = 6;
  function pts(key: 'ai' | 'practice' | 'sources') {
    return days.map((d, i) => {
      const x = PAD + (i * (W - 2 * PAD)) / (days.length - 1 || 1);
      const y = H - PAD - (d[key] / maxY) * (H - 2 * PAD);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
  }

  return (
    <div className="usage-performance">
      <div className="usage-ring">
        <svg viewBox="0 0 100 100" width="120" height="120" aria-hidden>
          <circle cx="50" cy="50" r="42" fill="none" stroke="var(--surface-3)" strokeWidth="8" />
          <circle
            cx="50"
            cy="50"
            r="42"
            fill="none"
            stroke="var(--accent)"
            strokeWidth="8"
            strokeDasharray={`${Math.min(aiMessages, 60) * 4.39} 264`}
            transform="rotate(-90 50 50)"
            strokeLinecap="round"
          />
        </svg>
        <div className="usage-ring__center">
          <span className="usage-ring__number">{aiMessages}</span>
        </div>
      </div>
      <p className="usage-ring__caption">AI sessions, last 7 days</p>

      <div className="usage-trend">
        <div className="usage-trend__chart">
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none">
            {/* Faint gridlines at 25/50/75% so the eye has a baseline. */}
            {[0.25, 0.5, 0.75].map((p) => (
              <line
                key={p}
                x1={PAD}
                y1={H - PAD - p * (H - 2 * PAD)}
                x2={W - PAD}
                y2={H - PAD - p * (H - 2 * PAD)}
                stroke="var(--border-1)"
                strokeWidth="1"
                strokeDasharray="2 4"
              />
            ))}
            <polyline
              points={pts('ai')}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <polyline
              points={pts('practice')}
              fill="none"
              stroke="var(--primary)"
              strokeWidth="2"
              strokeDasharray="4 3"
              strokeLinejoin="round"
            />
            <polyline
              points={pts('sources')}
              fill="none"
              stroke="var(--warning)"
              strokeWidth="2"
              strokeDasharray="2 3"
              strokeLinejoin="round"
            />
            {days.map((d, i) => {
              const x = PAD + (i * (W - 2 * PAD)) / (days.length - 1 || 1);
              return (
                <circle
                  key={d.day}
                  cx={x}
                  cy={H - PAD - (d.ai / maxY) * (H - 2 * PAD)}
                  r="2.5"
                  fill="var(--accent)"
                />
              );
            })}
          </svg>
          <div className="usage-trend__x-axis">
            {days.map((d) => (
              <span key={d.day} title={d.day}>
                {WEEKDAY.format(new Date(d.day))}
              </span>
            ))}
          </div>
        </div>
        <div className="usage-trend__legend">
          <span className="usage-legend-item usage-legend-item--ai">
            <span className="usage-legend-item__swatch" /> AI sessions
          </span>
          <span className="usage-legend-item usage-legend-item--practice">
            <span className="usage-legend-item__swatch usage-legend-item__swatch--dashed" /> Practice
          </span>
          <span className="usage-legend-item usage-legend-item--sources">
            <span className="usage-legend-item__swatch usage-legend-item__swatch--dotted" /> Sources
          </span>
        </div>
      </div>
    </div>
  );
}
