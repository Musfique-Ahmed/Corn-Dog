import type { AudiobookPersistedState, Message } from './types';

/**
 * Filter & order the messages of a chat into the queue of tracks the
 * Audiobook player should be able to navigate.
 *
 * Rules:
 *   - Only `assistant` messages with non-empty `content` are narratable.
 *     User / system / empty messages are excluded.
 *   - Order is ascending `createdAt`; ties (identical timestamps) are
 *     broken by `id` for stability across renders.
 *
 * Lives in `shared/` so the same source is importable from React (ESM via
 * Vite) and from `tests/buildNarratableQueue.test.ts` (compiled CJS under
 * `dist/server/tests/`).
 */
export function buildNarratableQueue(messages: ReadonlyArray<Message>): string[] {
  if (!messages || messages.length === 0) return [];
  const filtered = messages.filter(
    (m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim().length > 0
  );
  filtered.sort((a, b) => {
    const ta = a.created_at || '';
    const tb = b.created_at || '';
    if (ta === tb) return a.id.localeCompare(b.id);
    return ta.localeCompare(tb);
  });
  return filtered.map((m) => m.id);
}

/**
 * Returns the index of `messageId` in `queue`, or -1 when not present.
 */
export function indexOfTrack(queue: ReadonlyArray<string>, messageId: string | null | undefined): number {
  if (!messageId) return -1;
  return queue.indexOf(messageId);
}

/**
 * Given the current queue + the current track, return the next track id
 * or null when the current track is the last one (no auto-loop in v1).
 */
export function nextTrack(queue: ReadonlyArray<string>, currentId: string | null | undefined): string | null {
  if (queue.length === 0) return null;
  const idx = indexOfTrack(queue, currentId);
  if (idx < 0) return queue[0] ?? null;
  if (idx + 1 >= queue.length) return null;
  return queue[idx + 1] ?? null;
}

/**
 * Given the current queue + the current track, return the previous track
 * id. If the current track is not in the queue (e.g. after a delete) we
 * return the first track so navigation is recoverable.
 */
export function prevTrack(queue: ReadonlyArray<string>, currentId: string | null | undefined): string | null {
  if (queue.length === 0) return null;
  const idx = indexOfTrack(queue, currentId);
  if (idx <= 0) return queue[0] ?? null;
  return queue[idx - 1] ?? null;
}

/**
 * localStorage envelope helpers for the per-chat audiobook state. Keys are
 * namespaced under `trustcal.audiobook.<chatId>` so per-chat state never
 * collides with global keys.
 */
export const AUDIOBOOK_STORAGE_PREFIX = 'trustcal.audiobook.';

export function audiobookStorageKey(chatId: string): string {
  return `${AUDIOBOOK_STORAGE_PREFIX}${chatId}`;
}

export function loadAudiobookState(chatId: string): AudiobookPersistedState | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(audiobookStorageKey(chatId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.positionSeconds !== 'number' || !Number.isFinite(parsed.positionSeconds)) {
      return null;
    }
    if (typeof parsed.playbackSpeed !== 'number' || !Number.isFinite(parsed.playbackSpeed)) {
      return null;
    }
    if (
      parsed.currentTrackMessageId !== null &&
      typeof parsed.currentTrackMessageId !== 'string'
    ) {
      return null;
    }
    return {
      currentTrackMessageId: parsed.currentTrackMessageId ?? null,
      positionSeconds: Math.max(0, parsed.positionSeconds),
      playbackSpeed: parsed.playbackSpeed,
    };
  } catch {
    return null;
  }
}

export function saveAudiobookState(chatId: string, state: AudiobookPersistedState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(audiobookStorageKey(chatId), JSON.stringify(state));
  } catch {
    /* localStorage may be unavailable / over-quota — best-effort. */
  }
}

export function clearAudiobookState(chatId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(audiobookStorageKey(chatId));
  } catch {
    /* noop */
  }
}

export const __test__ = {
  buildNarratableQueue,
  indexOfTrack,
  nextTrack,
  prevTrack,
  audiobookStorageKey,
  loadAudiobookState,
  saveAudiobookState,
  clearAudiobookState,
};