import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import type { Resource } from '@shared/types';

/**
 * F4-T14 — the client does not build an embed path from a malformed id.
 *
 * The defect: `YouTubeEmbed` read the resource's `source_url` and
 * interpolated the video id straight into the iframe's `src`:
 *
 *   `https://www.youtube.com/embed/${videoId}?start=…`
 *
 * The id was never constrained, so a stored URL carrying
 * `v=../../evil` produced a frame whose source the application had
 * chosen. React escapes attribute values, so this was not an
 * attribute-breakout XSS — but the application was still rendering a
 * frame it had been told was a YouTube video, at a path the stored
 * value chose.
 *
 * The server now refuses to store such a URL at all, but the client
 * reads rows that predate the fix and rows written by any other path,
 * so the client check stands on its own.
 *
 * The properties pinned here:
 *
 *   1. A well-formed id builds the expected embed URL.
 *   2. A malformed id shows the "not a YouTube video" message and
 *      renders **no iframe at all**.
 *   3. A host that merely contains "youtube.com" is refused — the old
 *      check was `hostname.includes('youtube.com')`, which
 *      `evil-youtube.com` satisfies.
 */

/**
 * The resource the component reads.
 */
let resource: Partial<Resource> = {};

vi.mock('@/lib/api', () => ({
  api: {
    getResource: () => Promise.resolve(resource),
  },
}));

import { YouTubeEmbed } from '@/components/viewer/YouTubeEmbed';

/**
 * Renders the embed for a resource with the given `source_url`.
 */
async function renderEmbed(sourceUrl: string | null) {
  resource = { id: 'r-1', type: 'youtube', source_url: sourceUrl } as Resource;
  const result = render(<YouTubeEmbed resourceId="r-1" />);
  // The component fetches the resource and then settles. Waiting for
  // one of the two outcomes avoids racing the effect.
  await waitFor(() => {
    expect(
      screen.queryByTestId('youtube-embed') !== null ||
        screen.queryByText(/not a YouTube video/i) !== null ||
        screen.queryByText(/unavailable/i) !== null
    ).toBe(true);
  });
  return result;
}

/**
 * The iframe's `src`, or null when there is no iframe.
 */
function embedSrc(): string | null {
  return screen.queryByTestId('youtube-embed')?.getAttribute('src') ?? null;
}

beforeEach(() => {
  resource = {};
});

// ---------------------------------------------------------------------------
// A well-formed id
// ---------------------------------------------------------------------------

describe('a well-formed YouTube id', () => {
  it('builds the embed URL', async () => {
    await renderEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(embedSrc()).toContain('https://www.youtube.com/embed/dQw4w9WgXcQ');
  });

  it('builds the embed URL from a youtu.be link', async () => {
    await renderEmbed('https://youtu.be/dQw4w9WgXcQ');
    expect(embedSrc()).toContain('https://www.youtube.com/embed/dQw4w9WgXcQ');
  });

  it('builds the embed URL from a mobile link', async () => {
    await renderEmbed('https://m.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(embedSrc()).toContain('https://www.youtube.com/embed/dQw4w9WgXcQ');
  });

  it('carries the seek position', async () => {
    resource = {
      id: 'r-1',
      type: 'youtube',
      source_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    } as Resource;
    render(<YouTubeEmbed resourceId="r-1" initialLocator={{ seekSeconds: 42 }} />);
    await waitFor(() => {
      expect(embedSrc()).not.toBeNull();
    });
    expect(embedSrc()).toContain('start=42');
  });
});

// ---------------------------------------------------------------------------
// A malformed id
// ---------------------------------------------------------------------------

describe('a malformed YouTube id', () => {
  it('renders no iframe for a path-traversal id', async () => {
    await renderEmbed('https://www.youtube.com/watch?v=../../evil');
    expect(embedSrc()).toBeNull();
    expect(screen.queryByTestId('youtube-embed')).not.toBeInTheDocument();
  });

  it('says the resource is not a YouTube video', async () => {
    await renderEmbed('https://www.youtube.com/watch?v=../../evil');
    expect(screen.getByText(/not a YouTube video/i)).toBeInTheDocument();
  });

  it('renders no iframe for a quote-bearing id', async () => {
    await renderEmbed('https://www.youtube.com/watch?v="onload="alert(1)');
    expect(screen.queryByTestId('youtube-embed')).not.toBeInTheDocument();
  });

  it('renders no iframe for a short id', async () => {
    await renderEmbed('https://www.youtube.com/watch?v=short');
    expect(screen.queryByTestId('youtube-embed')).not.toBeInTheDocument();
  });

  it('renders no iframe for a missing id', async () => {
    await renderEmbed('https://www.youtube.com/');
    expect(screen.queryByTestId('youtube-embed')).not.toBeInTheDocument();
  });

  it('renders no iframe when there is no source URL', async () => {
    await renderEmbed(null);
    expect(screen.queryByTestId('youtube-embed')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// The host
// ---------------------------------------------------------------------------

describe('the YouTube host', () => {
  it('refuses a host that merely contains youtube.com', async () => {
    // The old check was `hostname.includes('youtube.com')`, which
    // `evil-youtube.com` satisfies.
    await renderEmbed('https://evil-youtube.com/watch?v=dQw4w9WgXcQ');
    expect(screen.queryByTestId('youtube-embed')).not.toBeInTheDocument();
  });

  it('refuses a host that ends with youtube.com as a subdomain of another site', async () => {
    await renderEmbed('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ');
    expect(screen.queryByTestId('youtube-embed')).not.toBeInTheDocument();
  });

  it('refuses a non-YouTube host', async () => {
    await renderEmbed('https://example.com/watch?v=dQw4w9WgXcQ');
    expect(screen.queryByTestId('youtube-embed')).not.toBeInTheDocument();
  });
});
