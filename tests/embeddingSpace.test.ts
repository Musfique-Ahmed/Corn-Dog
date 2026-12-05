import test from 'node:test';
import assertStrict from 'node:assert/strict';

import {
  LEXICAL_SPACE,
  comparable,
  cosineSimilarity,
  spaceFor,
} from '../server/utils/embeddingSpace';
import { lexicalHashVector } from '../server/utils/embeddingFallback';

/**
 * The embedding space: a vector's coordinates only mean something
 * relative to the model that produced them.
 *
 * The defect this closes: the retrieval path compared two vectors by
 * their first `min(a.length, b.length)` components. A 768-dimension
 * semantic query was therefore scored against the first 64 components
 * of a 64-dimension lexical-hash chunk — a number that looked like a
 * relevance score, fed into `sources_used.relevance_score`, and from
 * there into the confidence score the student was shown.
 *
 * A chunk in the wrong space is not weak evidence. It is not evidence.
 * It is excluded.
 */

test('two vectors of different widths are not comparable', () => {
  const semantic = new Array(768).fill(0);
  semantic[0] = 1;
  const lexical = new Array(64).fill(0);
  lexical[0] = 1;

  assertStrict.equal(comparable(semantic, lexical), false);
  assertStrict.equal(comparable(lexical, semantic), false);
});

test('a cross-space comparison scores zero rather than truncating', () => {
  // The old implementation clipped to the shorter length and returned
  // 1.0 for these two — a perfect score between vectors that share no
  // coordinate system.
  const semantic = new Array(768).fill(0);
  semantic[0] = 1;
  const lexical = new Array(64).fill(0);
  lexical[0] = 1;

  assertStrict.equal(cosineSimilarity(semantic, lexical), 0);
  assertStrict.equal(cosineSimilarity(lexical, semantic), 0);
});

test('a mismatch is not a near-zero score — it is exactly zero', () => {
  // A near-zero score would still rank above a true zero and could
  // still be surfaced as evidence. The distinction matters: the
  // retrieval path drops the chunk outright.
  const a = [1, 0, 0, 0];
  const b = [1, 0, 0, 0, 0.5, 0.5];
  assertStrict.equal(cosineSimilarity(a, b), 0);
});

test('vectors of the same width are comparable and score normally', () => {
  const a = [1, 0, 0];
  const b = [1, 0, 0];
  assertStrict.equal(comparable(a, b), true);
  assertStrict.ok(Math.abs(cosineSimilarity(a, b) - 1) < 1e-9);
});

test('two vectors in the same space with different directions score 0', () => {
  const a = [1, 0];
  const b = [0, 1];
  assertStrict.equal(cosineSimilarity(a, b), 0);
});

test('the lexical fallback is a self-consistent space', () => {
  // Every fallback vector has the same width, so fallback vectors are
  // comparable with one another — which is what makes the fallback
  // path work at all.
  const a = lexicalHashVector('the renin-angiotensin system');
  const b = lexicalHashVector('the renin-angiotensin system');
  const c = lexicalHashVector('mitral valve replacement');

  assertStrict.equal(a.length, 64);
  assertStrict.equal(b.length, 64);
  assertStrict.equal(c.length, 64);

  // Identical text scores 1; the norm is 1 so the vectors are unit
  // length and the score is a plain cosine.
  assertStrict.ok(Math.abs(cosineSimilarity(a, b) - 1) < 1e-9);
});

test('spaceFor distinguishes models that share a width', () => {
  const a = spaceFor('nomic-embed-text', 768);
  const b = spaceFor('mxbai-embed-large', 768);
  // Same width, different models — different spaces. The width alone
  // is not enough to establish comparability.
  assertStrict.notEqual(a.model, b.model);
});

test('spaceFor treats an absent model as the lexical space', () => {
  assertStrict.equal(spaceFor(null, 64).model, LEXICAL_SPACE);
  assertStrict.equal(spaceFor(undefined, 64).model, LEXICAL_SPACE);
});
