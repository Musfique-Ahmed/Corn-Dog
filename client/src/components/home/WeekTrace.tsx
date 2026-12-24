/**
 * The last seven days as a heart trace: a beat on every day with activity,
 * taller the more there was, and a flat line on the days off.
 */
export interface TraceDay {
  label: string;
  count: number;
}

const CELL = 100;
const BASE = 62;

/** One heartbeat (P wave, QRS complex, T wave) starting at `x`. */
function beat(x: number, height: number): string {
  const top = BASE - height;
  return [
    `L${x + 22} ${BASE}`,
    `q6 -${6 + height * 0.08} 12 0`,
    `L${x + 42} ${BASE}`,
    `L${x + 45} ${BASE + 5}`,
    `L${x + 50} ${top}`,
    `L${x + 55} ${BASE + 10}`,
    `L${x + 58} ${BASE}`,
    `L${x + 66} ${BASE}`,
    `q8 -${8 + height * 0.14} 16 0`,
    `L${x + CELL} ${BASE}`,
  ].join(' ');
}

export function WeekTrace({ days }: { days: TraceDay[] }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const path = days.reduce(
    (d, day, i) =>
      `${d} ${day.count > 0 ? beat(i * CELL, 16 + 36 * (day.count / max)) : `L${(i + 1) * CELL} ${BASE}`}`,
    `M0 ${BASE}`
  );
  const summary = days.map((d) => `${d.label} ${d.count}`).join(', ');
  return (
    <figure className="week-trace" role="img" aria-label={`Activity in the last seven days: ${summary}`}>
      <svg viewBox={`0 0 ${CELL * days.length} 80`} preserveAspectRatio="none" aria-hidden="true">
        <path d={path} pathLength={1} />
      </svg>
      <div className="week-trace__days" aria-hidden="true">
        {days.map((d, i) => (
          <span key={i} data-today={i === days.length - 1 || undefined}>
            {d.label}
          </span>
        ))}
      </div>
    </figure>
  );
}
