/**
 * Runs a callback once the page has painted.
 *
 * ## Why not `requestIdleCallback`
 *
 * Idle means "the main thread is free", and the main thread is free
 * long before the page has painted — the browser yields between
 * chunks of work, and on a fast connection the idle callback fires
 * while the page is still waiting for its own chunks. The audiobook
 * chunk was still landing on the critical path.
 *
 * What is actually wanted is "after the first paint", which is a
 * different thing. The browser knows when it has painted: the
 * `requestAnimationFrame` callback that runs immediately *after* a
 * paint is the standard way to observe one.
 *
 * So the callback waits for the next animation frame, and then for
 * another one, and only then runs. Two frames is enough to be sure the
 * paint has happened, and the cost is a couple of frames of delay on a
 * companion feature nobody is waiting for.
 */
export function afterFirstPaint(callback: () => void): () => void {
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') {
    // No frames to wait for: run it on the next task.
    const t = setTimeout(callback, 0);
    return () => clearTimeout(t);
  }

  let cancelled = false;
  let frame2 = 0;

  const frame1 = requestAnimationFrame(() => {
    // This callback runs after the browser has painted the frame that
    // was current when it was scheduled. The next one confirms it.
    frame2 = requestAnimationFrame(() => {
      if (!cancelled) callback();
    });
  });

  return () => {
    cancelled = true;
    cancelAnimationFrame(frame1);
    if (frame2) cancelAnimationFrame(frame2);
  };
}
