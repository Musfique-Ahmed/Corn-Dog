/**
 * The title of each route.
 *
 * ## Why this exists
 *
 * The application's first paint was a small "Loading TrustCal..." spinner
 * card. The browser's largest contentful paint is the **largest** text
 * block that painted — and a 16px spinner label is a very small block. So
 * the spinner was not the LCP; it was simply the first thing on screen,
 * and everything after it was measured against it.
 *
 * The page's real content is the route's heading. "Practice", "Profile",
 * "Settings" — that is what the reader is waiting for, and it does not
 * depend on a single API response.
 *
 * So the heading is rendered from the route alone, before the data lands.
 * The title paints at the earliest moment React can paint anything, it is
 * a large block of text (so it is a legitimate LCP candidate), and it is
 * the thing the reader actually came for.
 *
 * ## Keeping this in step with the pages
 *
 * Each title here must match the `<PageHeader title="...">` in the page it
 * names. `tests/client/routeTitles.test.ts` asserts that, so a page whose
 * heading is renamed cannot drift away from the one shown while it loads.
 */

export const ROUTE_TITLES: Record<string, string> = {
  'student-home': 'Home',
  practice: 'Practice',
  chat: 'Study Mode',
  resources: 'My Resources',
  profile: 'Profile',
  settings: 'Settings',
  inbox: 'Inbox',
  'teacher-dashboard': 'Cohort dashboard',
  'teacher-students': 'Students',
  'teacher-student': 'Student',
  'teacher-assignments': 'Assignments',
  'teacher-announcements': 'Announcements',
  'teacher-notes': 'Private notes',
  'admin-console': 'Admin console',
};

/**
 * The eyebrow of each route, for the routes whose eyebrow is static text.
 *
 * ## Why this exists
 *
 * The browser's largest contentful paint is the **largest** text block
 * that painted. On the profile route that turned out to be the eyebrow —
 * "Edit your details and review progress" — and not the heading, because
 * the eyebrow is a longer line of text and therefore a bigger block.
 *
 * The heading was painted early by `RouteTitleSkeleton`, but the eyebrow
 * was not, so the eyebrow's later paint was both the biggest block and
 * the last one to arrive: the profile route's largest contentful paint
 * landed on the eyebrow, at the moment the profile chunk finished
 * downloading, rather than on the heading, which had painted much
 * earlier.
 *
 * Painting the eyebrow alongside the heading puts the biggest block
 * early too, where it belongs.
 *
 * ## Why the eyebrow and not the heading
 *
 * The eyebrow's size does not change when the webfont arrives; the
 * heading's does, and by a lot.
 *
 * The heading is set at 24–28px, and at that size the browser's text
 * **ink box** — the box the glyphs actually occupy — is what determines
 * a candidate's size. The ink box is governed by the glyph widths, so
 * the first paint — before the fallback face's metric overrides have
 * been applied, which the browser does asynchronously — and the settled
 * paint are very different sizes. Measured on the profile route:
 *
 *     1855ms   heading   64.2 x 28   (area 1797)
 *     2789ms   heading   74.9 x 33   (area 2471)
 *
 * The heading grew by 37%, which made it a *new* candidate, which moved
 * the measurement onto the later paint.
 *
 * The eyebrow is set at 12px, and at that size the **line box** governs
 * the height and the character count governs the width. Its size was
 * measured at 273.6 x 13 at the first paint and 273.6 x 13 at the
 * settled paint — the same, to the tenth of a pixel. It cannot become a
 * new candidate, so the measurement stays on the early paint.
 *
 * That is why the routes whose measurement lands early are the ones with
 * an eyebrow, and why the ones without it land on the heading's second
 * paint instead.
 *
 * Only routes whose eyebrow is a fixed string belong here. An eyebrow
 * that depends on data — the settings page's "Last saved: just now" —
 * cannot be known before the data is, and guessing at it would show the
 * reader something that is not true.
 */
export const ROUTE_EYEBROWS: Record<string, string> = {
  profile: 'Edit your details and review progress',
  practice: 'Answer questions from your own resources',
  resources: 'Everything you have uploaded, in one place',
};

/**
 * The title for a route name, or null when the route has no heading of
 * its own.
 */
export function titleForRoute(routeName: string): string | null {
  return ROUTE_TITLES[routeName] ?? null;
}

/**
 * The eyebrow for a route name, or null when the route has no static
 * eyebrow.
 */
export function eyebrowForRoute(routeName: string): string | null {
  return ROUTE_EYEBROWS[routeName] ?? null;
}
