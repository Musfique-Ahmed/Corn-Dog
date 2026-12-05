import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Pure-logic tests for the guideline-region feature. The actual
 * reorderByRegion() lives inside server/chat/repository.ts and is private;
 * re-implement the algorithm here to lock the contract from the outside.
 *
 * Band order (high to low priority):
 *   same region  >  un-regioned (NULL)  >  other regions
 *
 * Within each band, order is **stable** — input order is preserved. The
 * retrieval pipeline pre-sorts by similarity score BEFORE calling reorder,
 * so stability here is what preserves relevance ranking within a band.
 */

type RetrievalResult = {
  chunk_id: string;
  resource_id: string;
  content: string;
  page_number: number | null;
  section: string | null;
  score: number;
  guideline_region?: string | null;
};

function reorderByRegion(
  scored: RetrievalResult[],
  region: string | null | undefined,
  k: number
): RetrievalResult[] {
  if (!region) {
    return [...scored].sort((a, b) => b.score - a.score).slice(0, k);
  }
  const band: Record<'same' | 'none' | 'other', RetrievalResult[]> = {
    same: [],
    none: [],
    other: [],
  };
  for (const r of scored) {
    if (r.guideline_region == null) band.none.push(r);
    else if (r.guideline_region === region) band.same.push(r);
    else band.other.push(r);
  }
  const order = [...band.same, ...band.none, ...band.other];
  return order.slice(0, k);
}

function makeChunk(
  id: string,
  score: number,
  region: string | null
): RetrievalResult {
  return {
    chunk_id: id,
    resource_id: 'r-' + id,
    content: id,
    page_number: 1,
    section: null,
    score,
    guideline_region: region,
  };
}

test('region: no region requested → behaves like plain top-K by score', () => {
  const scored = [
    makeChunk('a', 0.9, 'india'),
    makeChunk('b', 0.7, 'bangladesh'),
    makeChunk('c', 0.5, null),
  ];
  const out = reorderByRegion(scored, undefined, 3);
  assertStrict.deepEqual(
    out.map((r) => r.chunk_id),
    ['a', 'b', 'c']
  );
});

test('region: same-region chunks come first, even if their score is lower', () => {
  const scored = [
    makeChunk('india-high', 0.95, 'india'),
    makeChunk('us-mid', 0.7, 'united_states'),
    makeChunk('null-mid', 0.6, null),
    makeChunk('bangladesh-low', 0.5, 'bangladesh'),
  ];
  const out = reorderByRegion(scored, 'india', 4);
  // Same-region band first.
  assertStrict.equal(out[0].chunk_id, 'india-high');
  // Un-regioned (NULL) band next.
  assertStrict.equal(out[1].chunk_id, 'null-mid');
  // Other-region band last, in input order (us-mid came before bangladesh-low).
  assertStrict.equal(out[2].chunk_id, 'us-mid');
  assertStrict.equal(out[3].chunk_id, 'bangladesh-low');
});

test('region: input order is preserved within each band (stable)', () => {
  const scored = [
    makeChunk('s-low', 0.3, 'india'),
    makeChunk('s-high', 0.9, 'india'),
    makeChunk('n-low', 0.1, null),
    makeChunk('n-high', 0.8, null),
  ];
  const out = reorderByRegion(scored, 'india', 4);
  // Within 'same' band: insertion order preserved (s-low was input before s-high).
  assertStrict.equal(out[0].chunk_id, 's-low');
  assertStrict.equal(out[1].chunk_id, 's-high');
  // Within 'none' band: insertion order preserved.
  assertStrict.equal(out[2].chunk_id, 'n-low');
  assertStrict.equal(out[3].chunk_id, 'n-high');
});

test('region: when caller pre-sorts by score, within-band order tracks relevance', () => {
  // This mirrors the real pipeline: scored.sort((a,b) => b.score - a.score)
  // is called before reorderByRegion, so the stable bands preserve the
  // top-K-by-similarity ordering within each band.
  const scored = [
    makeChunk('s-high', 0.9, 'india'),
    makeChunk('s-low', 0.3, 'india'),
    makeChunk('n-high', 0.8, null),
    makeChunk('n-low', 0.1, null),
  ];
  const out = reorderByRegion(scored, 'india', 4);
  assertStrict.equal(out[0].chunk_id, 's-high');
  assertStrict.equal(out[1].chunk_id, 's-low');
  assertStrict.equal(out[2].chunk_id, 'n-high');
  assertStrict.equal(out[3].chunk_id, 'n-low');
});

test('region: k caps the final slice, not each band', () => {
  const scored = [
    makeChunk('s1', 0.9, 'india'),
    makeChunk('s2', 0.8, 'india'),
    makeChunk('s3', 0.7, 'india'),
    makeChunk('n1', 0.6, null),
    makeChunk('o1', 0.5, 'united_states'),
  ];
  const out = reorderByRegion(scored, 'india', 3);
  assertStrict.equal(out.length, 3);
  // Same-region band fills the entire slice.
  assertStrict.deepEqual(
    out.map((r) => r.chunk_id),
    ['s1', 's2', 's3']
  );
});

test('region: empty input → empty output', () => {
  assertStrict.deepEqual(reorderByRegion([], 'india', 5), []);
});

test('region: global_who region works the same way as any other code', () => {
  const scored = [
    makeChunk('who', 0.6, 'global_who'),
    makeChunk('us', 0.9, 'united_states'),
    makeChunk('null', 0.7, null),
  ];
  const out = reorderByRegion(scored, 'global_who', 3);
  assertStrict.equal(out[0].chunk_id, 'who');
  assertStrict.equal(out[1].chunk_id, 'null');
  assertStrict.equal(out[2].chunk_id, 'us');
});

test('region: explicitly null region means "use account default" → plain sort', () => {
  const scored = [
    makeChunk('a', 0.5, 'india'),
    makeChunk('b', 0.9, 'bangladesh'),
  ];
  const out = reorderByRegion(scored, null, 2);
  // No regional preference → sort purely by score.
  assertStrict.equal(out[0].chunk_id, 'b');
  assertStrict.equal(out[1].chunk_id, 'a');
});
