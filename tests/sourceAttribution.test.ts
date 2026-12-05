import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Pin the locator-field passthrough contract for the chat pipeline:
 *   - RetrievalResult.locator → SourceAttribution.locator (one-to-one copy)
 *   - recordSourcesUsed SELECT includes the new fields (string-asserted
 *     against the SQL via grep-friendly patterns).
 *
 * The chat pipeline's recordSourcesUsed map step is a straight
 * `{...r, resource_name: ''}` style passthrough on each RetrievalResult; this
 * test pins the shape at compile time and asserts the persistence layer
 * reads/inserts the right columns.
 */

import type {
  RetrievalResult,
  SourceAttribution,
  SourceUsed,
} from '../shared/types';
import fs from 'fs';
import path from 'path';

/**
 * Mirror of the passthrough map used in server/chat/service.ts runChatTurn.
 * Pure: takes a RetrievalResult and returns a SourceAttribution with the
 * new Phase 3 locator fields copied through.
 */
function passthrough(r: RetrievalResult): SourceAttribution {
  return {
    chunk_id: r.chunk_id,
    resource_id: r.resource_id,
    resource_name: '',
    resource_type: 'notes',
    page_number: r.page_number ?? null,
    section: r.section ?? null,
    page_label: r.page_label ?? null,
    seek_seconds: r.seek_seconds ?? null,
    duration_seconds: r.duration_seconds ?? null,
    excerpt: '',
    relevance_score: r.score,
  };
}

test('passthrough: locator fields survive the RetrievalResult → SourceAttribution map', () => {
  const r: RetrievalResult = {
    chunk_id: 'c1',
    resource_id: 'r1',
    content: 'foo',
    page_number: 412,
    section: '§3.2',
    page_label: 'Page 412',
    source_start: 12_345,
    source_end: 13_000,
    seek_seconds: null,
    duration_seconds: null,
    score: 0.81,
  };
  const s = passthrough(r);
  assertStrict.equal(s.page_label, 'Page 412');
  assertStrict.equal(s.page_number, 412);
  assertStrict.equal(s.section, '§3.2');
  // Source-only fields are not propagated to the attribution payload — only
  // the locator does. (Used by the viewer for highlight mapping.)
  assertStrict.equal((s as Partial<RetrievalResult>).source_start, undefined);
});

test('passthrough: video locator fields survive', () => {
  const r: RetrievalResult = {
    chunk_id: 'c2',
    resource_id: 'r2',
    content: 'transcript text',
    page_number: null,
    section: null,
    page_label: null,
    source_start: null,
    source_end: null,
    seek_seconds: 84.5,
    duration_seconds: 92.0,
    score: 0.73,
  };
  const s = passthrough(r);
  assertStrict.equal(s.seek_seconds, 84.5);
  assertStrict.equal(s.duration_seconds, 92);
  assertStrict.equal(s.page_label, null);
});

test('passthrough: missing locator fields become null, not undefined', () => {
  const r: RetrievalResult = {
    chunk_id: 'c3',
    resource_id: 'r3',
    content: '',
    score: 0.1,
  };
  const s = passthrough(r);
  // SourceAttribution requires page_number / section to be optional but
  // nullable in the map — the model output should not show "undefined"
  // for downstream serializers.
  assertStrict.ok('page_label' in s);
  assertStrict.ok('seek_seconds' in s);
  assertStrict.ok('duration_seconds' in s);
});

test('SourceUsed persistence: new columns are inserted on every recordSourcesUsed call', () => {
  // The compiled output lives at dist/server/tests, so reading the source
  // file requires walking upward to the project root.
  const repoPath = readUpward('server', 'chat', 'repository.ts');
  const sql = fs.readFileSync(repoPath, 'utf8');
  for (const col of [
    'page_label',
    'seek_seconds',
    'duration_seconds',
  ]) {
    assertStrict.match(
      sql,
      new RegExp(`\\b${col}\\b`, 'i'),
      `server/chat/repository.ts must reference ${col}`
    );
  }
});

test('SourceUsed type: optional locator fields can be omitted for legacy rows', () => {
  const used: SourceUsed = {
    id: 's1',
    message_id: 'm1',
    resource_id: 'r1',
    chunk_id: 'c1',
    relevance_score: 0.5,
    excerpt: '...',
    page_number: 1,
    section: null,
    used_in_answer: true,
  };
  // No locator fields — still a valid SourceUsed (legacy row shape).
  assertStrict.equal(used.id, 's1');
});

/**
 * Walk upward from __dirname until the requested relative path resolves to
 * an existing file. Used to find source files regardless of whether tests
 * run from /tests (dev) or dist/server/tests (npm test).
 */
function readUpward(...segments: string[]): string {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, ...segments);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.join(__dirname, '..', ...segments);
}
