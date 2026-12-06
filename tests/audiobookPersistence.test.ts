import test from 'node:test';
import assertStrict from 'node:assert/strict';
import {
  loadAudiobookState,
  saveAudiobookState,
  clearAudiobookState,
  audiobookStorageKey,
} from '../shared/audiobookQueue';

/**
 * Phase 3 contract pins for the per-chat audiobook localStorage envelope:
 *   - Storage key is namespaced under `trustcal.audiobook.<chatId>`.
 *   - load returns a validated envelope (numbers finite, currentTrackMessageId
 *     either null or a string) and returns null on missing / corrupt JSON.
 *   - save swallows errors (quota / unavailable) without throwing.
 *   - clear removes the entry.
 *
 * The module accesses `localStorage` directly. Under node --test there is
 * no DOM global, so each test installs a shim into `globalThis.localStorage`
 * for its duration and restores the original (if any) afterwards.
 */

interface LocalStorageLike {
  store: Map<string, string>;
}

function withLocalStorageShim(t: test.TestContext): LocalStorageLike {
  const store = new Map<string, string>();
  const shim = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  const g = globalThis as unknown as { localStorage?: typeof shim };
  const original = g.localStorage;
  g.localStorage = shim;
  t.after(() => {
    if (original === undefined) {
      delete g.localStorage;
    } else {
      g.localStorage = original;
    }
  });
  return { store };
}

test('audiobookStorageKey: prefix + chatId', () => {
  assertStrict.equal(audiobookStorageKey('chat-42'), 'trustcal.audiobook.chat-42');
});

test('loadAudiobookState: missing key → null', (t) => {
  withLocalStorageShim(t);
  assertStrict.equal(loadAudiobookState('chat-1'), null);
});

test('saveAudiobookState → loadAudiobookState round-trip', (t) => {
  withLocalStorageShim(t);
  saveAudiobookState('chat-1', {
    currentTrackMessageId: '00000000-0000-4000-f003-000000000007',
    positionSeconds: 42.5,
    playbackSpeed: 1.5,
  });
  const out = loadAudiobookState('chat-1');
  assertStrict.deepStrictEqual(out, {
    currentTrackMessageId: '00000000-0000-4000-f003-000000000007',
    positionSeconds: 42.5,
    playbackSpeed: 1.5,
  });
});

test('loadAudiobookState: clamps negative positionSeconds to 0', (t) => {
  const { store } = withLocalStorageShim(t);
  store.set(
    audiobookStorageKey('chat-1'),
    JSON.stringify({ currentTrackMessageId: null, positionSeconds: -7, playbackSpeed: 1 })
  );
  const out = loadAudiobookState('chat-1');
  assertStrict.ok(out);
  assertStrict.equal(out!.positionSeconds, 0);
});

test('loadAudiobookState: corrupt JSON → null (no throw)', (t) => {
  const { store } = withLocalStorageShim(t);
  store.set(audiobookStorageKey('chat-1'), '{not json,,,');
  assertStrict.equal(loadAudiobookState('chat-1'), null);
});

test('loadAudiobookState: non-object payload → null', (t) => {
  const { store } = withLocalStorageShim(t);
  store.set(audiobookStorageKey('chat-1'), JSON.stringify('hello'));
  store.set(audiobookStorageKey('chat-2'), JSON.stringify(42));
  store.set(audiobookStorageKey('chat-3'), JSON.stringify(null));
  assertStrict.equal(loadAudiobookState('chat-1'), null);
  assertStrict.equal(loadAudiobookState('chat-2'), null);
  assertStrict.equal(loadAudiobookState('chat-3'), null);
});

test('loadAudiobookState: NaN / non-finite positionSeconds → null', (t) => {
  const { store } = withLocalStorageShim(t);
  store.set(
    audiobookStorageKey('chat-1'),
    JSON.stringify({ currentTrackMessageId: null, positionSeconds: NaN, playbackSpeed: 1 })
  );
  assertStrict.equal(loadAudiobookState('chat-1'), null);
});

test('loadAudiobookState: NaN / non-finite playbackSpeed → null', (t) => {
  const { store } = withLocalStorageShim(t);
  store.set(
    audiobookStorageKey('chat-1'),
    JSON.stringify({ currentTrackMessageId: null, positionSeconds: 10, playbackSpeed: Infinity })
  );
  assertStrict.equal(loadAudiobookState('chat-1'), null);
});

test('loadAudiobookState: invalid currentTrackMessageId type → null', (t) => {
  const { store } = withLocalStorageShim(t);
  store.set(
    audiobookStorageKey('chat-1'),
    JSON.stringify({ currentTrackMessageId: 123, positionSeconds: 10, playbackSpeed: 1 })
  );
  assertStrict.equal(loadAudiobookState('chat-1'), null);
});

test('loadAudiobookState: accepts null currentTrackMessageId', (t) => {
  const { store } = withLocalStorageShim(t);
  store.set(
    audiobookStorageKey('chat-1'),
    JSON.stringify({ currentTrackMessageId: null, positionSeconds: 0, playbackSpeed: 1 })
  );
  const out = loadAudiobookState('chat-1');
  assertStrict.deepStrictEqual(out, {
    currentTrackMessageId: null,
    positionSeconds: 0,
    playbackSpeed: 1,
  });
});

test('clearAudiobookState: removes the entry', (t) => {
  const { store } = withLocalStorageShim(t);
  saveAudiobookState('chat-1', {
    currentTrackMessageId: '00000000-0000-4000-f003-000000000007',
    positionSeconds: 1,
    playbackSpeed: 1,
  });
  assertStrict.ok(store.has(audiobookStorageKey('chat-1')));
  clearAudiobookState('chat-1');
  assertStrict.equal(store.has(audiobookStorageKey('chat-1')), false);
  assertStrict.equal(loadAudiobookState('chat-1'), null);
});

test('saveAudiobookState: best-effort (no throw when shim throws)', (t) => {
  const g = globalThis as unknown as { localStorage?: Storage };
  const original = g.localStorage;
  const failing = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    length: 0,
  } as unknown as Storage;
  g.localStorage = failing;
  t.after(() => {
    if (original === undefined) delete g.localStorage;
    else g.localStorage = original;
  });
  assertStrict.doesNotThrow(() =>
    saveAudiobookState('chat-1', {
      currentTrackMessageId: 'm',
      positionSeconds: 0,
      playbackSpeed: 1,
    }),
  );
});