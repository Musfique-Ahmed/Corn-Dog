import test from 'node:test';
import assertStrict from 'node:assert/strict';
import {
  buildNarratableQueue,
  indexOfTrack,
  nextTrack,
  prevTrack,
  audiobookStorageKey,
  AUDIOBOOK_STORAGE_PREFIX,
} from '../shared/audiobookQueue';
import type { Message } from '../shared/types';

/**
 * Phase 3 contract pins for the Audiobook narratable queue:
 *   - Only assistant messages with non-empty content are narratable.
 *   - Order is ascending createdAt, tie-broken by id for stability.
 *   - The user / system / empty messages are dropped silently.
 *   - Track navigation is well-defined at the boundaries (first / last / unknown).
 *   - Storage key is namespaced under `trustcal.audiobook.<chatId>`.
 */

function msg(overrides: Partial<Message> & { id: string; role: Message['role']; content: string }): Message {
  return {
    id: overrides.id,
    chat_id: overrides.chat_id ?? 'chat-1',
    role: overrides.role,
    content: overrides.content,
    created_at: overrides.created_at ?? '2024-01-01T00:00:00Z',
    confidence_score: null,
    generation_meta: null,
  };
}

test('buildNarratableQueue: empty input → empty queue', () => {
  assertStrict.deepStrictEqual(buildNarratableQueue([]), []);
});

test('buildNarratableQueue: only user messages → empty queue', () => {
  const out = buildNarratableQueue([
    msg({ id: 'u1', role: 'user', content: 'hi?' }),
    msg({ id: 'u2', role: 'user', content: 'still there?' }),
  ]);
  assertStrict.deepStrictEqual(out, []);
});

test('buildNarratableQueue: mixed → only assistant ids, in createdAt order', () => {
  const out = buildNarratableQueue([
    msg({ id: 'a1', role: 'assistant', content: 'first', created_at: '2024-01-01T00:00:01Z' }),
    msg({ id: 'u1', role: 'user', content: 'q1', created_at: '2024-01-01T00:00:00Z' }),
    msg({ id: 'a2', role: 'assistant', content: 'second', created_at: '2024-01-01T00:00:02Z' }),
    msg({ id: 's1', role: 'system', content: 'sys', created_at: '2024-01-01T00:00:00.5Z' }),
  ]);
  assertStrict.deepStrictEqual(out, ['a1', 'a2']);
});

test('buildNarratableQueue: empty / whitespace assistant content is dropped', () => {
  const out = buildNarratableQueue([
    msg({ id: 'a1', role: 'assistant', content: '   \n  ' }),
    msg({ id: 'a2', role: 'assistant', content: '' }),
    msg({ id: 'a3', role: 'assistant', content: 'real content' }),
  ]);
  assertStrict.deepStrictEqual(out, ['a3']);
});

test('buildNarratableQueue: identical timestamps break ties by id ascending', () => {
  const out = buildNarratableQueue([
    msg({ id: 'c', role: 'assistant', content: 'c', created_at: '2024-01-01T00:00:00Z' }),
    msg({ id: 'a', role: 'assistant', content: 'a', created_at: '2024-01-01T00:00:00Z' }),
    msg({ id: 'b', role: 'assistant', content: 'b', created_at: '2024-01-01T00:00:00Z' }),
  ]);
  assertStrict.deepStrictEqual(out, ['a', 'b', 'c']);
});

test('buildNarratableQueue: non-string content is filtered out', () => {
  const bad = msg({ id: 'a1', role: 'assistant', content: 'ok' });
  // Force non-string content to exercise the typeof check.
  (bad as unknown as { content: unknown }).content = 42;
  const out = buildNarratableQueue([bad]);
  assertStrict.deepStrictEqual(out, []);
});

test('indexOfTrack: returns -1 on empty / null / missing', () => {
  assertStrict.equal(indexOfTrack([], 'x'), -1);
  assertStrict.equal(indexOfTrack(['a', 'b'], null), -1);
  assertStrict.equal(indexOfTrack(['a', 'b'], undefined), -1);
  assertStrict.equal(indexOfTrack(['a', 'b'], 'c'), -1);
});

test('indexOfTrack: returns the position of the message id', () => {
  assertStrict.equal(indexOfTrack(['a', 'b', 'c'], 'b'), 1);
});

test('nextTrack: returns null on empty queue; first id when current is unknown', () => {
  assertStrict.equal(nextTrack([], 'x'), null);
  assertStrict.equal(nextTrack(['a', 'b'], 'z'), 'a');
});

test('nextTrack: walks forward; returns null at the end (no auto-loop)', () => {
  assertStrict.equal(nextTrack(['a', 'b', 'c'], 'a'), 'b');
  assertStrict.equal(nextTrack(['a', 'b', 'c'], 'b'), 'c');
  assertStrict.equal(nextTrack(['a', 'b', 'c'], 'c'), null);
});

test('prevTrack: returns the first track when current is first or unknown', () => {
  assertStrict.equal(prevTrack(['a', 'b', 'c'], 'a'), 'a');
  assertStrict.equal(prevTrack(['a', 'b', 'c'], 'z'), 'a');
  assertStrict.equal(prevTrack([], 'x'), null);
});

test('prevTrack: walks backward to the previous id', () => {
  assertStrict.equal(prevTrack(['a', 'b', 'c'], 'c'), 'b');
  assertStrict.equal(prevTrack(['a', 'b', 'c'], 'b'), 'a');
});

test('audiobookStorageKey: namespaced under the chat id', () => {
  assertStrict.equal(audiobookStorageKey('chat-1'), `${AUDIOBOOK_STORAGE_PREFIX}chat-1`);
  assertStrict.match(audiobookStorageKey('abc'), /^trustcal\.audiobook\./);
});
