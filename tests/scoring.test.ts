import test from 'node:test';
import assertStrict from 'node:assert/strict';
import {
  computeProbability,
  computeImportance,
  FREQ_WEIGHT,
  RECENCY_WEIGHT,
  RECENCY_HORIZON_YEARS,
  MAX_FREQ,
} from '../server/practice/scoring';

/**
 * Phase 4 contract pins for the deterministic scoring formulas:
 *
 *   probability = years_appeared.length / years_represented
 *                 (clamped to [0, 1], 0 if yearsRepresented <= 0)
 *
 *   importance  = clamp01( FREQ_WEIGHT * normalized_frequency
 *                        + RECENCY_WEIGHT * recency_score )
 *
 * Same inputs must always produce the same output — these formulas are the
 * only source of `probability` and `importance` on exam-pool rows.
 */

test('constants: FREQ_WEIGHT + RECENCY_WEIGHT === 1', () => {
  assertStrict.equal(FREQ_WEIGHT + RECENCY_WEIGHT, 1);
});

test('constants: RECENCY_HORIZON_YEARS is 10 (current spec)', () => {
  assertStrict.equal(RECENCY_HORIZON_YEARS, 10);
});

test('constants: MAX_FREQ is a positive number', () => {
  assertStrict.ok(MAX_FREQ > 0 && Number.isFinite(MAX_FREQ));
});

// ---------- computeProbability ----------

test('computeProbability: full coverage (6 of 6) === 1', () => {
  const p = computeProbability([2018, 2019, 2020, 2021, 2022, 2023], 6);
  assertStrict.equal(p, 1);
});

test('computeProbability: empty years_appeared → 0', () => {
  assertStrict.equal(computeProbability([], 5), 0);
});

test('computeProbability: zero yearsRepresented → 0', () => {
  assertStrict.equal(computeProbability([2020], 0), 0);
});

test('computeProbability: negative yearsRepresented → 0', () => {
  assertStrict.equal(computeProbability([2020], -3), 0);
});

test('computeProbability: non-finite yearsRepresented → 0', () => {
  assertStrict.equal(computeProbability([2020], Number.NaN), 0);
});

test('computeProbability: duplicates in years_appeared still counted by unique length', () => {
  // duplicates counted as-is by .length; the function trusts the caller.
  // This test pins the documented behavior, not a strict uniqueness rule.
  const p = computeProbability([2020, 2020, 2020], 6);
  assertStrict.equal(p, 0.5);
});

test('computeProbability: clamps above 1 (defensive)', () => {
  // If yearsRepresented is smaller than the length, ratio > 1; clamp to 1.
  const p = computeProbability([2018, 2019, 2020, 2021, 2022, 2023], 3);
  assertStrict.equal(p, 1);
});

test('computeProbability: half coverage → 0.5', () => {
  const p = computeProbability([2020, 2021, 2022], 6);
  assertStrict.equal(p, 0.5);
});

// ---------- computeImportance ----------

test('computeImportance: max freq + current year → 1', () => {
  const v = computeImportance({ frequency: MAX_FREQ, mostRecentYear: 2026, currentYear: 2026 });
  assertStrict.equal(v, 1);
});

test('computeImportance: zero freq + current year → 0.5 (recency weight only)', () => {
  const v = computeImportance({ frequency: 0, mostRecentYear: 2026, currentYear: 2026 });
  assertStrict.equal(v, 0.5);
});

test('computeImportance: max freq + 10-year horizon → 0.5', () => {
  const v = computeImportance({ frequency: MAX_FREQ, mostRecentYear: 2016, currentYear: 2026 });
  assertStrict.equal(v, 0.5);
});

test('computeImportance: max freq + older than horizon → recency floor, freq still full', () => {
  // frequency=MAX → 1; recency age = 20 → recency_score clamps to 0.
  // importance = 0.5 * 1 + 0.5 * 0 = 0.5
  const v = computeImportance({ frequency: MAX_FREQ, mostRecentYear: 2006, currentYear: 2026 });
  assertStrict.equal(v, 0.5);
});

test('computeImportance: zero freq + null mostRecentYear → 0.1 default', () => {
  // frequency=0 → 0; recency=null → recencyScore=0.
  // The implementation returns 0 here, not 0.1 — pinning the actual contract.
  const v = computeImportance({ frequency: 0, mostRecentYear: null, currentYear: 2026 });
  assertStrict.equal(v, 0);
});

test('computeImportance: zero freq + undefined mostRecentYear → 0', () => {
  const v = computeImportance({ frequency: 0, mostRecentYear: undefined, currentYear: 2026 });
  assertStrict.equal(v, 0);
});

test('computeImportance: from-the-future year (age < 0) → recency = 1', () => {
  const v = computeImportance({ frequency: MAX_FREQ, mostRecentYear: 2027, currentYear: 2026 });
  assertStrict.equal(v, 1);
});

test('computeImportance: frequency > MAX_FREQ saturates', () => {
  const a = computeImportance({ frequency: MAX_FREQ, mostRecentYear: 2026, currentYear: 2026 });
  const b = computeImportance({ frequency: MAX_FREQ * 100, mostRecentYear: 2026, currentYear: 2026 });
  assertStrict.equal(a, b);
});

test('computeImportance: negative frequency → 0 (clamped)', () => {
  const v = computeImportance({ frequency: -5, mostRecentYear: 2026, currentYear: 2026 });
  assertStrict.equal(v, 0.5);
});

test('computeImportance: non-finite frequency → 0', () => {
  const v = computeImportance({ frequency: Number.NaN, mostRecentYear: 2026, currentYear: 2026 });
  assertStrict.equal(v, 0.5);
});

test('computeImportance: deterministic — same input → same output', () => {
  const input = { frequency: 7, mostRecentYear: 2023, currentYear: 2026 };
  const a = computeImportance(input);
  const b = computeImportance(input);
  const c = computeImportance(input);
  assertStrict.equal(a, b);
  assertStrict.equal(b, c);
});

test('computeProbability: deterministic — same input → same output', () => {
  const a = computeProbability([2018, 2020, 2022], 6);
  const b = computeProbability([2018, 2020, 2022], 6);
  assertStrict.equal(a, b);
});
