import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';

interface Props {
  resourceId: string;
  initialLocator?: { seekSeconds?: number };
  onOpenLocation?: () => void;
  /** Used to fire `video_seek_to_source` only when the user (not the
   * initial-load) seeks. We compare against the initial seek value. */
  onSeekToSource?: (seconds: number) => void;
}

/**
 * Local video viewer. Renders a native HTML5 <video> backed by a blob URL
 * fetched via api.openResourceFile. The server supports HTTP Range so the
 * element can scrub freely.
 *
 * Locator handling:
 *   - When initialLocator.seekSeconds is set, seek + play on mount and
 *     track source_location_opened once via onOpenLocation.
 *   - After mount, any user seek inside [seek-2s, seek+15s] counts as a
 *     "seek to source" event (one per mount), tracked via onSeekToSource.
 */
export function VideoViewer({
  resourceId,
  initialLocator,
  onOpenLocation,
  onSeekToSource,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [duration, setDuration] = useState<number>(0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const seekTrackedRef = useRef(false);

  // Fetch the binary once on mount. Revoke on unmount.
  useEffect(() => {
    let revoked = false;
    let blobUrl: string | null = null;
    api
      .openResourceFile(resourceId)
      .then((url) => {
        if (revoked) {
          URL.revokeObjectURL(url);
          return;
        }
        blobUrl = url;
        setSrc(url);
      })
      .catch((err: Error) => setError(err.message));
    return () => {
      revoked = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [resourceId]);

  // Initial seek + play once the video metadata is ready.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onLoaded = () => {
      setDuration(el.duration || 0);
      const target = initialLocator?.seekSeconds;
      if (target != null && Number.isFinite(target)) {
        try {
          el.currentTime = target;
        } catch {
          /* noop */
        }
        const p = el.play();
        if (p && typeof p.catch === 'function') p.catch(() => undefined);
        if (onOpenLocation) onOpenLocation();
      }
    };
    el.addEventListener('loadedmetadata', onLoaded);
    return () => el.removeEventListener('loadedmetadata', onLoaded);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  if (error) {
    return <div className="disclaimer">Video unavailable: {error}</div>;
  }
  if (!src) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icons.Refresh size={16} /> Loading video…
      </div>
    );
  }

  const initialSeek = initialLocator?.seekSeconds ?? 0;
  const fmt = (s: number) => {
    const total = Math.max(0, Math.floor(s));
    const hh = Math.floor(total / 3600);
    const mm = Math.floor((total % 3600) / 60);
    const ss = total % 60;
    return hh > 0
      ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
      : `${mm}:${String(ss).padStart(2, '0')}`;
  };

  const handleSeeked = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const t = e.currentTarget.currentTime;
    setCurrentTime(t);
    if (seekTrackedRef.current) return;
    if (initialSeek == null) return;
    // Count user seek if it landed within [initialSeek-2s, initialSeek+15s].
    if (t >= initialSeek - 2 && t <= initialSeek + 15) {
      seekTrackedRef.current = true;
      onSeekToSource?.(t);
    }
  };

  return (
    <div className="viewer-video">
      <video
        ref={videoRef}
        src={src}
        controls
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onSeeked={handleSeeked}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        style={{ width: '100%', maxHeight: '60vh', borderRadius: 'var(--radius-sm)', background: 'var(--surface-inverse)' }}
      />
      <div className="meta" style={{ marginTop: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
        {fmt(currentTime)} / {fmt(duration)}
        {initialLocator?.seekSeconds != null && (
          <> · opened at <strong>{fmt(initialLocator.seekSeconds)}</strong></>
        )}
      </div>
    </div>
  );
}
