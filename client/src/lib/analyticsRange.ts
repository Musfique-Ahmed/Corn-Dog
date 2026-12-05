import { useCallback, useMemo, useState } from 'react';

export type AnalyticsRange =
  | { kind: 'days'; days: number; label: string }
  | { kind: 'range'; from: string; to: string; label: string };

export type RangePresetKey = '7d' | '30d' | 'thisWeek' | 'thisMonth' | 'custom';

function isoDate(d: Date): string {
  // YYYY-MM-DD in local time.
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfWeek(d: Date): Date {
  // ISO week: Monday-based.
  const day = d.getDay(); // 0=Sun..6=Sat
  const diff = (day + 6) % 7; // days since Monday
  const out = new Date(d);
  out.setDate(d.getDate() - diff);
  out.setHours(0, 0, 0, 0);
  return out;
}

function startOfMonth(d: Date): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), 1);
  out.setHours(0, 0, 0, 0);
  return out;
}

export function presetToRange(
  preset: RangePresetKey,
  custom: { from: string; to: string }
): AnalyticsRange {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (preset === '7d') return { kind: 'days', days: 7, label: 'Last 7 days' };
  if (preset === '30d') return { kind: 'days', days: 30, label: 'Last 30 days' };
  if (preset === 'thisWeek') {
    const from = startOfWeek(today);
    const to = today;
    return { kind: 'range', from: isoDate(from), to: isoDate(to), label: 'This week' };
  }
  if (preset === 'thisMonth') {
    const from = startOfMonth(today);
    const to = today;
    return { kind: 'range', from: isoDate(from), to: isoDate(to), label: 'This month' };
  }
  // custom — guard against inverted ranges.
  const from = custom.from && custom.to && custom.from <= custom.to ? custom.from : custom.to || custom.from;
  const to = custom.from && custom.to && custom.from <= custom.to ? custom.to : custom.from || custom.to;
  const label =
    from && to ? `${from} → ${to}` : 'Custom range';
  return { kind: 'range', from, to, label };
}

/**
 * Shared state hook for the analytics date-range filter. Keeps the preset key
 * + custom inputs together so the UI and the query params stay in sync.
 */
export function useAnalyticsRange(initial: RangePresetKey = '7d') {
  const [preset, setPreset] = useState<RangePresetKey>(initial);
  const todayIso = useMemo(() => isoDate(new Date()), []);
  const weekAgoIso = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 6);
    return isoDate(d);
  }, []);
  const [custom, setCustom] = useState<{ from: string; to: string }>({
    from: weekAgoIso,
    to: todayIso,
  });

  const range = useMemo(() => presetToRange(preset, custom), [preset, custom]);

  const applyPreset = useCallback((next: RangePresetKey) => {
    setPreset(next);
    if (next === 'custom') {
      // Keep current custom inputs but ensure they're sane.
      setCustom((c) => (c.from && c.to && c.from <= c.to ? c : { from: weekAgoIso, to: todayIso }));
    }
  }, [weekAgoIso, todayIso]);

  return { preset, custom, setCustom, applyPreset, range };
}

/** Stable key the server can echo back so we can tell rolling vs fixed apart. */
export function rangeQuery(range: AnalyticsRange): string {
  if (range.kind === 'days') return `days=${range.days}`;
  return `from=${range.from}&to=${range.to}`;
}
