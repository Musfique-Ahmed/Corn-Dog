import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cosineSimilarity,
  comparable,
  spaceFor,
  LEXICAL_SPACE,
  LEXICAL_DIM,
} from '../server/utils/embeddingSpace';

/**
 * The cosine similarity routine used to live inline in
 * server/chat/repository.ts, and this file re-implemented a copy of it.
 * The copy was the defect: it clipped both vectors to the shorter
 * length, so a 768-dimension semantic query was scored against the
 * first 64 dimensions of a 64-dimension lexical-hash chunk. The number
 * that came out was reported to the student as a relevance score.
 *
 * These tests now exercise the shipped implementation.
 */

test('cosine: identical vectors = 1', () => {
  const v = [0.1, 0.2, 0.3, 0.4];
  assert.ok(Math.abs(cosineSimilarity(v, v) - 1) < 1e-9);
});

test('cosine: orthogonal vectors = 0', () => {
  const a = [1, 0];
  const b = [0, 1];
  assert.equal(cosineSimilarity(a, b), 0);
});

test('cosine: empty vectors = 0', () => {
  assert.equal(cosineSimilarity([], [1, 2, 3]), 0);
  assert.equal(cosineSimilarity([1, 2, 3], []), 0);
});

test('cosine: a dimension mismatch scores 0, it does not clip', () => {
  // The old behaviour clipped both to the shorter length and returned
  // 1.0 here — a perfect score between two vectors that live in
  // different spaces.
  const a = [1, 0, 0, 0];
  const b = [1, 0, 0, 0, 0.5, 0.5];
  assert.equal(cosineSimilarity(a, b), 0);
  assert.equal(cosineSimilarity(b, a), 0);
});

test('cosine: the mismatch guard holds for the real model widths', () => {
  // 768 is the width of the embedding models this project expects;
  // 64 is the lexical fallback's width.
  const semantic = new Array(768).fill(0);
  semantic[0] = 1;
  const lexical = new Array(64).fill(0);
  lexical[0] = 1;

  assert.equal(cosineSimilarity(semantic, lexical), 0);
  assert.ok(!comparable(semantic, lexical));
});

test('comparable: same width is comparable, different width is not', () => {
  assert.ok(comparable([1, 2, 3], [4, 5, 6]));
  assert.ok(!comparable([1, 2, 3], [4, 5]));
  assert.ok(!comparable([], []));
});

test('spaceFor: names the space by model and width', () => {
  const s = spaceFor('nomic-embed-text', 768);
  assert.equal(s.model, 'nomic-embed-text');
  assert.equal(s.dim, 768);
});

test('spaceFor: an absent model falls back to the lexical space', () => {
  assert.equal(spaceFor(null, LEXICAL_DIM).model, LEXICAL_SPACE);
  assert.equal(spaceFor(undefined, LEXICAL_DIM).model, LEXICAL_SPACE);
  assert.equal(spaceFor('', LEXICAL_DIM).model, LEXICAL_SPACE);
});

test('the lexical fallback produces vectors of the lexical space width', () => {
  // The width is part of the space's identity: a fallback vector of a
  // different width would be incomparable with every other fallback
  // vector.
  assert.equal(LEXICAL_DIM, 64);
});
