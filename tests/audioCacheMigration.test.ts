import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

/**
 * Phase 3 contract pins for the audio_cache migration (004_tts_audio_cache.sql):
 *   - The migration is idempotent / non-destructive: pure CREATE TABLE + CREATE INDEX.
 *   - `audio_cache.content_hash` is the cache key, paired with `voice` via UNIQUE.
 *   - Both message_id and chat_id are indexed for back-lookups (the audio route
 *     resolves cacheId via message_id and admin-evicts via message_id).
 *   - File naming matches `004_tts_audio_cache.sql` exactly.
 */

test('migration 004_tts_audio_cache.sql: creates audio_cache with the expected shape', () => {
  const migrationRel = readUpward('db', 'migrations', '004_tts_audio_cache.sql');
  const sql = fs.readFileSync(migrationRel, 'utf8');
  // Table name.
  assertStrict.match(sql, /CREATE TABLE\s+audio_cache\b/i);
  // Required columns.
  for (const col of [
    'id',
    'content_hash',
    'chat_id',
    'message_id',
    'voice',
    'byte_size',
    'duration_seconds',
    'created_at',
  ]) {
    assertStrict.match(
      sql,
      new RegExp(`\\b${col}\\b`, 'i'),
      `must mention column ${col}`
    );
  }
  // Cache key — same narration in different voices is allowed.
  assertStrict.match(sql, /UNIQUE\s*\(\s*content_hash\s*,\s*voice\s*\)/i);
  // Both indexes for back-lookups.
  assertStrict.match(sql, /CREATE\s+INDEX\s+audio_cache_message_idx\s+ON\s+audio_cache\s*\(\s*message_id\s*\)/i);
  assertStrict.match(sql, /CREATE\s+INDEX\s+audio_cache_chat_idx\s+ON\s+audio_cache\s*\(\s*chat_id\s*\)/i);
  // Pure additive migration — no destructive ALTER TABLE / DROP.
  assertStrict.doesNotMatch(sql, /DROP\s+TABLE/i);
  assertStrict.doesNotMatch(sql, /DROP\s+COLUMN/i);
});

/**
 * Walk upward from __dirname until the requested relative path resolves
 * to an existing file. Used so tests can read project-root files whether
 * they're running from source or compiled dist.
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