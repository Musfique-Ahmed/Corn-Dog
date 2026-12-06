import React, { useEffect, useState } from 'react';
import { afterFirstPaint } from '@/lib/afterFirstPaint';

/**
 * The audiobook player, mounted after the page has painted.
 *
 * ## Why the delay
 *
 * The player is a fixed bar along the bottom of the screen. It is shown
 * when the reader has turned the audiobook preference on, and it is the
 * only thing on the page that is not the thing the reader came for:
 * they came to read the chat.
 *
 * It was loaded through `lazy()`, which defers the chunk's download
 * until the component is first rendered — and it was rendered
 * immediately, because the preference was on. So the chunk was
 * requested as soon as the entry chunk had executed, and it competed
 * with the route chunk for the connection on the way to the screen.
 *
 * Measured on the chat route: the chunk was requested at 1961ms and
 * finished at 2611ms, while the page was still waiting for its own
 * chunks to arrive. The reader waited for a player they had not asked
 * to play.
 *
 * ## What this does
 *
 * It waits for the browser to be idle before rendering the player, so
 * the request happens after the page has painted. The reader sees the
 * chat first; the bar appears a moment later.
 *
 * The player is a *fixed* element, so its arrival does not move
 * anything on the page — it is out of the flow, and the page has
 * already reserved its space.
 */

/**
 * The player, loaded on demand.
 *
 * Its chunk is separate from the entry chunk: it drags in the queue
 * list and the audio cache, which no route that is not the chat route
 * needs.
 */
const AudiobookPlayer = React.lazy(() =>
  import('./AudiobookPlayer').then((m) => ({ default: m.AudiobookPlayer }))
);

export function DeferredAudiobookPlayer({ enabled }: { enabled: boolean }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    // The request waits for the page to have painted. Idle is not
    // enough: the main thread is free long before the first paint, and
    // the chunk was still landing on the critical path.
    const cancel = afterFirstPaint(() => {
      if (!cancelled) setReady(true);
    });

    return () => {
      cancelled = true;
      cancel();
    };
  }, [enabled]);

  if (!enabled || !ready) return null;

  return (
    <React.Suspense fallback={null}>
      <AudiobookPlayer enabled={enabled} />
    </React.Suspense>
  );
}
