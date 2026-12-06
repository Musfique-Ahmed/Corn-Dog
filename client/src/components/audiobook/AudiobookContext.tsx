import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AudiobookPersistedState } from '@shared/types';
import { afterFirstPaint } from '@/lib/afterFirstPaint';

/**
 * Phase 3 — Audiobook Mode. Single source of truth for the persistent TTS
 * player that lives at App-level so playback survives route changes.
 *
 * Responsibilities:
 *   - Own the single hidden `<audio>` element ref.
 *   - Hold the active chat + track + playback flags.
 *   - Resolve messages → queue + hand navigation primitives to listeners.
 *   - Persist position on `seeked`/`pause`/track-change (debounced 250 ms).
 *   - On TTS failure, mark the messageId in `failedMessageIds` so the
 *     Listen button can disable itself; surface a toast.
 *   - On `<audio>` `ended`, auto-advance to next track.
 *
 * Phase M.G.2 — split position out of the playback context.
 *
 * Playback state (isPlaying / currentMessageId / queue / etc.) lives in
 * `<AudiobookContext>`. The high-frequency position tick
 * (4 × / sec from `timeupdate`) lives in a separate
 * `<AudiobookPositionContext>` so consumers that only render the
 * scrubber (i.e. `<AudiobookPlayer>`) re-render ~4 × / sec, while every
 * other consumer of the playback API only re-renders when an actual
 * playback event happens (play / pause / track-change).
 *
 * ## Why the implementation is not in this file
 *
 * The audiobook is a text-to-speech player: it owns a hidden `<audio>`
 * element, a persisted playback position, a queue of narratable tracks
 * and the requests that turn a message into speech.
 *
 * All of that used to live here, and this file was in the entry chunk —
 * the first thing every route waits for. Measured, the audiobook was
 * about 20KB of that chunk's 296KB: a seventh of the bytes on the
 * critical path of a page load, for a feature that is off by default and
 * that most readers never turn on.
 *
 * The split is therefore:
 *
 *   - **This module** — the context, the types, the hooks, and a
 *     provider that hands out a *no-op* API until the real
 *     implementation arrives.
 *   - **`AudiobookProviderImpl`** — the implementation itself, in its
 *     own chunk.
 *
 * ## Why the no-op is not simply "nothing happens"
 *
 * `ChatPage` binds the player to a chat as soon as the chat resolves,
 * and `AssistantMessage` offers a Listen button on every reply. Both
 * call into the API without asking whether it is the real one. A no-op
 * that dropped those calls would lose the binding: the player would
 * come up later with nothing bound to it, and the Listen button would
 * do nothing when pressed.
 *
 * So the no-op **records** what it was asked to do, and replays it
 * against the real implementation the moment that arrives. The calls
 * are therefore neither lost nor applied twice.
 *
 * The audiobook is opt-in, so in practice the no-op is the only API
 * most readers ever see — and it is exactly the right one: the
 * audiobook is off, so there is nothing to play.
 */

export interface AudiobookPlaybackState {
  currentChatId: string | null;
  currentMessageId: string | null;
  playbackSpeed: number;
  isPlaying: boolean;
  isLoading: boolean;
  failedMessageIds: ReadonlyArray<string>;
  /** Narratable track ids in playback order (oldest → newest). */
  queue: ReadonlyArray<string>;
}

export interface AudiobookPositionState {
  positionSeconds: number;
  durationSeconds: number;
}

export interface AudiobookApi {
  state: AudiobookPlaybackState;
  /**
   * Bind the player to a chat. `messages` are the chat's messages; the
   * context computes the narratable queue and restores saved playback
   * state (if any) from localStorage.
   */
  enable(chatId: string, messages: ReadonlyArray<{ id: string; role: string; content: string; created_at: string }>): void;
  /** Clear the active chat binding. Does not stop playback. */
  disable(): void;
  /**
   * Start (or switch to) playing the given assistant message. If `messageId`
   * matches the currently selected track, playback continues from the
   * saved position; otherwise it starts from 0.
   */
  play(messageId: string): Promise<void>;
  pause(): void;
  togglePlay(): void;
  next(): void;
  prev(): void;
  seek(seconds: number): void;
  setSpeed(rate: number): void;
  /** True when TTS for this message has previously failed. */
  hasFailed(messageId: string): boolean;
}

export const DEFAULT_SPEED = 1.0;
export const DEFAULT_PERSISTED_STATE: AudiobookPersistedState = {
  currentTrackMessageId: null,
  positionSeconds: 0,
  playbackSpeed: DEFAULT_SPEED,
};

export const AudiobookContext = createContext<AudiobookApi | null>(null);
export const AudiobookPositionContext = createContext<AudiobookPositionState>({
  positionSeconds: 0,
  durationSeconds: 0,
});

export function useAudiobook(): AudiobookApi {
  const ctx = useContext(AudiobookContext);
  if (!ctx) throw new Error('useAudiobook must be used inside AudiobookProvider');
  return ctx;
}

/**
 * Phase M.G.2 — high-frequency read hook.
 *
 * Subscribes ONLY to position/duration. Re-renders ~4 × / sec while the
 * audio plays (via the `timeupdate` event), but consumers that don't
 * render the scrubber should not call this.
 */
export function useAudiobookPosition(): AudiobookPositionState {
  return useContext(AudiobookPositionContext);
}

/** The state an audiobook that is not running is in. */
const IDLE_STATE: AudiobookPlaybackState = {
  currentChatId: null,
  currentMessageId: null,
  playbackSpeed: DEFAULT_SPEED,
  isPlaying: false,
  isLoading: false,
  failedMessageIds: [],
  queue: [],
};

/**
 * A call made against the no-op API, waiting to be replayed.
 *
 * `enable` is the only one that carries information the real
 * implementation cannot reconstruct: the binding is the chat's message
 * list, and the chat page is the only thing that has it. The rest are
 * either idempotent (`pause`, `seek`, `setSpeed`) or only meaningful
 * once something is playing, which cannot happen before the
 * implementation exists.
 */
interface PendingCall {
  method: 'enable' | 'disable';
  args: unknown[];
}

export function AudiobookProvider({ children }: { children: React.ReactNode }) {
  /*
   * Whether the real implementation has been mounted.
   *
   * The implementation is a separate module so that it can live in its
   * own chunk.
   */
  const [Impl, setImpl] = useState<
    React.ComponentType<{ children: React.ReactNode; onReady?: (api: AudiobookApi) => void }> | null
  >(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const pendingRef = useRef<PendingCall[]>([]);

  /*
   * Load the implementation.
   *
   * The chunk is fetched the first time the audiobook is actually
   * *used* — when the chat route binds the player to a chat, or when
   * the reader presses a Listen button. It is not fetched at mount,
   * because the audiobook is off by default and a reader who never
   * turns it on should never pay for it.
   *
   * And it is fetched **after the page has painted**, not before. The
   * audiobook is a companion to the page, not the thing the reader came
   * for: they came to read the chat. Measured on the chat route, the
   * chunk was requested while the page was still waiting to paint, and
   * it competed with the route chunk for the connection — it was
   * requested at 3233ms and the page painted at 2766ms, so the reader
   * waited for a player they had not asked to play.
   *
   * Deferring the request to an idle callback puts it after the paint.
   * The reader sees the chat first; the player arrives a moment later,
   * ready if they want it.
   *
   * The load is idempotent: several callers may ask for it before it
   * arrives, and the promise is shared.
   */
  const loaderRef = useRef<Promise<void> | null>(null);
  const loadImplNow = useCallback((defer: boolean) => {
    if (loaderRef.current) return loaderRef.current;
    loaderRef.current = new Promise<void>((resolve) => {
      const start = () => {
        import('./AudiobookProviderImpl')
          .then((m) => {
            setImpl(() => m.AudiobookProviderImpl);
          })
          .catch((err) => {
            // The chunk could not be fetched. The no-op stays in place,
            // which is the correct behaviour for a reader who has the
            // audiobook switched off; a reader who has switched it on
            // sees a player that does nothing rather than an error.
            console.error('audiobook implementation failed to load', err);
            setLoadFailed(true);
          })
          .finally(() => resolve());
      };

      if (!defer) {
        start();
        return;
      }

      // The request waits for the page to have painted. Idle is not
      // enough: the main thread is free long before the first paint,
      // and the chunk was still landing on the critical path.
      afterFirstPaint(start);
    });
    return loaderRef.current;
  }, []);

  const loadImpl = useCallback(() => loadImplNow(true), [loadImplNow]);

  useEffect(() => {
    return () => {
      loaderRef.current = null;
    };
  }, []);

  /*
   * The API handed out before the real implementation exists.
   *
   * It is stable across renders — it is created once — so consumers do
   * not re-render because the placeholder changed identity. It records
   * the calls that matter and replays them when the real API arrives.
   */
  const placeholderApi = useMemo<AudiobookApi>(() => {
    /*
     * The recorder takes the call's arguments as **positional
     * arguments**, not as an array.
     *
     * `enable(chatId, messages)` is called with two arguments, so a
     * recorder written as `(args) => …` would receive only the first
     * one — and `args[0]` would then be the first *character* of the
     * chat id rather than the chat id.
     */
    const record =
      (method: PendingCall['method']) =>
      (...args: unknown[]) => {
        // Only the last binding matters: the real implementation is told
        // about the chat that is current, not about every chat that was
        // current in the meantime.
        if (method === 'enable') {
          pendingRef.current = pendingRef.current.filter((c) => c.method !== 'enable');
        }
        pendingRef.current.push({ method, args });
        // `enable` is the audiobook being used — a chat is being bound
        // to the player — so this is the moment the implementation is
        // needed.
        //
        // `disable` is not. It is an *unbind*: the chat page calls it
        // whenever there is no chat, which on the chat route happens
        // before the chat has resolved and on every other route
        // happens as the route changes. Loading the implementation for
        // it would fetch the chunk on every route, for a reader who
        // never turned the audiobook on.
        if (method === 'enable') {
          void loadImpl();
        }
      };

    return {
      state: IDLE_STATE,
      enable: record('enable') as unknown as AudiobookApi['enable'],
      disable: record('disable') as unknown as AudiobookApi['disable'],
      play: async () => {
        // A reader who pressed Listen is waiting for audio. The
        // implementation is loaded immediately — not deferred to the
        // next idle period — because the reader asked for it.
        void loadImplNow(false);
      },
      pause: () => {},
      togglePlay: () => {},
      next: () => {},
      prev: () => {},
      seek: () => {},
      setSpeed: () => {},
      hasFailed: () => false,
    };
  }, [loadImpl, loadImplNow]);

  /*
   * The real implementation is live: replay the calls that were made
   * against the no-op.
   *
   * The implementation renders its own provider, which shadows the
   * no-op for everything below it, so consumers read the real API from
   * the moment it mounts.
   */
  const handleRealApi = useCallback((api: AudiobookApi) => {
    const pending = pendingRef.current;
    pendingRef.current = [];
    for (const call of pending) {
      if (call.method === 'enable') {
        (api.enable as (...a: unknown[]) => void)(...call.args);
      } else {
        api.disable();
      }
    }
  }, []);

  void loadFailed;

  return (
    <AudiobookContext.Provider value={placeholderApi}>
      <AudiobookPositionContext.Provider
        value={{ positionSeconds: 0, durationSeconds: 0 }}
      >
        {/*
          The real implementation is rendered *inside* the placeholder
          provider, so it shadows it for its own subtree. Children stay
          exactly where they are, in the same place in the tree, so
          nothing moves when the implementation arrives.
        */}
        {Impl ? (
          <Impl onReady={handleRealApi}>{children}</Impl>
        ) : (
          children
        )}
      </AudiobookPositionContext.Provider>
    </AudiobookContext.Provider>
  );
}
