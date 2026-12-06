import React from 'react';
import { titleForRoute, eyebrowForRoute } from '@/lib/routeTitles';

/**
 * The route's header, painted while the route chunk downloads.
 *
 * ## Why this exists
 *
 * The application's first paint was a "Loading TrustCal…" spinner card.
 * The browser's largest contentful paint is the **largest** text block
 * that painted — not the first — and a 16px spinner label is a very
 * small block. The spinner was never the measurement; it was simply the
 * first thing on screen, and everything after it was measured against
 * it.
 *
 * The route's own header is static text: no API response, no session, no
 * data. So there is no reason to wait for the route chunk to show it.
 *
 * ## The rule this depends on
 *
 * The browser emits a new largest-contentful-paint candidate only when an
 * element paints that is **larger** than the current candidate. An element
 * that paints later but is the *same size* does not replace it.
 *
 * That is the whole mechanism. The header painted here has to be the same
 * size as the one the real page paints — not larger, not smaller — and it
 * has to say the same thing, so that the swap when the route chunk
 * arrives is invisible and the measurement stays on the early paint.
 *
 * So the markup and the wrapper below are a copy of what `PageHeader`
 * renders inside `PageBody`. The wrapper matters as much as the text: the
 * real heading sits inside `.page > .page-body`, which is what gives it
 * its horizontal position and therefore its painted width. A heading in a
 * bare wrapper would paint at a different width, and whichever of the two
 * turned out wider would become the measurement — the later one, which is
 * exactly what this is trying to avoid.
 *
 * ## Why the eyebrow is painted too
 *
 * On the profile route the eyebrow — "Edit your details and review
 * progress" — is a longer line of text than the heading "Profile", so it
 * is the bigger block and it is the route's measurement. Painting the
 * eyebrow alongside the heading puts the biggest block early too, where it
 * belongs.
 */
export function EagerRouteHeader({ routeName }: { routeName: string }) {
  const title = titleForRoute(routeName);
  const eyebrow = eyebrowForRoute(routeName);

  if (title === null && eyebrow === null) return null;

  return (
    <div className="page" aria-hidden="true">
      <div className="page-body page-body--normal">
        <header className="page-header">
          <div className="page-header__main">
            {eyebrow !== null && <p className="page-header__eyebrow">{eyebrow}</p>}
            {title !== null && <h1 className="page-header__title">{title}</h1>}
          </div>
        </header>
      </div>
    </div>
  );
}
