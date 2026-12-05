import test from 'node:test';
import assert from 'node:assert/strict';
import { lexicalHashVector } from '../server/utils/embeddingFallback';

test('lexicalHashVector returns L2-normalized 64-dim vectors', () => {
  const v = lexicalHashVector('the quick brown fox jumps over the lazy dog');
  assert.equal(v.length, 64);
  let norm = 0;
  for (const x of v) norm += x * x;
  assert.ok(Math.abs(Math.sqrt(norm) - 1) < 1e-9, 'should be unit length');
});

test('lexicalHashVector is deterministic for the same input', () => {
  const a = lexicalHashVector('vitamin C deficiency causes scurvy');
  const b = lexicalHashVector('vitamin C deficiency causes scurvy');
  assert.deepEqual(a, b);
});

test('lexicalHashVector differs across unrelated inputs', () => {
  const a = lexicalHashVector('scurvy is vitamin C deficiency');
  const b = lexicalHashVector('cardiac cycle systole diastole');
  // cosine similarity should be small for unrelated sentences
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const cos = dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
  assert.ok(cos < 0.5, 'expected low similarity for unrelated text');
});

test('lexicalHashVector is more similar for related inputs', () => {
  const a = lexicalHashVector('vitamin C deficiency causes scurvy');
  const b = lexicalHashVector('scurvy is caused by a vitamin C deficiency');
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const cos = dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
  assert.ok(cos > 0.3, 'expected decent similarity for related text');
});

test('lexicalHashVector ignores punctuation and short tokens', () => {
  const a = lexicalHashVector('hi, hello!');
  const b = lexicalHashVector('hello hi');
  // "hi" and "hello" are both length <= 2 or 5 — only "hello" survives.
  // They should still share at least one coordinate mass.
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const cos = dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
  assert.ok(cos > 0);
});
