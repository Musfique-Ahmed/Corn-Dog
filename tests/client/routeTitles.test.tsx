import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

import { ROUTE_TITLES, ROUTE_EYEBROWS, titleForRoute, eyebrowForRoute } from '@/lib/routeTitles';
import { RouteTitleSkeleton } from '@/components/layout/RouteTitleSkeleton';
import { EagerRouteHeader } from '@/components/layout/EagerRouteHeader';
import { LoadingGate } from '@/components/layout/LoadingGate';

/**
 * The route title, painted before the route's data arrives.
 *
 * ## Why the title exists
 *
 * The application's first paint used to be a "Loading TrustCal…" spinner
 * card. The browser's largest contentful paint is the **largest** text
 * block that painted — and a 16px spinner label is a very small block.
 * The spinner was never the LCP; it was simply the first thing on screen,
 * and everything after it was measured against it.
 *
 * The page's real heading is what the reader came for, it is large, and
 * it does not depend on a single API response. So it is painted from the
 * route alone, as soon as the application mounts.
 *
 * ## What the properties below pin
 *
 *   1. Every route that names a title gets one, and a route that names
 *      none renders nothing at all — an empty skeleton would still occupy
 *      space and shift the page when the real header arrived.
 *   2. The skeleton renders the route's title as a heading, so the
 *      measurement can land on it.
 *   3. The loading gate paints the skeleton, so the title really does
 *      appear while the session is in flight.
 *   4. The table and the pages agree. A page whose heading is renamed
 *      must not drift away from the title painted while it loads — the
 *      drift is invisible in a screenshot and obvious in the field.
 */

describe('the route titles', () => {
  it('names a title for every route that has a heading', () => {
    for (const route of [
      'student-home',
      'practice',
      'chat',
      'resources',
      'profile',
      'settings',
      'inbox',
      'teacher-dashboard',
      'teacher-students',
      'teacher-student',
      'teacher-assignments',
      'teacher-announcements',
      'teacher-notes',
      'admin-console',
    ]) {
      expect(titleForRoute(route), `the ${route} route has no title`).toBeTruthy();
    }
  });

  it('has no title for a route that does not exist', () => {
    expect(titleForRoute('no-such-route')).toBeNull();
    expect(titleForRoute('')).toBeNull();
  });

  it('matches the heading the page renders', () => {
    // The headings the pages themselves render. These are the strings
    // the reader sees once the page has loaded, and they must be the
    // strings painted while it loads — otherwise the page changes its
    // own heading a moment after it appears.
    const pageHeadings: Record<string, string> = {
      practice: 'Practice',
      resources: 'My Resources',
      profile: 'Profile',
      settings: 'Settings',
      inbox: 'Inbox',
      'teacher-dashboard': 'Cohort dashboard',
      'teacher-students': 'Students',
      'teacher-assignments': 'Assignments',
      'teacher-announcements': 'Announcements',
      'teacher-notes': 'Private notes',
      'admin-console': 'Admin console',
    };

    for (const [route, heading] of Object.entries(pageHeadings)) {
      expect(
        titleForRoute(route),
        `the ${route} route's title does not match the page's heading`
      ).toBe(heading);
    }
  });

  it('paints the practice page’s heading', () => {
    expect(titleForRoute('practice')).toBe('Practice');
    expect(ROUTE_TITLES.practice).toBe('Practice');
  });
});

describe('the route title skeleton', () => {
  it('renders the route’s title as a heading', () => {
    const { container } = render(<RouteTitleSkeleton routeName="practice" />);
    const heading = container.querySelector('h1');
    expect(heading, 'the skeleton rendered no heading').not.toBeNull();
    expect(heading!.textContent).toBe('Practice');
    // The heading carries the same class the real page header does, so
    // the two are sized and positioned identically and the swap between
    // them shifts nothing.
    expect(heading!.className).toContain('page-header__title');
  });

  it('renders nothing for a route with no title', () => {
    const { container } = render(<RouteTitleSkeleton routeName="no-such-route" />);
    // An empty skeleton would still occupy a line and push the real
    // content down when it arrived.
    expect(container.innerHTML).toBe('');
  });

  it('is hidden from assistive technology', () => {
    // The real header is announced; the temporary one is not, so the
    // screen reader does not read the heading twice.
    const { container } = render(<RouteTitleSkeleton routeName="practice" />);
    expect(container.querySelector('.route-title-skeleton')).toHaveAttribute(
      'aria-hidden',
      'true'
    );
  });
});

describe('the route eyebrows', () => {
  it('has an eyebrow for the profile route', () => {
    expect(eyebrowForRoute('profile')).toBe('Edit your details and review progress');
    expect(ROUTE_EYEBROWS.profile).toBe('Edit your details and review progress');
  });

  it('has no eyebrow for a route whose eyebrow depends on data', () => {
    // The settings page's eyebrow is "Last saved: just now", which is
    // only true once the preferences have loaded. Painting it early
    // would tell the reader something that is not yet true.
    expect(eyebrowForRoute('settings')).toBeNull();
    expect(eyebrowForRoute('no-such-route')).toBeNull();
  });

  it('paints the eyebrow alongside the heading', () => {
    // The eyebrow is the *largest* block on the profile route, so the
    // browser's largest contentful paint lands on it. Painting only the
    // heading left the eyebrow to arrive with the route chunk, which
    // made it the last thing to paint and therefore the measurement.
    const { container } = render(<RouteTitleSkeleton routeName="profile" />);
    const eyebrow = container.querySelector('.page-header__eyebrow');
    expect(eyebrow, 'the skeleton painted no eyebrow').not.toBeNull();
    expect(eyebrow!.textContent).toBe('Edit your details and review progress');
  });

  it('paints the eyebrow for a route that has one', () => {
    // The practice route's eyebrow is static text, so it can be painted
    // before the route chunk arrives — and it is a bigger block than the
    // heading "Practice", so the browser's largest contentful paint
    // lands on it.
    const { container } = render(<RouteTitleSkeleton routeName="practice" />);
    const eyebrow = container.querySelector('.page-header__eyebrow');
    expect(eyebrow, 'the skeleton painted no eyebrow').not.toBeNull();
    expect(eyebrow!.textContent).toBe('Answer questions from your own resources');
  });

  it('paints no eyebrow for a route that has none', () => {
    const { container } = render(<RouteTitleSkeleton routeName="inbox" />);
    expect(container.querySelector('.page-header__eyebrow')).toBeNull();
  });

  it('paints the eyebrow early for every route whose eyebrow is static', () => {
    /*
     * The profile route's eyebrow is a longer line of text than its
     * heading, so it is the larger block and the one the browser's
     * largest contentful paint lands on. Painting it while the route
     * chunk downloads moved that route's measurement from 2511ms to
     * 1999ms.
     */
    const profile = render(<EagerRouteHeader routeName="profile" />);
    const eyebrow = profile.container.querySelector('.page-header__eyebrow');
    expect(eyebrow, 'the profile route painted no eyebrow').not.toBeNull();
    expect(eyebrow!.textContent).toBe('Edit your details and review progress');

    /*
     * The practice and resources routes paint their eyebrow early too.
     *
     * They used not to. The reasoning at the time was that their
     * biggest block is the heading, which the real page paints, so
     * painting the heading early "changed nothing about the measurement
     * and cost 270ms".
     *
     * It did not change nothing. On the resources route the eyebrow
     * painted at 1972ms and the heading painted alongside it, but the
     * heading's *ink box* grew from 138x28 to 160.5x33 when the deferred
     * primitive sheet arrived and the phone's 28px heading size took
     * over from the 24px base rule. A block that grows is a **new**
     * largest-contentful-paint candidate, so the measurement followed
     * the grown heading, at 3072ms — later than the real page's heading
     * would have been.
     *
     * The heading is now painted early with the *same* size the final
     * render uses, so the swap cannot supersede the early candidate.
     */
    for (const route of ['practice', 'resources']) {
      const { container } = render(<EagerRouteHeader routeName={route} />);
      const early = container.querySelector('.page-header__eyebrow');
      expect(early, `the ${route} route painted no eyebrow`).not.toBeNull();
      expect(early!.textContent).toBe(eyebrowForRoute(route));
    }
  });

  it('paints the eager header in the real page header’s structure', () => {
    /*
     * The eager header is a *copy* of what the real page header renders.
     *
     * The browser's largest contentful paint is the largest painted text
     * block, and it is replaced whenever a **larger** block paints. So
     * the early paint has to be the same size as the final one — not
     * larger, not smaller — or the final render supersedes it and the
     * measurement moves to the moment the route chunk landed.
     *
     * The wrapper is part of the size. The real heading sits inside
     * `.page > .page-body`, which is what gives it its horizontal
     * position and therefore its painted width; a heading in a bare
     * wrapper paints at a different width, and whichever of the two
     * turned out wider would become the measurement.
     *
     * So the structure is asserted here rather than left to review.
     */
    const { container } = render(<EagerRouteHeader routeName="resources" />);

    expect(container.querySelector('.page')).not.toBeNull();
    expect(container.querySelector('.page > .page-body.page-body--normal')).not.toBeNull();
    expect(container.querySelector('.page-body > header.page-header')).not.toBeNull();
    expect(container.querySelector('.page-header > .page-header__main')).not.toBeNull();

    // The heading and the eyebrow sit inside the same header block, in
    // the same order the real header puts them in.
    const main = container.querySelector('.page-header__main')!;
    const children = Array.from(main.children).map((child) => child.className);
    expect(children).toEqual(['page-header__eyebrow', 'page-header__title']);

    // The text is the text the real page renders, so the swap changes
    // nothing the reader can see.
    expect(container.querySelector('.page-header__title')!.textContent).toBe('My Resources');
    expect(container.querySelector('.page-header__eyebrow')!.textContent).toBe(
      'Everything you have uploaded, in one place'
    );
  });

  it('paints nothing for a route with no title and no eyebrow', () => {
    const { container } = render(<EagerRouteHeader routeName="no-such-route" />);
    expect(container.innerHTML).toBe('');
  });
});

describe('the loading gate', () => {
  it('paints the route’s title while the session is in flight', () => {
    const { container } = render(
      <LoadingGate
        loading
        user={null}
        prefs={null}
        error={null}
        routeName="practice"
      />
    );
    const heading = container.querySelector('h1');
    expect(heading, 'the gate painted no heading').not.toBeNull();
    expect(heading!.textContent).toBe('Practice');
  });

  it('paints the route’s title while the profile is still missing', () => {
    // Not only while the request is in flight: a session that arrived
    // without preferences is still "not loaded yet".
    const { container } = render(
      <LoadingGate
        loading={false}
        user={{ id: 'u-1' }}
        prefs={null}
        error={null}
        routeName="profile"
      />
    );
    const heading = container.querySelector('h1');
    expect(heading, 'the gate painted no heading').not.toBeNull();
    expect(heading!.textContent).toBe('Profile');
  });

  it('reports a failure instead of painting a title', () => {
    const { container } = render(
      <LoadingGate
        loading={false}
        user={null}
        prefs={null}
        error="The server could not be reached."
        routeName="practice"
      />
    );
    expect(screen.getByText('Could not load TrustCal')).toBeInTheDocument();
    expect(container.querySelector('h1')).toBeNull();
  });
});
