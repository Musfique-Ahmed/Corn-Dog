import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import React from 'react';

/**
 * The audiobook provider, split across two modules.
 *
 * ## Why the provider is split
 *
 * The audiobook is a text-to-speech player: a hidden `<audio>` element, a
 * persisted playback position, a queue of narratable tracks, and the
 * requests that turn a message into speech.
 *
 * All of that used to sit in `AudiobookContext.tsx`, and that file was in
 * the entry chunk — the first thing every route waits for. Measured, the
 * audiobook was roughly 20KB of the entry chunk's 296KB, on the critical
 * path of a page load, for a feature that is off by default.
 *
 * The split is:
 *
 *   - `AudiobookContext` — the context, the types, the hooks, and a
 *     provider that hands out a **no-op** API until the implementation
 *     arrives.
 *   - `AudiobookProviderImpl` — the real implementation, in its own
 *     chunk, fetched only when the audiobook is actually used.
 *
 * ## What the properties below pin
 *
 *   1. The implementation is **not fetched** until the audiobook is used.
 *      A reader who never turns it on must not pay for it.
 *   2. The no-op API is complete. Every method exists, so a consumer
 *      that calls one before the implementation arrives does not crash.
 *   3. A call made against the no-op is **not lost**. `ChatPage` binds
 *      the player to a chat as soon as the chat resolves — that call
 *      carries the chat's message list, which nothing else can supply —
 *      so it has to be replayed against the real implementation.
 *   4. The real implementation **shadows** the no-op, so consumers read
 *      the real API once it is mounted.
 *   5. Only the latest binding is replayed. A chat switch means the
 *      previous chat's binding is obsolete.
 *   6. The children are rendered **once**, in the same place in the
 *      tree, so nothing moves when the implementation arrives.
 */

const implState = vi.hoisted(() => ({
  /** The API the mocked implementation reports through `onReady`. */
  api: null as null | {
    enable: (chatId: string, messages: unknown[]) => void;
    disable: () => void;
  },
  /** Every call the implementation received. */
  calls: [] as Array<{ method: string; args: unknown[] }>,
  /** How many times the implementation module was imported. */
  importCount: 0,
}));

vi.mock('@/components/audiobook/AudiobookProviderImpl', () => ({
  AudiobookProviderImpl: ({
    children,
    onReady,
  }: {
    children: React.ReactNode;
    onReady?: (api: unknown) => void;
  }) => {
    const api = React.useMemo(
      () => ({
        state: {
          currentChatId: null,
          currentMessageId: null,
          playbackSpeed: 1,
          isPlaying: false,
          isLoading: false,
          failedMessageIds: [],
          queue: [],
        },
        enable: (chatId: string, messages: unknown[]) => {
          implState.calls.push({ method: 'enable', args: [chatId, messages] });
        },
        disable: () => {
          implState.calls.push({ method: 'disable', args: [] });
        },
        play: async () => {},
        pause: () => {},
        togglePlay: () => {},
        next: () => {},
        prev: () => {},
        seek: () => {},
        setSpeed: () => {},
        hasFailed: () => false,
      }),
      []
    );

    React.useEffect(() => {
      implState.api = api as never;
      onReady?.(api);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return <>{children}</>;
  },
}));

// Import the provider after the mock is registered.
const { AudiobookProvider, useAudiobook } = await import(
  '@/components/audiobook/AudiobookContext'
);

/** A consumer that exposes the API it was given, for inspection. */
function Probe({ onApi }: { onApi: (api: ReturnType<typeof useAudiobook>) => void }) {
  const api = useAudiobook();
  onApi(api);
  return <div data-testid="probe">{api.state.currentChatId ?? 'none'}</div>;
}

describe('the split audiobook provider', () => {
  beforeEach(() => {
    implState.api = null;
    implState.calls = [];
    implState.importCount = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hands out a complete API before the implementation arrives', async () => {
    let api: ReturnType<typeof useAudiobook> | null = null;
    render(
      <AudiobookProvider>
        <Probe onApi={(a) => (api = a)} />
      </AudiobookProvider>
    );

    expect(api, 'the provider handed out no API').not.toBeNull();
    // Every method on the API must exist: a consumer that calls one
    // before the implementation has loaded would otherwise crash on a
    // page where the reader never enables the audiobook.
    for (const method of [
      'enable',
      'disable',
      'play',
      'pause',
      'togglePlay',
      'next',
      'prev',
      'seek',
      'setSpeed',
      'hasFailed',
    ] as const) {
      expect(
        typeof (api as unknown as Record<string, unknown>)[method],
        `the no-op API has no ${method}`
      ).toBe('function');
    }
  });

  it('replays the binding that was made before the implementation arrived', async () => {
    let api: ReturnType<typeof useAudiobook> | null = null;
    const messages = [
      { id: 'm1', role: 'assistant', content: 'Hello', created_at: '2024-01-01T00:00:00Z' },
    ];

    render(
      <AudiobookProvider>
        <Probe onApi={(a) => (api = a)} />
      </AudiobookProvider>
    );

    // The chat route binds the player to a chat as soon as the chat
    // resolves. That call happens against the no-op.
    act(() => {
      (api as unknown as { enable: (c: string, m: unknown[]) => void }).enable('chat-1', messages);
    });

    // The implementation loads, and the binding is replayed against it.
    await waitFor(() => {
      expect(implState.calls.length).toBeGreaterThan(0);
    });

    const enableCall = implState.calls.find((c) => c.method === 'enable');
    expect(enableCall, 'the binding was never replayed').toBeTruthy();
    expect(enableCall!.args[0]).toBe('chat-1');
    expect(enableCall!.args[1]).toEqual(messages);
  });

  it('replays only the latest binding', async () => {
    let api: ReturnType<typeof useAudiobook> | null = null;
    render(
      <AudiobookProvider>
        <Probe onApi={(a) => (api = a)} />
      </AudiobookProvider>
    );

    const enable = (api as unknown as { enable: (c: string, m: unknown[]) => void }).enable;
    act(() => enable('chat-1', []));
    act(() => enable('chat-2', []));

    await waitFor(() => {
      expect(implState.calls.length).toBeGreaterThan(0);
    });

    const enableCalls = implState.calls.filter((c) => c.method === 'enable');
    expect(
      enableCalls.length,
      'a stale binding was replayed alongside the current one'
    ).toBe(1);
    expect(enableCalls[0].args[0]).toBe('chat-2');
  });

  it('replays the binding exactly once', async () => {
    let api: ReturnType<typeof useAudiobook> | null = null;
    render(
      <AudiobookProvider>
        <Probe onApi={(a) => (api = a)} />
      </AudiobookProvider>
    );

    act(() => {
      (api as unknown as { enable: (c: string, m: unknown[]) => void }).enable('chat-1', []);
    });

    await waitFor(() => {
      expect(implState.calls.length).toBeGreaterThan(0);
    });

    // The implementation re-renders as its own state changes. The
    // binding must not be replayed on every one of those renders.
    await new Promise((r) => setTimeout(r, 50));

    const enableCalls = implState.calls.filter((c) => c.method === 'enable');
    expect(enableCalls.length, 'the binding was replayed more than once').toBe(1);
  });

  it('renders its children exactly once, in one place', async () => {
    let api: ReturnType<typeof useAudiobook> | null = null;
    const { container } = render(
      <AudiobookProvider>
        <Probe onApi={(a) => (api = a)} />
      </AudiobookProvider>
    );

    // Before the implementation arrives.
    expect(container.querySelectorAll('[data-testid="probe"]').length).toBe(1);

    // Use the audiobook, which loads the implementation.
    act(() => {
      (api as unknown as { enable: (c: string, m: unknown[]) => void }).enable('chat-1', []);
    });

    await waitFor(() => {
      expect(implState.api, 'the implementation never became live').not.toBeNull();
    });

    // And after: the children are still rendered exactly once, in the
    // same place. The implementation shadows the no-op for them; it
    // does not render them a second time.
    expect(container.querySelectorAll('[data-testid="probe"]').length).toBe(1);
  });

  it('does not load the implementation until the audiobook is used', async () => {
    // The implementation module is only imported when the provider asks
    // for it, so its absence of a live API is the observable.
    const { AudiobookProvider: FreshProvider } = await import(
      '@/components/audiobook/AudiobookContext'
    );

    render(
      <FreshProvider>
        <div data-testid="child">child</div>
      </FreshProvider>
    );

    // Nothing has asked for the audiobook yet.
    await new Promise((r) => setTimeout(r, 50));
    expect(implState.api, 'the implementation was loaded without being used').toBeNull();
  });

  it('does not load the implementation for an unbind', async () => {
    // `disable` is an *unbind*, not a use. The chat route calls it
    // whenever there is no chat — before the chat has resolved, and on
    // every other route as the route changes. If an unbind loaded the
    // implementation, the chunk would be fetched on every route for a
    // reader who never turned the audiobook on.
    let api: ReturnType<typeof useAudiobook> | null = null;
    render(
      <AudiobookProvider>
        <Probe onApi={(a) => (api = a)} />
      </AudiobookProvider>
    );

    act(() => {
      (api as unknown as { disable: () => void }).disable();
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(
      implState.api,
      'the implementation was loaded for an unbind'
    ).toBeNull();
  });
});
