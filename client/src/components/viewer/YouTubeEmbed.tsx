import React from 'react';
import { api } from '../../lib/api';
import { isYouTubeVideoId } from '@shared/types';

interface Props {
  resourceId: string;
  /** Override the seek when the user clicks Go to [location]. */
  initialLocator?: { seekSeconds?: number };
  /** Called once when the iframe mounts — used by the parent for tracking. */
  onOpenLocation?: () => void;
}

/**
 * Renders a YouTube resource as an iframe embed. We never persist video
 * binaries for YouTube — only the transcript — so the standard <video>
 * viewer doesn't apply. The embed accepts `?start=` to seek on load.
 *
 * The videoId is resolved via the resource's source_url on the client;
 * if it's missing or unparseable we fall back to a "no embed available"
 * message.
 */
export function YouTubeEmbed({ resourceId, initialLocator, onOpenLocation }: Props) {
  const [videoId, setVideoId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    api
      .getResource(resourceId)
      .then((r) => {
        if (cancelled) return;
        const id = parseYouTubeId(r.source_url);
        if (!id) setError('This resource is not a YouTube video.');
        else setVideoId(id);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resourceId]);

  React.useEffect(() => {
    if (videoId && initialLocator?.seekSeconds != null && onOpenLocation) {
      onOpenLocation();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  if (error) {
    return <div className="disclaimer">YouTube embed unavailable: {error}</div>;
  }
  if (!videoId) {
    return <div>Loading…</div>;
  }
  const start = Math.max(0, Math.floor(initialLocator?.seekSeconds ?? 0));
  const src = `https://www.youtube.com/embed/${videoId}?start=${start}&autoplay=1&rel=0`;
  return (
    <iframe
      data-testid="youtube-embed"
      src={src}
      title="YouTube video"
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
      allowFullScreen
      style={{
        width: '100%',
        aspectRatio: '16/9',
        border: 'none',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--surface-inverse)',
      }}
    />
  );
}

function parseYouTubeId(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let id: string | null = null;
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    id = u.searchParams.get('v');
  } else if (host === 'youtu.be') {
    id = u.pathname.slice(1).split('/')[0] || null;
  }
  // F4-T14 — the id is the only part of the URL this component keeps, and
  // it is interpolated into the iframe's `src`. A stored URL that carries
  // a malformed id (`v=../../evil`) would put an attacker-chosen path
  // segment into that path, so the id is held to YouTube's own shape —
  // eleven characters from `[A-Za-z0-9_-]`. The server enforces the same
  // rule with the same shared helper, so the two cannot disagree.
  if (!id || !isYouTubeVideoId(id)) return null;
  return id;
}
