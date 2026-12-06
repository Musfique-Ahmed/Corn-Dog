import React from 'react';
import { titleForRoute, eyebrowForRoute } from '@/lib/routeTitles';

/**
 * The page's heading, painted before its data has arrived.
 *
 * ## Why this exists
 *
 * The application's first paint was a "Loading TrustCal..." spinner card,
 * and the page's real heading arrived with the route component — after
 * the route chunk had been fetched and the page's data requests had been
 * answered.
 *
 * That matters for the largest contentful paint, because LCP is the
 * **largest** text block that painted, not the first. A spinner label is
 * a small block, so it never became the LCP — the measurement landed on
 * whatever body text happened to arrive next, which on the practice page
 * was a line of question text sitting 2.6 seconds later behind an API
 * response.
 *
 * The heading is the right thing to be measuring, and the right thing to
 * be looking at: it is what the reader came for, it is large, and it does
 * not depend on a single API response. So it is painted here, from the
 * route alone, as soon as the application mounts.
 *
 * ## What it does not do
 *
 * It does not replace the page's own heading. When the route component
 * arrives it renders its real `<PageHeader>`, and this is replaced by it.
 * The heading is painted **twice** — once early and once for real — and
 * the two say the same thing, so the second paint is not a visual change.
 * The element is sized and positioned exactly as the real heading will
 * be, so nothing moves when the swap happens.
 */
export function RouteTitleSkeleton({ routeName }: { routeName: string }) {
  const title = titleForRoute(routeName);
  if (!title) return null;

  const eyebrow = eyebrowForRoute(routeName);

  return (
    <div className="route-title-skeleton" aria-hidden="true">
      {eyebrow !== null && <p className="page-header__eyebrow">{eyebrow}</p>}
      <h1 className="page-header__title">{title}</h1>
    </div>
  );
}
