import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * The confidence calculator lives in server/chat/confidence.ts. We import
 * the real functions here (they ARE exported) so this test pins the
 * production behavior. The two key contracts:
 *   1. score is always in [0, 0.99]
 *   2. level thresholds: ≥0.7 high, ≥0.45 moderate, else low
 */

import { calculateAnswerConfidence, extractSupportedClaims } from '../server/chat/confidence';

function ret(score: number, n = 5): any[] {
  return Array.from({ length: n }, () => ({ resource_id: 'r1', chunk_id: 'c1', content: 'x', score }));
}

test('confidence: empty answer, no retrieval, no resources → low score with reason', () => {
  const r = calculateAnswerConfidence({ answer: '', retrieval: [], selectedResourceCount: 0 });
  assertStrict.ok(r.score >= 0 && r.score <= 0.99);
  assertStrict.equal(r.level, 'low');
  assertStrict.ok(r.reasons.some((s) => /no study resources/i.test(s)));
});

test('confidence: strong retrieval + citations + no resources still capped', () => {
  const r = calculateAnswerConfidence({
    answer: 'According to [1] and [2] the answer is X. [3] supports this.',
    retrieval: ret(0.9),
    selectedResourceCount: 0,
  });
  assertStrict.ok(r.score > 0.45);
  assertStrict.equal(r.level, 'moderate');
});

test('confidence: hedged language lowers score', () => {
  const noHedge = calculateAnswerConfidence({
    answer: 'Vitamin C deficiency causes scurvy. [1] confirms this.',
    retrieval: ret(0.9),
    selectedResourceCount: 2,
  });
  const hedged = calculateAnswerConfidence({
    answer: "I'm not sure, but Vitamin C deficiency may cause scurvy. [1] supports this.",
    retrieval: ret(0.9),
    selectedResourceCount: 2,
  });
  assertStrict.ok(hedged.score < noHedge.score, `hedged (${hedged.score}) should be < clean (${noHedge.score})`);
  assertStrict.ok(hedged.reasons.some((s) => /hedged/i.test(s)));
});

test('confidence: empty retrieval with selected resources adds reason', () => {
  const r = calculateAnswerConfidence({
    answer: 'Some answer without citations.',
    retrieval: [],
    selectedResourceCount: 2,
  });
  assertStrict.ok(r.reasons.some((s) => /did not provide matching excerpts/i.test(s)));
});

test('confidence: no citations when retrieval is present adds reason', () => {
  const r = calculateAnswerConfidence({
    answer: 'An answer without any bracket citations at all.',
    retrieval: ret(0.8),
    selectedResourceCount: 1,
  });
  assertStrict.ok(r.reasons.some((s) => /did not explicitly cite/i.test(s)));
});

test('confidence: score never exceeds 0.99', () => {
  const r = calculateAnswerConfidence({
    answer: '[1] [2] [3] [4] [5] strong match everywhere.',
    retrieval: ret(1),
    selectedResourceCount: 5,
  });
  assertStrict.ok(r.score <= 0.99);
});

test('confidence: score never below 0', () => {
  const r = calculateAnswerConfidence({
    answer: "I'm not sure, I don't know, I cannot find anything, unclear, I'm unable to answer.",
    retrieval: [],
    selectedResourceCount: 0,
  });
  assertStrict.ok(r.score >= 0);
});

test('confidence: level thresholds: ≥0.7 high, ≥0.45 moderate, else low', () => {
  // We can't easily hit exact thresholds without internal access, but we can
  // assert level monotonicity with controlled inputs.
  const low = calculateAnswerConfidence({ answer: 'x', retrieval: [], selectedResourceCount: 0 });
  const high = calculateAnswerConfidence({
    answer: '[1] [2] [3]',
    retrieval: ret(1, 5),
    selectedResourceCount: 3,
  });
  assertStrict.ok(high.score > low.score);
  assertStrict.equal(low.level, 'low');
  assertStrict.equal(high.level, 'high');
});

test('extractSupportedClaims: filters out-of-range citations', () => {
  const r = extractSupportedClaims('See [1] and [3] and [99].', 3);
  assertStrict.deepEqual(r.cited, [1, 3]);
  assertStrict.deepEqual(r.unsupported, [2]);
});

test('extractSupportedClaims: zero retrieval → empty', () => {
  const r = extractSupportedClaims('[1] [2] [3]', 0);
  assertStrict.deepEqual(r.cited, []);
  assertStrict.deepEqual(r.unsupported, []);
});

test('extractSupportedClaims: deduplicates repeated citations', () => {
  const r = extractSupportedClaims('[2] [2] [2] [1]', 3);
  assertStrict.deepEqual(r.cited, [2, 1]);
  assertStrict.deepEqual(r.unsupported, [3]);
});

test('extractSupportedClaims: no citations at all → all unsupported', () => {
  const r = extractSupportedClaims('No citations here.', 3);
  assertStrict.deepEqual(r.cited, []);
  assertStrict.deepEqual(r.unsupported, [1, 2, 3]);
});

// ---------------------------------------------------------------------------
// The defects the tests above did not catch.
//
// The formula used to add a flat `+0.2` to every answer, so an answer
// that found nothing and cited nothing still reported 20% confidence.
// It also counted `[n]` markers without checking them, so an answer
// citing `[1] [2] [3] [4] [5]` against two retrieved sources got full
// credit for five citations — three of which named nothing.
// ---------------------------------------------------------------------------

test('confidence: an answer with no evidence scores zero', () => {
  // The old formula gave this 0.2 (the flat baseline) minus the
  // resource penalty, floored at 0. The point is that nothing is
  // earned here: no retrieval, no citations, no resources.
  const r = calculateAnswerConfidence({
    answer: 'The answer to your question.',
    retrieval: [],
    selectedResourceCount: 0,
  });
  assertStrict.equal(r.score, 0);
  assertStrict.equal(r.level, 'low');
});

test('confidence: the score is no longer inflated by a constant term', () => {
  // Two answers, identical except for one grounded citation. The
  // difference between them must be the citation's contribution — not
  // a constant that is added either way.
  const withCitation = calculateAnswerConfidence({
    answer: 'Grounded claim. [1]',
    retrieval: ret(0.8),
    selectedResourceCount: 1,
  });
  const withoutCitation = calculateAnswerConfidence({
    answer: 'Grounded claim.',
    retrieval: ret(0.8),
    selectedResourceCount: 1,
  });
  assertStrict.ok(
    withCitation.score > withoutCitation.score,
    `cited (${withCitation.score}) should score above uncited (${withoutCitation.score})`
  );
});

test('confidence: citations that name no source are penalised', () => {
  // Three retrieved sources; the answer cites [1] and then [99] twice.
  // [99] does not exist. The old formula counted three citation
  // markers and saturated the citation term at three.
  const clean = calculateAnswerConfidence({
    answer: 'Claim supported by the source. [1]',
    retrieval: ret(0.8, 3),
    selectedResourceCount: 3,
  });
  const fabricated = calculateAnswerConfidence({
    answer: 'Claim supported by the source. [1] [99] [99]',
    retrieval: ret(0.8, 3),
    selectedResourceCount: 3,
  });
  assertStrict.ok(
    fabricated.score < clean.score,
    `fabricated (${fabricated.score}) should score below clean (${clean.score})`
  );
});

test('confidence: a fabricated citation is reported', () => {
  const r = calculateAnswerConfidence({
    answer: 'Claim. [1] [99]',
    retrieval: ret(0.8, 2),
    selectedResourceCount: 2,
  });
  assertStrict.deepEqual(r.fabricated_citations, [99]);
  assertStrict.ok(
    r.reasons.some((s) => /do not correspond to any retrieved source/i.test(s))
  );
});

test('confidence: retrieved sources that were not cited are reported', () => {
  const r = calculateAnswerConfidence({
    answer: 'Claim supported by one source. [1]',
    retrieval: ret(0.8, 4),
    selectedResourceCount: 4,
  });
  assertStrict.deepEqual(r.unsupported_citations, [2, 3, 4]);
  assertStrict.ok(
    r.reasons.some((s) => /were not cited/i.test(s)),
    `expected a reason naming the uncited sources, got: ${JSON.stringify(r.reasons)}`
  );
});

test('confidence: an answer citing every retrieved source is fully supported', () => {
  const r = calculateAnswerConfidence({
    answer: 'Claim one [1]. Claim two [2]. Claim three [3].',
    retrieval: ret(0.9, 3),
    selectedResourceCount: 3,
  });
  assertStrict.deepEqual(r.unsupported_citations, []);
  assertStrict.deepEqual(r.fabricated_citations, []);
});

test('confidence: the score cannot reach 1.0', () => {
  // The product's claim is that the score stops short of certainty.
  const r = calculateAnswerConfidence({
    answer: '[1] [2] [3] [4] [5] [6] [7] [8]',
    retrieval: ret(1, 8),
    selectedResourceCount: 8,
  });
  assertStrict.ok(r.score <= 0.99, `expected <= 0.99, got ${r.score}`);
});

test('confidence: a well-grounded answer lands in the high band', () => {
  const r = calculateAnswerConfidence({
    answer: 'First [1]. Second [2]. Third [3].',
    retrieval: ret(0.9, 3),
    selectedResourceCount: 3,
  });
  assertStrict.equal(r.level, 'high', `expected high, got ${r.level} (${r.score})`);
});
