import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { parseHash } from '@/App';

/**
 * The chat's id was dropped by the router, and three things broke
 * together because of it.
 *
 *  1. A deep link to a chat opened an empty "New Chat" instead of the
 *     chat the link named.
 *  2. The intelligence panel had no chat id, so its "Add Resources"
 *     saved the selection to nothing — the resources were never
 *     attached to any chat.
 *  3. The RAG pipeline retrieves from the chat's ATTACHED resources, so
 *     the answer had no evidence to ground itself in.
 *
 * The properties are asserted on behaviour, not on the shape of the
 * source.
 */

// ---------------------------------------------------------------------------
// The route keeps the chat id
// ---------------------------------------------------------------------------

describe('the chat route', () => {
  it('keeps the chat id from a deep link', () => {
    window.location.hash = '#/chat/abc-123';
    expect(parseHash()).toEqual({ name: 'chat', chatId: 'abc-123' });
  });

  it('keeps the chat id from the /study shorthand', () => {
    // `/study` is a chat-mode shorthand, so `#/study/<id>` is the same
    // route with an id.
    window.location.hash = '#/study/abc-123';
    expect(parseHash()).toEqual({ name: 'chat', chatId: 'abc-123' });
  });

  it('has no chat id on the bare chat route', () => {
    window.location.hash = '#/chat';
    expect(parseHash()).toEqual({ name: 'chat' });
  });

  it('has no chat id on the bare study route', () => {
    window.location.hash = '#/study';
    expect(parseHash()).toEqual({ name: 'chat' });
  });

  it('does not mistake a trailing slash for an id', () => {
    window.location.hash = '#/chat/';
    expect(parseHash()).toEqual({ name: 'chat' });
  });

  it('strips a query string from the id', () => {
    window.location.hash = '#/chat/abc-123?tab=general';
    expect(parseHash()).toEqual({ name: 'chat', chatId: 'abc-123' });
  });

  it('still routes the other pages', () => {
    window.location.hash = '#/resources';
    expect(parseHash()).toEqual({ name: 'resources' });
    window.location.hash = '#/practice';
    expect(parseHash()).toEqual({ name: 'practice' });
    // A practice question's id keeps its own meaning — a chat id must
    // not be read as a question id.
    window.location.hash = '#/practice/abc-123';
    expect(parseHash()).toEqual({ name: 'practice', questionId: 'abc-123' });
  });
});

// ---------------------------------------------------------------------------
// The chat's "Add Resource" button opens the chooser
// ---------------------------------------------------------------------------

describe('the chat resource strip', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens the resource chooser when its Add Resource button is pressed', async () => {
    // The strip's button lives in the chat column and cannot reach the
    // panel's state directly, so it dispatches an event on the
    // document. The listener was missing: the event fired and nothing
    // opened the chooser, so the button looked alive and did nothing.
    const api = (await import('@/lib/api')).api;
    vi.spyOn(api, 'listResources').mockResolvedValue([] as any);
    vi.spyOn(api, 'practiceStats').mockResolvedValue({} as any);
    vi.spyOn(api, 'usage').mockResolvedValue({} as any);
    vi.spyOn(api, 'learningBalance').mockResolvedValue({} as any);
    vi.spyOn(api, 'insights').mockResolvedValue([] as any);
    vi.spyOn(api, 'getChatResources').mockResolvedValue([] as any);

    const { IntelligencePanel } = await import('@/components/intelligence/IntelligencePanel');
    render(<IntelligencePanel chatId="chat-1" />);

    expect(screen.queryByText('Choose resources for this chat')).not.toBeInTheDocument();

    await act(async () => {
      document.dispatchEvent(new CustomEvent('trustcal:open-selector'));
    });

    await waitFor(() => {
      expect(screen.getByText('Choose resources for this chat')).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// The strip and the panel agree on the selection
// ---------------------------------------------------------------------------

describe('the chat resource selection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is announced to the other side when the panel changes it', async () => {
    // The strip and the panel are two views of ONE selection — the
    // chat's attached resources — and they each held their own copy.
    // Attaching a resource in the panel left the strip reading "No
    // resources" until the page was reloaded.
    const api = (await import('@/lib/api')).api;
    const resource = {
      id: 'r-1',
      name: 'Cardiac Cycle LM Test',
      type: 'text',
      status: 'ready',
    } as any;
    vi.spyOn(api, 'listResources').mockResolvedValue([resource]);
    vi.spyOn(api, 'practiceStats').mockResolvedValue({} as any);
    vi.spyOn(api, 'usage').mockResolvedValue({} as any);
    vi.spyOn(api, 'learningBalance').mockResolvedValue({} as any);
    vi.spyOn(api, 'insights').mockResolvedValue([] as any);
    vi.spyOn(api, 'getChatResources').mockResolvedValue([] as any);
    const setChatResources = vi
      .spyOn(api, 'setChatResources')
      .mockResolvedValue({ resource_ids: ['r-1'] } as any);

    const { IntelligencePanel } = await import('@/components/intelligence/IntelligencePanel');
    render(<IntelligencePanel chatId="chat-1" />);

    // Listen before the change, so the announcement is observed.
    const heard: string[][] = [];
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent).detail as { resourceIds?: string[] };
      if (detail?.resourceIds) heard.push(detail.resourceIds);
    };
    window.addEventListener('trustcal:chat-resources-changed', onChange);
    try {
      await act(async () => {
        document.dispatchEvent(new CustomEvent('trustcal:open-selector'));
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('checkbox', { name: /Cardiac Cycle LM Test/ }));

      // The selection was persisted against the chat...
      await waitFor(() => {
        expect(setChatResources).toHaveBeenCalledWith('chat-1', ['r-1']);
      });
      // ...and announced, so the chat's own strip follows it.
      await waitFor(() => {
        expect(heard).toContainEqual(['r-1']);
      });
    } finally {
      window.removeEventListener('trustcal:chat-resources-changed', onChange);
    }
  });
});
