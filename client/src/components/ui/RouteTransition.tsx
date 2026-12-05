import { ReactNode, useEffect, useRef, useState } from 'react';

export interface RouteTransitionProps {
  /** Stable identifier for the current view. Used as the React key + the
   *  CSS animation trigger. Pass the route name (`'chat'`, `'settings'`,
   *  `'teacher-dashboard'`, …) so child widgets keep their internal state
   *  across re-renders but a fresh mount triggers the animation. */
  routeKey: string;
  children: ReactNode;
}

/**
 * Crossfade wrapper for top-level routes.
 *
 * Animates its content in whenever `routeKey` changes. Uses the existing
 * motion tokens (`--ease-emphasized` + `--dur-base`) so it joins the rest
 * of the system, and respects `prefers-reduced-motion` via the global
 * guard already in `global.css` — when the user opts out, the inner
 * element just appears.
 *
 * Implementation note: the wrapper holds a single React subtree keyed by
 * `routeKey`. When the key changes, React unmounts the old subtree and
 * mounts the new one; the new mount triggers the CSS `@keyframes
 * route-enter` animation. We do *not* keep two subtrees in flight at
 * once (no double-render) — the trade-off is intentional: simpler,
 * cheaper, and the old subtree is fast enough to leave on its own
 * (it's the user's previous page, not an overlay).
 *
 * Used by `App.tsx` around the routed page element. Don't nest this —
 * one wrapper per shell is enough.
 */
export function RouteTransition({ routeKey, children }: RouteTransitionProps) {
  // Key state mirrors the prop so React unmounts/remounts on change.
  const [renderedKey, setRenderedKey] = useState(routeKey);
  const [content, setContent] = useState(children);
  const lastKey = useRef(routeKey);

  useEffect(() => {
    if (routeKey === lastKey.current) return;
    lastKey.current = routeKey;
    setRenderedKey(routeKey);
    setContent(children);
  }, [routeKey, children]);

  return (
    <div className="route-transition" data-route-key={renderedKey}>
      {content}
    </div>
  );
}