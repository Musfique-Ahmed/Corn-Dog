import React from 'react';
import { RangePresetKey, AnalyticsRange } from '../../lib/analyticsRange';

interface Props {
  preset: RangePresetKey;
  custom: { from: string; to: string };
  onChangePreset: (p: RangePresetKey) => void;
  onChangeCustom: (c: { from: string; to: string }) => void;
  range: AnalyticsRange;
}

const PRESETS: Array<[RangePresetKey, string]> = [
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['thisWeek', 'This week'],
  ['thisMonth', 'This month'],
  ['custom', 'Custom'],
];

export function DateRangeFilter({ preset, custom, onChangePreset, onChangeCustom, range }: Props) {
  return (
    <div className="date-range-filter" role="group" aria-label="Analytics date range">
      <label className="date-range-select">
        <span className="subtle date-range-select__label">Range</span>
        <select
          className="date-range-select__control"
          value={preset}
          onChange={(e) => onChangePreset(e.target.value as RangePresetKey)}
          aria-label="Date range preset"
        >
          {PRESETS.map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {preset === 'custom' && (
        <div className="date-range-custom">
          <label>
            <span className="subtle">From</span>
            <input
              type="date"
              value={custom.from}
              max={custom.to || undefined}
              onChange={(e) => onChangeCustom({ ...custom, from: e.target.value })}
            />
          </label>
          <label>
            <span className="subtle">To</span>
            <input
              type="date"
              value={custom.to}
              min={custom.from || undefined}
              onChange={(e) => onChangeCustom({ ...custom, to: e.target.value })}
            />
          </label>
        </div>
      )}
      <div className="subtle date-range-label" aria-live="polite">
        Showing: {range.label}
      </div>
    </div>
  );
}
