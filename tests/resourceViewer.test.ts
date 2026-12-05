import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 3 contract pins for the Resource Viewer pipeline:
 *   - PDF chunks carry a canonical page label ("Page N").
 *   - YouTube timedtext events are grouped into paragraph-aligned chunks
 *     whose `seek_seconds` / `duration_seconds` match the first/last cue
 *     respectively.
 *   - The migration backfills `page_label` for legacy PDF chunks.
 *   - The analytics union accepts the three new event types the viewer fires.
 *   - Source attribution shape includes the new locator fields (typed at
 *     compile time; this is a shape spot-check via the shared types module).
 */

import { canonicalPageLabel } from '../server/resources/pdf';
import { groupEventsIntoParagraphs } from '../server/resources/ingest';
import { chunkText } from '../server/resources/chunking';
import type { EventType } from '../server/analytics/service';
import type {
  ClientEventType,
  ResourceChunk,
  RetrievalResult,
  SourceAttribution,
} from '../shared/types';
import fs from 'fs';
import path from 'path';

test('canonicalPageLabel: numeric page → "Page N"', () => {
  assertStrict.equal(canonicalPageLabel(1), 'Page 1');
  assertStrict.equal(canonicalPageLabel(412), 'Page 412');
  assertStrict.equal(canonicalPageLabel(99999), 'Page 99999');
});

test('canonicalPageLabel: never empty for a positive integer', () => {
  for (const n of [1, 2, 10, 100, 1000]) {
    assertStrict.notStrictEqual(canonicalPageLabel(n), '');
    assertStrict.match(canonicalPageLabel(n), /^Page \d+$/);
  }
});

test('groupEventsIntoParagraphs: skipped empty cues and correct timing', () => {
  const events = [
    { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'Hello' }] },
    { tStartMs: 2000, dDurationMs: 1500, segs: [{ utf8: '' }] }, // skipped (empty)
    { tStartMs: 3500, dDurationMs: 1500, segs: [{ utf8: 'world.' }] }, // ends in '.' → flush
    { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: 'Next sentence.' }] },
  ];
  const chunks = groupEventsIntoParagraphs(events);
  assertStrict.equal(chunks.length, 2);
  assertStrict.equal(chunks[0].text, 'Hello world.');
  // First cue start, seconds.
  assertStrict.equal(chunks[0].seek_seconds, 0);
  // Last cue end in this paragraph: 3500 + 1500 = 5000ms = 5s.
  assertStrict.equal(chunks[0].duration_seconds, 5);
  assertStrict.equal(chunks[1].text, 'Next sentence.');
  assertStrict.equal(chunks[1].seek_seconds, 5);
  assertStrict.equal(chunks[1].duration_seconds, 7);
});

test('groupEventsIntoParagraphs: no cues returns empty', () => {
  assertStrict.deepStrictEqual(groupEventsIntoParagraphs([]), []);
  // cues with only whitespace text are dropped
  assertStrict.deepStrictEqual(
    groupEventsIntoParagraphs([
      { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: '   ' }] },
      { tStartMs: 1000, dDurationMs: 1000, segs: [] },
    ]),
    []
  );
});

test('groupEventsIntoParagraphs: forces a flush every >= 6 cues without a terminator', () => {
  const events = Array.from({ length: 7 }, (_, i) => ({
    tStartMs: i * 1000,
    dDurationMs: 1000,
    segs: [{ utf8: `cue${i}` }],
  }));
  const chunks = groupEventsIntoParagraphs(events);
  // 7 cues with no '.?!…' terminator: first chunk flushes at cue 5 (index 5),
  // then one leftover cue is its own chunk.
  assertStrict.ok(chunks.length >= 2, `expected >=2 chunks, got ${chunks.length}`);
  // Each chunk has both timing fields present and non-negative.
  for (const c of chunks) {
    assertStrict.ok(c.seek_seconds >= 0);
    assertStrict.ok(c.duration_seconds >= c.seek_seconds);
  }
});

test('chunkText: stamps source_start / source_end on emitted chunks', () => {
  const out = chunkText({
    text: 'Alpha paragraph one.\n\nBeta paragraph two.',
    page_start_offset: 100,
    page_number: 7,
    page_label: 'Page 7',
  });
  // Two paragraphs → two chunks (or one merged if too short — we want at
  // least one chunk with the page label).
  assertStrict.ok(out.length >= 1);
  for (const c of out) {
    assertStrict.equal(c.page_number, 7);
    assertStrict.equal(c.page_label, 'Page 7');
    assertStrict.ok(typeof c.source_start === 'number');
    assertStrict.ok(typeof c.source_end === 'number');
    assertStrict.ok(c.source_end >= c.source_start);
  }
});

test('migration 003: backfills page_label for legacy PDF chunks', () => {
  // The compiled output lives at dist/server/tests so the relative path
  // ".." + "db/migrations" would resolve to dist/server/db — which doesn't
  // exist. Walk upward from __dirname until the file is found (project root
  // is the only directory that has db/migrations/003_*.sql).
  const migrationRel = readUpward('db', 'migrations', '003_source_locators.sql');
  const sql = fs.readFileSync(migrationRel, 'utf8');
  // The backfill uses the canonical "Page N" pattern.
  assertStrict.match(
    sql,
    /UPDATE resource_chunks\s+SET page_label\s*=\s*'Page '\s*\|\|\s*page_number::text/i,
    'migration must backfill page_label = "Page " || page_number',
  );
  // Additive — ALTER only, no destructive changes.
  assertStrict.match(sql, /ALTER TABLE resource_chunks\s+ADD COLUMN/i);
  assertStrict.match(sql, /ALTER TABLE sources_used\s+ADD COLUMN/i);
  // Both pages and seek_seconds should land as columns. The migration uses
  // `ADD COLUMN IF NOT EXISTS <col>`, so allow an optional IF NOT EXISTS
  // between ADD COLUMN and the column name.
  for (const col of ['page_label', 'source_start', 'source_end', 'seek_seconds', 'duration_seconds']) {
    assertStrict.match(
      sql,
      new RegExp(`ADD COLUMN(?:\\s+IF NOT EXISTS)?\\s+${col}\\b`, 'i'),
      `must add column ${col}`
    );
  }
});

test('analytics EventType union accepts new viewer events', () => {
  // Spot-check the union members at type level (compile-time) and via string
  // membership (mirror ClientEventType → EventType parity).
  const serverEvents: EventType[] = [
    'source_location_opened',
    'resource_viewed',
    'video_seek_to_source',
    'source_opened',
  ];
  for (const e of serverEvents) {
    assertStrict.ok(typeof e === 'string');
  }
  // ClientEventType mirrors the viewer-relevant subset.
  const clientEvents: ClientEventType[] = [
    'source_opened',
    'resource_viewed',
    'source_location_opened',
    'video_seek_to_source',
  ];
  assertStrict.deepStrictEqual(
    [...clientEvents].sort(),
    [...serverEvents].sort()
  );
});

test('shared types: SourceAttribution / RetrievalResult / ResourceChunk carry the new locator fields', () => {
  // Compile-time check via `as` casts. If a field is missing the build fails.
  const src: SourceAttribution = {
    resource_id: 'r',
    resource_name: 'n',
    resource_type: 'pdf',
    chunk_id: 'c',
    page_number: 1,
    section: null,
    page_label: 'Page 1',
    seek_seconds: null,
    duration_seconds: null,
    excerpt: '',
    relevance_score: 0.5,
  };
  const ret: RetrievalResult = {
    chunk_id: 'c',
    resource_id: 'r',
    content: '',
    page_number: 1,
    section: null,
    page_label: 'Page 1',
    source_start: 0,
    source_end: 100,
    seek_seconds: null,
    duration_seconds: null,
    score: 0.5,
  };
  const chunk: ResourceChunk = {
    id: 'c',
    resource_id: 'r',
    chunk_index: 0,
    content: '',
    page_number: 1,
    section: null,
    page_label: 'Page 1',
    source_start: 0,
    source_end: 100,
    seek_seconds: null,
    duration_seconds: null,
  };
  for (const o of [src, ret, chunk]) {
    assertStrict.equal(o.page_label, 'Page 1');
  }
});

/**
 * Walk upward from the current directory until the requested relative path
 * resolves to an existing file. Used by tests that need to read project-root
 * files regardless of whether they're running from source or compiled dist.
 */
function readUpward(...segments: string[]): string {
  let dir = __dirname;
  // Cap the walk at 6 levels to avoid infinite loops in unexpected layouts.
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, ...segments);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Fall back to the obvious relative path so the failure surfaces the
  // expected location instead of a generic ENOENT.
  return path.join(__dirname, '..', ...segments);
}
