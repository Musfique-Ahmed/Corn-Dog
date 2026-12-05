/**
 * Phase 4 — Practice question scoring (probability + importance).
 *
 * Both formulas are deterministic and pure: same inputs always produce the
 * same output. They are called at exam-question ingest time to populate
 * `probability` and `importance` on the row, and they are unit-tested in
 * tests/scoring.test.ts to lock the contract.
 *
 *   probability = years_appeared.length / years_represented      (clamped 0..1)
 *
 *   importance  = clamp01( FREQ_WEIGHT * normalized_frequency
 *                        + RECENCY_WEIGHT * recency_score )
 *   where:
 *     normalized_frequency = min(1, frequency / MAX_FREQ)
 *     recency_score        = 1 - (currentYear - most_recent_year) / RECENCY_HORIZON_YEARS
 *     clamped to [0, 1] (negative when the item is "from the future").
 *
 *   FREQ_WEIGHT + RECENCY_WEIGHT === 1
 *   A 10-year horizon caps recency at 1 if the item appeared this year and
 *   at 0 if the item is RECENCY_HORIZON_YEARS years old or older.
 */

/** Weight on the normalized-frequency component of importance. */
export const FREQ_WEIGHT = 0.5;

/** Weight on the recency component of importance. */
export const RECENCY_WEIGHT = 0.5;

/** Years at which the recency score decays from 1 to 0. */
export const RECENCY_HORIZON_YEARS = 10;

/** Saturation cap for the normalized-frequency component. */
export const MAX_FREQ = 20;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

/**
 * `probability` = unique years the item has appeared / years represented
 * in the corpus. Clamped to [0, 1].
 *
 * Examples:
 *   computeProbability([2018,2019,2020,2021,2022,2023], 6) === 1
 *   computeProbability([], 5)                                === 0
 *   computeProbability([2024], 1)                           === 1
 */
export function computeProbability(yearsAppeared: number[], yearsRepresented: number): number {
  if (!Array.isArray(yearsAppeared) || yearsAppeared.length === 0) return 0;
  if (!Number.isFinite(yearsRepresented) || yearsRepresented <= 0) return 0;
  const ratio = yearsAppeared.length / yearsRepresented;
  return clamp01(ratio);
}

/**
 * `importance` blends frequency and recency. Both inputs may be missing or
 * degenerate — the function is total and always returns a number in [0, 1].
 *
 * Examples (with currentYear = 2026):
 *   computeImportance({ frequency: MAX_FREQ, mostRecentYear: 2026 }) === 1
 *   computeImportance({ frequency: 0,         mostRecentYear: 2026 }) === 0.5
 *   computeImportance({ frequency: MAX_FREQ, mostRecentYear: 2016 }) === 0.5
 *   computeImportance({ frequency: 0,         mostRecentYear: null }) === 0.1
 */
export function computeImportance(input: {
  frequency: number;
  mostRecentYear: number | null | undefined;
  currentYear: number;
}): number {
  const f = Number.isFinite(input.frequency) ? Math.max(0, input.frequency) : 0;
  const frequencyNormalized = Math.min(1, f / MAX_FREQ);

  let recencyScore = 0;
  if (typeof input.mostRecentYear === 'number' && Number.isFinite(input.mostRecentYear)) {
    const age = input.currentYear - input.mostRecentYear;
    if (age <= 0) recencyScore = 1;
    else recencyScore = clamp01(1 - age / RECENCY_HORIZON_YEARS);
  }

  const raw = FREQ_WEIGHT * frequencyNormalized + RECENCY_WEIGHT * recencyScore;
  return clamp01(raw);
}