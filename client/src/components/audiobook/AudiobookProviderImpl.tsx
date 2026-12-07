import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AudiobookPersistedState } from '@shared/types';
import { api } from '../../lib/api';
import {
  buildNarratableQueue,
  indexOfTrack,
  nextTrack,
  prevTrack,
  saveAudiobookState,
  loadAudiobookState,
  clearAudiobookState,
} from '../../lib/audiobookQueue';
import { useToast } from '../common/Toaster';
import {
  AudiobookContext,
  AudiobookPositionContext,
  DEFAULT_SPEED,
  DEFAULT_PERSISTED_STATE,
  type AudiobookApi,
  type AudiobookPlaybackState,
  type AudiobookPositionState,
} from './AudiobookContext';

/**
 * The audiobook implementation, in its own chunk.
 *
 * ## Why this is a separate module
 *
 * The audiobook is a text-to-speech player: it owns a hidden `<audio>`
 * element, a persisted playback position, a queue of narratable tracks
 * and the requests that turn a message into speech.
 *
 * It used to live in the entry chunk — the first thing every route
 * waits for — and it accounted for roughly 20KB of that chunk's 296KB.
 * That is a seventh of the bytes on the critical path of a page load,
 * for a feature that is off by default and that most readers never
 * turn on.
 *
 * `AudiobookContext` now holds only the shape of the API and hands out
 * a no-op until this module has loaded. This module is the real
 * implementation, and it renders its own providers, which shadow the
 * no-op for everything beneath it.
 *
 * ## The one thing this module owns
 *
 * The single hidden `<audio>` element. It has to exist for the life of
 * the application, not for the life of this component: playback
 * survives route changes, and the element is what survives them. So
 * this module is mounted once, high in the tree, and stays mounted.
 */

/**
 * The props the implementation takes.
 *
 * `onReady` is called once the API is live, so the provider that
 * rendered the no-op can replay the calls that were made against it.
 */
export interface AudiobookProviderImplProps {
  children: React.ReactNode;
  onReady?: (api: AudiobookApi) => void;
}

export function AudiobookProviderImpl({
  children,
  onReady,
}: AudiobookProviderImplProps) {
  const toast = useToast();

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const persistTimerRef = useRef<number | null>(null);
  // In-flight cacheId for the most recent load; used to drop stale responses
  // when the user swaps tracks faster than the network can deliver.
  const loadTokenRef = useRef<string>('');

  // Playback state — re-rendered only on play/pause/track-change, NOT
  // every `timeupdate` tick.
  const [state, setState] = useState<AudiobookPlaybackState>({
    currentChatId: null,
    currentMessageId: null,
    playbackSpeed: DEFAULT_SPEED,
    isPlaying: false,
    isLoading: false,
    failedMessageIds: [],
    queue: [],
  });

  // Position state — separate context value, updated on every
  // `timeupdate`. Consumers that only read this state (e.g. the
  // scrubber) re-render ~4 × / sec; consumers of the playback API do
  // not.
  const [positionState, setPositionState] = useState<AudiobookPositionState>({
    positionSeconds: 0,
    durationSeconds: 0,
  });

  // ---- Persistence helpers (debounced 250 ms) ----------------------------

  const persistSoon = useCallback((chatId: string, snapshot: AudiobookPersistedState) => {
    if (typeof window === 'undefined') return;
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(() => {
      saveAudiobookState(chatId, snapshot);
      persistTimerRef.current = null;
    }, 250);
  }, []);

  const flushPersistNow = useCallback((chatId: string, snapshot: AudiobookPersistedState) => {
    if (typeof window === 'undefined') return;
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    saveAudiobookState(chatId, snapshot);
  }, []);

  // ---- Bind/unbind a chat -------------------------------------------------

  const enable = useCallback<AudiobookApi['enable']>((chatId, messages) => {
    const queue = buildNarratableQueue(
      messages as unknown as Parameters<typeof buildNarratableQueue>[0]
    );
    const saved = loadAudiobookState(chatId) ?? DEFAULT_PERSISTED_STATE;
    setState((curr) => ({
      ...curr,
      currentChatId: chatId,
      queue,
      // Preserve the current track if it's still narratable in this chat;
      // otherwise adopt the saved track from localStorage.
      currentMessageId:
        curr.currentChatId === chatId && curr.currentMessageId && queue.includes(curr.currentMessageId)
          ? curr.currentMessageId
          : saved.currentTrackMessageId && queue.includes(saved.currentTrackMessageId)
          ? saved.currentTrackMessageId
          : null,
      playbackSpeed: saved.playbackSpeed || DEFAULT_SPEED,
      isPlaying: false,
      isLoading: false,
    }));
    setPositionState({ positionSeconds: 0, durationSeconds: 0 });
  }, []);

  const disable = useCallback(() => {
    setState((curr) => ({
      ...curr,
      currentChatId: null,
      queue: [],
      currentMessageId: null,
      isPlaying: false,
    }));
    setPositionState({ positionSeconds: 0, durationSeconds: 0 });
  }, []);

  // ---- Internal helpers ---------------------------------------------------

  const markFailed = useCallback(
    (messageId: string) => {
      setState((curr) =>
        curr.failedMessageIds.includes(messageId)
          ? curr
          : { ...curr, failedMessageIds: [...curr.failedMessageIds, messageId] }
      );
    },
    []
  );

  /**
   * Reuse the cached audio blob URL by switching the <audio> src. Always
   * revokes the previous blob to avoid leaks.
   */
  const setBlobUrl = useCallback((url: string | null) => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.src && audio.src.startsWith('blob:')) {
      try { URL.revokeObjectURL(audio.src); } catch { /* noop */ }
    }
    if (url) {
      audio.src = url;
    } else {
      audio.removeAttribute('src');
    }
  }, []);

  const releasePreviousBlobUrl = useCallback(() => {
    if (blobUrlRef.current) {
      try { URL.revokeObjectURL(blobUrlRef.current); } catch { /* noop */ }
      blobUrlRef.current = null;
    }
  }, []);

  // ---- Play / pause / nav -------------------------------------------------

  const play = useCallback<AudiobookApi['play']>(async (messageId) => {
    setState((curr) => {
      if (!curr.currentChatId) return curr;
      if (!curr.queue.includes(messageId)) return curr;
      return { ...curr, isLoading: true };
    });

    const chatIdAtStart = state.currentChatId ?? '';
    if (!chatIdAtStart) {
      setState((curr) => ({ ...curr, isLoading: false }));
      return;
    }

    // Optimistically mark the requested track. The actual `<audio>.src`
    // assignment happens after we have a blob URL.
    setState((curr) => {
      if (curr.currentMessageId === messageId) return curr;
      return {
        ...curr,
        currentMessageId: messageId,
      };
    });
    setPositionState((curr) => ({ ...curr, positionSeconds: 0, durationSeconds: 0 }));

    const token = String(Date.now());
    try {
      const result = await api.narrateMessage(chatIdAtStart, messageId);
      if (token !== loadTokenRef.current) return; // stale

      if ('error' in result) {
        const code = result.code ?? result.error;
        toast.push("Audio couldn't be generated.", 'error');
        setState((curr) => ({
          ...curr,
          isLoading: false,
          isPlaying: false,
        }));
        markFailed(messageId);
        api.trackEvent('tts_generation_failed', {
          chat_id: chatIdAtStart,
          message_id: messageId,
          code,
        });
        return;
      }

      const blobUrl = await api.openAudioFile(result.cacheId);
      if (token !== loadTokenRef.current) {
        URL.revokeObjectURL(blobUrl);
        return;
      }
      releasePreviousBlobUrl();
      blobUrlRef.current = blobUrl;

      const audio = audioRef.current;
      if (!audio) return;

      // Resume from saved position when re-playing the same track; otherwise
      // start at 0.
      const saved = loadAudiobookState(chatIdAtStart);
      const startAt =
        saved && saved.currentTrackMessageId === messageId ? Math.max(0, saved.positionSeconds) : 0;

      setBlobUrl(blobUrl);
      audio.playbackRate = state.playbackSpeed || DEFAULT_SPEED;
      audio.currentTime = startAt;
      setPositionState({
        positionSeconds: startAt,
        durationSeconds: result.durationSeconds,
      });

      try {
        await audio.play();
      } catch (err) {
        // play() may reject if the browser blocks autoplay; surface but do
        // not mark as a TTS failure — the audio is downloaded and ready.
        if ((err as { name?: string })?.name !== 'AbortError') {
          toast.push('Tap play to start audio.', 'info');
        }
      }
      api.trackEvent('audio_playback_started', {
        chat_id: chatIdAtStart,
        message_id: messageId,
        cached: result.cached,
      });
      setState((curr) => ({ ...curr, isPlaying: true }));
      // Persist the new selection immediately.
      flushPersistNow(chatIdAtStart, {
        currentTrackMessageId: messageId,
        positionSeconds: startAt,
        playbackSpeed: state.playbackSpeed || DEFAULT_SPEED,
      });
    } catch (err) {
      if (token !== loadTokenRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      toast.push("Audio couldn't be generated.", 'error');
      markFailed(messageId);
      api.trackEvent('tts_generation_failed', {
        chat_id: chatIdAtStart,
        message_id: messageId,
        err: msg,
      });
      setState((curr) => ({ ...curr, isLoading: false, isPlaying: false }));
    }
  }, [markFailed, releasePreviousBlobUrl, setBlobUrl, state.currentChatId, state.playbackSpeed, toast, flushPersistNow]);

  const pause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    setState((curr) => ({ ...curr, isPlaying: false }));
    if (state.currentChatId && state.currentMessageId) {
      persistSoon(state.currentChatId, {
        currentTrackMessageId: state.currentMessageId,
        positionSeconds: audio.currentTime || positionState.positionSeconds,
        playbackSpeed: state.playbackSpeed,
      });
    }
  }, [persistSoon, positionState.positionSeconds, state.currentChatId, state.currentMessageId, state.playbackSpeed]);

  const togglePlay = useCallback(() => {
    if (state.isPlaying) {
      pause();
    } else if (state.currentMessageId) {
      void play(state.currentMessageId);
    }
  }, [pause, play, state.currentMessageId, state.isPlaying]);

  const next = useCallback(() => {
    const target = nextTrack(state.queue, state.currentMessageId);
    if (target) void play(target);
  }, [play, state.queue, state.currentMessageId]);

  const prev = useCallback(() => {
    const target = prevTrack(state.queue, state.currentMessageId);
    if (target) void play(target);
  }, [play, state.queue, state.currentMessageId]);

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const clamped = Math.max(0, Math.min(seconds, audio.duration || seconds));
    audio.currentTime = clamped;
    setPositionState((curr) => ({ ...curr, positionSeconds: clamped }));
    if (state.currentChatId && state.currentMessageId) {
      persistSoon(state.currentChatId, {
        currentTrackMessageId: state.currentMessageId,
        positionSeconds: clamped,
        playbackSpeed: state.playbackSpeed,
      });
    }
  }, [persistSoon, state.currentChatId, state.currentMessageId, state.playbackSpeed]);

  const setSpeed = useCallback((rate: number) => {
    const safe = [1, 1.25, 1.5, 2].includes(rate) ? rate : 1;
    const audio = audioRef.current;
    if (audio) audio.playbackRate = safe;
    setState((curr) => ({ ...curr, playbackSpeed: safe }));
    if (state.currentChatId) {
      const id = state.currentMessageId;
      const pos = audio?.currentTime ?? positionState.positionSeconds;
      persistSoon(state.currentChatId, {
        currentTrackMessageId: id,
        positionSeconds: pos,
        playbackSpeed: safe,
      });
    }
  }, [persistSoon, positionState.positionSeconds, state.currentChatId, state.currentMessageId]);

  const hasFailed = useCallback(
    (messageId: string) => state.failedMessageIds.includes(messageId),
    [state.failedMessageIds]
  );

  // ---- Audio element wiring ----------------------------------------------

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTime = () => {
      // High-frequency write to the POSITION context only — does NOT
      // re-render any consumer of the playback context.
      setPositionState((curr) => {
        const next = audio.currentTime || 0;
        // Avoid the no-op re-render when the value hasn't changed
        // (e.g. when paused and the browser is still firing ticks).
        if (Math.abs(next - curr.positionSeconds) < 0.01) return curr;
        return { ...curr, positionSeconds: next };
      });
    };
    const onLoaded = () => {
      setPositionState((curr) => ({
        ...curr,
        durationSeconds: audio.duration && Number.isFinite(audio.duration) ? audio.duration : curr.durationSeconds,
      }));
    };
    const onEnded = () => {
      setState((curr) => ({ ...curr, isPlaying: false }));
      const target = nextTrack(state.queue, state.currentMessageId);
      if (target) {
        api.trackEvent('audio_playback_completed', {
          chat_id: state.currentChatId,
          message_id: state.currentMessageId,
        });
        void play(target);
      } else if (state.currentChatId && state.currentMessageId) {
        // No next track — mark the queue as completed for analytics.
        api.trackEvent('audio_playback_completed', {
          chat_id: state.currentChatId,
          message_id: state.currentMessageId,
        });
        flushPersistNow(state.currentChatId, {
          currentTrackMessageId: state.currentMessageId,
          positionSeconds: 0,
          playbackSpeed: state.playbackSpeed,
        });
      }
    };
    const onPauseEvt = () => {
      setState((curr) => ({ ...curr, isPlaying: false }));
      if (state.currentChatId && state.currentMessageId) {
        persistSoon(state.currentChatId, {
          currentTrackMessageId: state.currentMessageId,
          positionSeconds: audio.currentTime || positionState.positionSeconds,
          playbackSpeed: state.playbackSpeed,
        });
      }
    };
    const onSeeked = () => {
      if (state.currentChatId && state.currentMessageId) {
        persistSoon(state.currentChatId, {
          currentTrackMessageId: state.currentMessageId,
          positionSeconds: audio.currentTime || positionState.positionSeconds,
          playbackSpeed: state.playbackSpeed,
        });
      }
    };
    const onError = () => {
      toast.push('Playback error.', 'error');
      setState((curr) => ({ ...curr, isPlaying: false, isLoading: false }));
    };

    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('loadedmetadata', onLoaded);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('pause', onPauseEvt);
    audio.addEventListener('seeked', onSeeked);
    audio.addEventListener('error', onError);
    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('loadedmetadata', onLoaded);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('pause', onPauseEvt);
      audio.removeEventListener('seeked', onSeeked);
      audio.removeEventListener('error', onError);
    };
  }, [
    flushPersistNow,
    persistSoon,
    play,
    positionState.positionSeconds,
    state.currentChatId,
    state.currentMessageId,
    state.playbackSpeed,
    state.queue,
    toast,
  ]);

  // Clear localStorage when the user opts out via the audiobook toggle in
  // ChatHeader. We expose the helper through the api object so the toggle
  // doesn't need to reach into the context.
  const apiValue = useMemo<AudiobookApi>(
    () => ({
      state,
      enable,
      disable,
      play,
      pause,
      togglePlay,
      next,
      prev,
      seek,
      setSpeed,
      hasFailed,
    }),
    [state, enable, disable, play, pause, togglePlay, next, prev, seek, setSpeed, hasFailed]
  );

  // Position context value is just the position object. The whole
  // provider re-evaluates this on every position tick, but only
  // consumers of useAudiobookPosition re-render.
  const positionValue = useMemo<AudiobookPositionState>(
    () => positionState,
    [positionState]
  );

  /*
   * Tell the provider that the API is live.
   *
   * The provider that rendered the no-op is holding calls that were made
   * against it. Those calls are replayed here, against an implementation
   * that is fully mounted. The effect runs after the first render, so
   * the context this module provides is already in place.
   */
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  useEffect(() => {
    onReadyRef.current?.(apiValue);
    // The API identity changes on every state change; the provider only
    // needs it once, when the implementation first mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Expose a cleanup helper on `window` for the ChatHeader's toggle-off
  // path. Avoids prop-drilling the audiobook context into the header.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as unknown as { __trustcalClearAudiobook?: (chatId: string) => void }).__trustcalClearAudiobook =
      (chatId: string) => clearAudiobookState(chatId);
    return () => {
      delete (window as unknown as { __trustcalClearAudiobook?: unknown }).__trustcalClearAudiobook;
    };
  }, []);

  // Flush persistence + revoke any blob on unmount.
  useEffect(() => {
    return () => {
      if (persistTimerRef.current !== null && state.currentChatId && state.currentMessageId) {
        flushPersistNow(state.currentChatId, {
          currentTrackMessageId: state.currentMessageId,
          positionSeconds: positionState.positionSeconds,
          playbackSpeed: state.playbackSpeed,
        });
      }
      releasePreviousBlobUrl();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Convenience for index lookup exposed on the api object (kept here so
  // consumers don't need to import the queue module separately).
  const _indexOf = useCallback(
    (messageId: string | null | undefined) => indexOfTrack(state.queue, messageId),
    [state.queue]
  );
  void _indexOf; // reserved for future inline queue drawer selection

  return (
    <AudiobookContext.Provider value={apiValue}>
      <AudiobookPositionContext.Provider value={positionValue}>
        {children}
        {/*
          The single hidden <audio> element. preload="none" avoids premature
          buffering; we set src directly when a track is loaded.
        */}
        <audio ref={audioRef} preload="none" style={{ display: 'none' }} aria-hidden="true" />
      </AudiobookPositionContext.Provider>
    </AudiobookContext.Provider>
  );
}
