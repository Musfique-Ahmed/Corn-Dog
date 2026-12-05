// Re-export the canonical queue + persistence helpers from shared/ so the
// client (ESM) and server tests (CJS) import the same source. Client callers
// should keep importing from `@/lib/audiobookQueue` as before.

export {
  buildNarratableQueue,
  indexOfTrack,
  nextTrack,
  prevTrack,
  AUDIOBOOK_STORAGE_PREFIX,
  audiobookStorageKey,
  loadAudiobookState,
  saveAudiobookState,
  clearAudiobookState,
  __test__,
} from '@shared/audiobookQueue';
