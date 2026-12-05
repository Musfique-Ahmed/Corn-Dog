import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Pure-logic tests for the region-aware system prompt builder. The real
 * `buildSystemPrompt` lives in server/chat/prompt.ts and is exported — we
 * import it so the test pins the production prompt directly.
 *
 * Contract:
 *   - When `options.guideline_region` is set, the prompt mentions the region
 *     and tells the model to prefer that region's evidence.
 *   - When NO region is set, the prompt has no regional language at all
 *     (so an unset user is not falsely told a regional preference exists).
 *   - When the region is set but the retrieval has NO same-region chunks,
 *     the prompt explicitly instructs the model to surface that gap rather
 *     than invent regional guidance.
 */

import { buildSystemPrompt } from '../server/chat/prompt';
import { guidelineRegionLabel } from '../shared/types';
import type { GuidelineRegion, RetrievalResult, UserPreferences } from '../shared/types';

const prefs: UserPreferences = {
  user_id: 'u1',
  theme: 'system',
  response_style: 'balanced',
  study_level: 'clinical',
  language: 'english',
  medical_terminology: 'standard',
  show_sources: true,
  show_confidence: true,
  show_insights: true,
  strict_source_mode: false,
  audiobook_enabled: false,
  show_visualizations: false,
};

function chunk(score: number, region: GuidelineRegion | null, id = 'c'): RetrievalResult {
  return {
    chunk_id: id,
    resource_id: 'r-' + id,
    content: 'Excerpt content',
    page_number: 1,
    section: null,
    score,
    guideline_region: region,
  };
}

test('prompt: no region → prompt has no regional guidance at all', () => {
  const prompt = buildSystemPrompt(prefs, [], { strict_source_mode: false, guideline_region: undefined });
  assertStrict.ok(!/CLINICAL GUIDELINES REGION/i.test(prompt));
  assertStrict.ok(!/region/i.test(prompt));
});

test('prompt: explicit region null → prompt has no regional guidance', () => {
  const prompt = buildSystemPrompt(prefs, [], { strict_source_mode: false, guideline_region: null });
  assertStrict.ok(!/CLINICAL GUIDELINES REGION/i.test(prompt));
});

test('prompt: region set with same-region retrieval → prompt names region and prefers its evidence', () => {
  const retrieval = [chunk(0.9, 'india'), chunk(0.5, 'united_states')];
  const prompt = buildSystemPrompt(prefs, retrieval, { strict_source_mode: false, guideline_region: 'india' });
  assertStrict.ok(/CLINICAL GUIDELINES REGION/i.test(prompt));
  assertStrict.ok(prompt.includes(guidelineRegionLabel('india')));
  assertStrict.ok(/prefer evidence and conventions from India/i.test(prompt));
});

test('prompt: region set but NO same-region retrieval → prompt surfaces the gap', () => {
  const retrieval = [chunk(0.9, 'united_states'), chunk(0.5, 'bangladesh')];
  const prompt = buildSystemPrompt(prefs, retrieval, { strict_source_mode: false, guideline_region: 'india' });
  assertStrict.ok(/No source excerpts in the current chat are tagged for India/i.test(prompt));
  assertStrict.ok(/do not invent regional guidelines/i.test(prompt));
});

test('prompt: global_who region works the same way', () => {
  const prompt = buildSystemPrompt(prefs, [], { strict_source_mode: false, guideline_region: 'global_who' });
  assertStrict.ok(prompt.includes('Global/WHO'));
  assertStrict.ok(/prefer evidence and conventions from Global\/WHO/i.test(prompt));
});

test('prompt: region block does not leak into evidence list', () => {
  // The numbered evidence list must remain in a separate "EVIDENCE FROM
  // SELECTED RESOURCES" block; the region block lives above it.
  const prompt = buildSystemPrompt(prefs, [chunk(0.9, 'india')], { strict_source_mode: false, guideline_region: 'india' });
  const regionIdx = prompt.indexOf('CLINICAL GUIDELINES REGION');
  const evidenceIdx = prompt.indexOf('EVIDENCE FROM SELECTED RESOURCES');
  assertStrict.ok(regionIdx >= 0 && evidenceIdx >= 0);
  assertStrict.ok(regionIdx < evidenceIdx);
});