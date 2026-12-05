---
name: f4-frontend-correctness-a11y-performance
spec: .artifacts/specs/production-readiness/f4-frontend-correctness-a11y-performance/spec.md
design: .artifacts/specs/production-readiness/f4-frontend-correctness-a11y-performance/design.md
status: ready
---

# Tasks: Frontend Correctness, Accessibility, and Performance

## Scope

This breakdown covers the frontend work for the TrustCal production-readiness programme's fourth feature: mounting the cohort context so the teacher pages function, refreshing the session after authentication so a signed-in user reaches the application, carrying the response status on the raised failure so the interface shows the messages it was written for, removing the dead composer, the unreachable forbidden branch, the empty server directory, and the unused dependency, adding the source-attribution distinction the evidence chip was designed for, correcting the contrast of the tokens that actually fail, making the upload control reachable from the keyboard, removing the settings page's controls that cannot be completed, making the tab set operable from the keyboard, consolidating the focus trap, moving the document viewer behind a lazy boundary, removing the duplicate announcement polling, bounding the session lookup's queries, and distinguishing a failed session lookup from a signed-out one. It excludes authorization, security hardening, reliability, observability, and deployment; it excludes a full accessibility audit, a restyle, server-side pagination, and the remaining server query patterns.

**Runner:** `npm run typecheck && npm test`

## Task List

### [x] T-1: Mount the cohort context
- **Slice:** S-1 — The teacher pages work
- **Description:** Mount the cohort provider inside the session provider so the assignments page, the announcements page, and the cohort picker read a real selected cohort instead of the context's silent default, and let the provider's existing auto-selection pick the user's first cohort.
- **Builds:** Cohort provider mounting
- **Depends on:** none
- **Covers:** AC-1.1, AC-1.2, AC-1.3, AC-1.4, AC-1.5
- **Test:** `tests/client/cohortContext.test.tsx` — the assignments page shows a cohort's assignments and names the cohort
- **Test:** `tests/client/cohortContext.test.tsx` — the announcements page shows a cohort's announcements
- **Test:** `tests/client/cohortContext.test.tsx` — the new-assignment and new-announcement actions are enabled once a cohort is selected
- **Test:** `tests/client/cohortContext.test.tsx` — selecting a second cohort reloads the content for that cohort
- **Test:** `tests/client/cohortContext.test.tsx` — the cohort picker shows the selected cohort as the current one
- **Gate:** a teacher with a cohort sees content on both pages and both primary actions are enabled
- **Done when:** the two teacher pages load their cohort's content.

### [x] T-2: Enter the application after signing in
- **Slice:** S-2 — Signing in lands the user in the application
- **Description:** After a successful sign-in or sign-up, refresh the session before navigating so the application's root stops rendering the sign-in form, and let the role-based navigation choose the surface the user's role grants.
- **Builds:** Session refresh after authentication
- **Depends on:** none
- **Covers:** AC-2.1, AC-2.2, AC-2.3, AC-2.4
- **Test:** `tests/client/signIn.test.tsx` — a successful sign-in shows the application shell and not the sign-in form
- **Test:** `tests/client/signIn.test.tsx` — a successful sign-up shows the application shell
- **Test:** `tests/client/signIn.test.tsx` — the shell shows the signed-in user's name and role
- **Test:** `tests/client/signIn.test.tsx` — a teacher lands on the teacher surface
- **Gate:** signing in lands the user in the application with their own details
- **Done when:** no successful sign-in leaves the user on the sign-in form.

### [x] T-3: Carry the status on the raised failure
- **Slice:** S-3 — The interface says what happened
- **Description:** Raise a dedicated failure type carrying the response's status code and body alongside the message, so the sign-in page's invalid-credentials and existing-account branches become reachable, and make sure a failure with no server response still reads sensibly.
- **Builds:** Status-carrying client failure
- **Depends on:** none
- **Covers:** AC-3.1, AC-3.2, AC-3.3, AC-3.4
- **Test:** `tests/client/apiError.test.ts` — a wrong password shows the designed invalid-credentials message and not the server's raw string
- **Test:** `tests/client/apiError.test.ts` — a duplicate email shows the designed existing-account message and not the server's raw string
- **Test:** `tests/client/apiError.test.ts` — a raised failure carries the response's status code
- **Test:** `tests/client/apiError.test.ts` — a failure with no server response carries a readable message naming no internal detail
- **Gate:** the two status-dependent messages appear, and no raw server string reaches the user
- **Done when:** the interface branches on the real status.

### [x] T-4: Store and return the source attribution's kind
- **Slice:** S-4 — The dead paths are gone
- **Description:** Add a migration that records whether attributed material was quoted or paraphrased, defaulting for existing rows; record the kind when the answer path writes the attribution; return it when the attribution is read; and declare the optional field in the shared type so the client stops reading it through a cast.
- **Builds:** Source attribution kind
- **Depends on:** none
- **Covers:** AC-4.5, AC-4.6
- **Test:** `tests/client/sourceKind.test.tsx` — an attribution recorded as a paraphrase renders the paraphrase chip
- **Test:** `tests/client/sourceKind.test.tsx` — an attribution recorded without the kind renders the default chip
- **Gate:** the chip distinguishes a quote from a paraphrase, and older records keep their current appearance
- **Done when:** no source chip reads as a direct quote by default for paraphrased material.

### [x] T-5: Remove the dead code and the unreachable branch
- **Slice:** S-4 — The dead paths are gone
- **Description:** Delete the superseded composer and the alias that re-exports it, delete the forbidden state that is never set, remove the empty server directory the project guidance describes, drop the runtime dependency nothing imports, and correct the practice page's use of a colour token that does not exist.
- **Builds:** Dead-code removal
- **Depends on:** none
- **Covers:** AC-4.1, AC-4.2, AC-4.3, AC-4.4
- **Test:** `tests/client/deadCode.test.ts` — no file in the client source declares the superseded composer
- **Test:** `tests/client/deadCode.test.ts` — the application root contains no branch reading a state that is never set
- **Test:** `tests/client/deadCode.test.ts` — the server source tree contains no empty directory and the project guidance no longer names one
- **Test:** `tests/client/deadCode.test.ts` — the package manifest lists no dependency that nothing in the source imports, and the practice page names only colour tokens that exist
- **Gate:** each dead path is gone and the practice page's colour token resolves
- **Done when:** there is one copy of each idea and every token named in the client exists.

### [x] T-6: Correct the failing text tokens' contrast
- **Slice:** S-5 — The interface can be read and reached
- **Description:** Darken the amber accent, the warning token, the synthesis colour, and the low-emphasis text token until each meets the threshold for body text against every surface it is used on, leaving each token's name and its other uses unchanged. The accent token itself already meets the threshold and is left alone.
- **Builds:** Contrast correction
- **Depends on:** none
- **Covers:** AC-5.1, AC-5.2, AC-5.3
- **Test:** `tests/client/contrast.test.ts` — the paraphrase chip's text measures at least 4.5 to 1 against its own background in the light theme
- **Test:** `tests/client/contrast.test.ts` — the secondary and synthesis chips' text each measure at least 4.5 to 1 against their own backgrounds in the light theme
- **Test:** `tests/client/contrast.test.ts` — the low-emphasis text token measures at least 4.5 to 1 against the secondary surface in both themes
- **Gate:** every token the interface renders as text meets the threshold against the surfaces it sits on
- **Done when:** no text rendered in a failing token fails the threshold.

### [x] T-7: Make the upload control reachable from the keyboard
- **Slice:** S-5 — The interface can be read and reached
- **Description:** Turn the upload drop zone into a focusable control with an accessible name that opens the file picker when activated from the keyboard, keeping the existing pointer behaviour, and remove the settings page's password section and two-factor row, since the first collects input no control can submit and the second describes an action the application does not perform.
- **Builds:** Keyboard-reachable upload control, Settings control correction
- **Depends on:** none
- **Covers:** AC-5.6, AC-5.7, AC-5.8
- **Test:** `tests/client/upload.test.tsx` — the drop zone receives keyboard focus and activating it opens the file picker
- **Test:** `tests/client/settings.test.tsx` — the settings page carries no password input with no way to submit it
- **Test:** `tests/client/settings.test.tsx` — the settings page carries no row describing an action the application does not perform
- **Gate:** the upload control is reachable and activatable from the keyboard, and the settings page offers nothing that cannot be completed
- **Done when:** every control in the client can be reached and completed from the keyboard alone.

### [x] T-8: Make the tab set operable from the keyboard
- **Slice:** S-5 — The interface can be read and reached
- **Description:** Add arrow-key navigation and the matching focus movement to the tab set, and use the existing focus-trap hook in the modal instead of the copy it duplicates.
- **Builds:** Keyboard-operable tab set, Focus-trap consolidation
- **Depends on:** none
- **Covers:** AC-5.4, AC-5.5
- **Test:** `tests/client/tabs.test.tsx` — the right arrow moves to the next tab, which becomes selected and focused, and the left arrow moves to the previous tab
- **Test:** `tests/client/tabs.test.tsx` — a keyboard-focused control shows a visible focus indicator
- **Gate:** the tab set moves with the arrow keys and the focus indicator stays visible
- **Done when:** the tab set behaves as the tab pattern requires.

### [x] T-9: Move the document viewer behind a lazy boundary
- **Slice:** S-6 — The application loads less
- **Description:** Load the resource viewer lazily so the document library is fetched only when a resource is opened, with a loading state matching the route's existing one.
- **Builds:** Lazy document viewer
- **Depends on:** none
- **Covers:** AC-6.1, AC-6.2
- **Test:** `tests/client/bundle.test.ts` — the built initial chunk does not contain the document viewer library
- **Test:** `tests/client/bundle.test.ts` — opening a document resource loads the viewer and displays the document
- **Gate:** the initial bundle excludes the viewer library and the viewer still works on demand
- **Done when:** the first page downloads materially less.

### [x] T-10: Keep one announcement-count source
- **Slice:** S-6 — The application loads less
- **Description:** Move the announcement count into a shared notification context that also carries the stream's connection state, and let the timer run only while the stream is not connected.
- **Builds:** Single announcement-count source
- **Depends on:** none
- **Covers:** AC-6.3
- **Test:** `tests/client/announcements.test.tsx` — with the stream connected the count is not requested on a timer from two components, and with the stream disconnected the timer still refreshes it
- **Gate:** the count is not polled twice at once and still updates when the stream is down
- **Done when:** one mechanism owns the count at any moment.

### [x] T-11: Bound the session lookup's queries
- **Slice:** S-6 — The application loads less
- **Description:** Replace the per-cohort membership lookups in the sign-in, sign-up, and session routes with one repository call that returns the user's cohorts with their roles in a single query.
- **Builds:** Bounded session lookup
- **Depends on:** none
- **Covers:** AC-6.4
- **Test:** `tests/reliability.sessionLookup.test.ts` — a user in three cohorts produces the same number of queries as a user in one, and the session route returns the same cohort and role shape as before
- **Gate:** the query count does not grow with the number of cohorts and the response shape is unchanged
- **Done when:** the session lookup issues a fixed number of queries.

### [x] T-12: Distinguish a failed session lookup from a signed-out one
- **Slice:** S-8 — A server failure is not mistaken for a sign-out
- **Description:** Make the session refresh distinguish the server's unauthorized response from any other failure, so only an unauthorized response clears the signed-in user and every other failure keeps the session in place and surfaces a message to the user.
- **Builds:** Session failure distinction
- **Depends on:** T-3
- **Covers:** AC-8.1, AC-8.2, AC-8.3
- **Test:** `tests/client/sessionFailure.test.tsx` — a session lookup that fails leaves the signed-in user in place
- **Test:** `tests/client/sessionFailure.test.tsx` — a session lookup answering unauthorized clears the user and shows the sign-in form
- **Test:** `tests/client/sessionFailure.test.tsx` — a failed session lookup shows a message that the session could not be confirmed
- **Gate:** a failed session lookup keeps the user signed in and reports the failure, and an unauthorized response signs them out
- **Done when:** a transient server failure does not return the user to the sign-in form.

### [x] T-13: Add the client test suite
- **Slice:** S-7 — The client's fixes are covered by tests
- **Description:** Add a client test suite with its own script and its own runner configuration, covering the cohort context, the sign-in flow, the raised failure, the source chip, the token contrast, the upload control, the settings page, the tab set, the announcement count, the lazy boundary, and the session failure distinction, and wire it into the repository's test command.
- **Builds:** Client test suite
- **Depends on:** T-1, T-2, T-3, T-4, T-5, T-6, T-7, T-8, T-9, T-10, T-12
- **Covers:** AC-7.1, AC-7.2, AC-7.3, AC-7.4, AC-7.5, AC-7.6, AC-7.7, AC-7.8, AC-7.9, AC-7.10, AC-7.11
- **Test:** `tests/client/` — the client suite passes and runs as part of the repository's test command
- **Test:** `tests/client/` — unmounting the cohort provider again fails the suite
- **Test:** `tests/client/` — removing the session refresh after sign-in again fails the suite
- **Test:** `tests/client/` — stopping the raised failure from carrying the status again fails the suite
- **Test:** `tests/client/` — stopping the source attribution from recording the kind again fails the suite
- **Test:** `tests/client/` — restoring the dead code fails the suite
- **Test:** `tests/client/` — returning the failing text tokens to their former values fails the suite
- **Test:** `tests/client/` — making the upload drop zone unreachable from the keyboard fails the suite
- **Test:** `tests/client/` — removing the arrow-key handling again fails the suite
- **Test:** `tests/client/` — returning the resource viewer to a static import fails the suite
- **Test:** `tests/client/` — restoring the second announcement-count timer fails the suite
- **Gate:** the client suite runs as part of the repository's test command and fails when any of this feature's fixes is reverted
- **Done when:** the client fixes are covered by tests that run automatically.

### [x] T-14: Hold the YouTube video id to a shape
- **Slice:** S-4 — The dead paths are gone
- **Description:** Constrain the YouTube video id to YouTube's own shape — eleven characters from `[A-Za-z0-9_-]` — in one shared rule both the client and the server use. Refuse the submission before a resource row is created, store the canonical watch URL rather than the submitted string, and stop the client from building an embed path from a malformed id.
- **Builds:** Shared YouTube id rule
- **Depends on:** none
- **Covers:** AC-4.7, AC-4.8
- **Test:** `tests/security.youtubeId.test.ts` — a URL with a malformed video id is refused and creates no resource row
- **Test:** `tests/security.youtubeId.test.ts` — the stored URL is the canonical watch URL, carrying only the id
- **Test:** `tests/security.youtubeId.test.ts` — a host that merely contains youtube.com is refused
- **Test:** `tests/client/youtubeId.test.tsx` — a malformed id renders no iframe at all
- **Gate:** no attacker-chosen path segment reaches the embed path or the fetch URL
- **Done when:** the id is constrained in the one rule both sides use.

### [x] T-15: Bring the rows written before the change into line
- **Slice:** S-4 — The dead paths are gone
- **Description:** Add a migration that brings the `source_url` of the rows written before T-14 into line — the rows whose video id is recoverable are rewritten to the canonical watch URL, and the rows whose id is not recoverable have their link cleared and their status set to `failed` with a reason, keeping the row's name, text and transcript.
- **Builds:** Stored YouTube URL migration
- **Depends on:** T-14
- **Covers:** AC-4.9
- **Test:** `tests/reliability.youtubeMigration.test.ts` — a row whose id is recoverable is rewritten to the canonical URL
- **Test:** `tests/reliability.youtubeMigration.test.ts` — a row whose id is not recoverable has its link cleared and is marked failed
- **Test:** `tests/reliability.youtubeMigration.test.ts` — re-running the migration changes nothing
- **Test:** `tests/reliability.youtubeMigration.test.ts` — a row that is not a YouTube resource is never touched
- **Gate:** no row keeps a malformed `source_url`, and the recoverable ones keep working
- **Done when:** the stored value is canonical on every YouTube row that can be, and absent on the ones that cannot.

## Commit Boundary Notes

- T-1 through T-13 are one commit each.
- T-13 lands last because it covers the fixes the earlier tasks land.
- T-4 and T-6 touch the shared types and the stylesheet respectively and are independent of the client suite, so they may land in any order relative to T-1 through T-3.
- T-12 lands after T-3 because it depends on the status the raised failure carries.
- The migration added by T-4 is applied by the server's existing migration runner and needs no separate step.
- T-15 lands after T-14 because it cleans up the rows T-14 stopped creating.
