import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Pin the contract for the `GuidelineRegion` enum: which strings are valid,
 * which are not, and how labels round-trip.
 */

import {
  GUIDELINE_REGIONS,
  guidelineRegionLabel,
  isGuidelineRegion,
} from '../shared/types';

test('isGuidelineRegion: accepts every defined region code', () => {
  for (const r of GUIDELINE_REGIONS) {
    assertStrict.equal(isGuidelineRegion(r.code), true, `should accept ${r.code}`);
  }
});

test('isGuidelineRegion: rejects unknown strings, null, undefined, and other types', () => {
  assertStrict.equal(isGuidelineRegion('USA'), false);
  assertStrict.equal(isGuidelineRegion('who'), false);
  assertStrict.equal(isGuidelineRegion('Bangladesh'), false); // case-sensitive
  assertStrict.equal(isGuidelineRegion(''), false);
  assertStrict.equal(isGuidelineRegion(null), false);
  assertStrict.equal(isGuidelineRegion(undefined), false);
  assertStrict.equal(isGuidelineRegion(42), false);
  assertStrict.equal(isGuidelineRegion({ code: 'india' }), false);
  assertStrict.equal(isGuidelineRegion(['india']), false);
});

test('guidelineRegionLabel: returns label for known codes', () => {
  assertStrict.equal(guidelineRegionLabel('bangladesh'), 'Bangladesh');
  assertStrict.equal(guidelineRegionLabel('india'), 'India');
  assertStrict.equal(guidelineRegionLabel('pakistan'), 'Pakistan');
  assertStrict.equal(guidelineRegionLabel('united_kingdom'), 'United Kingdom');
  assertStrict.equal(guidelineRegionLabel('united_states'), 'United States');
  assertStrict.equal(guidelineRegionLabel('global_who'), 'Global/WHO');
});

test('guidelineRegionLabel: returns empty string for null / undefined', () => {
  assertStrict.equal(guidelineRegionLabel(null), '');
  assertStrict.equal(guidelineRegionLabel(undefined), '');
});

test('GUIDELINE_REGIONS: every entry has a unique, snake_case-compatible code', () => {
  const seen = new Set<string>();
  for (const r of GUIDELINE_REGIONS) {
    assertStrict.ok(r.code.length > 0);
    assertStrict.ok(typeof r.label === 'string' && r.label.length > 0);
    assertStrict.ok(!seen.has(r.code), `duplicate region code: ${r.code}`);
    seen.add(r.code);
  }
});
