---
name: f4-frontend-correctness-a11y-performance
sources:
  - none
user-facing: true
status: ready
created: 2026-10-29
branch: f4-frontend-correctness-a11y-performance
---

# Feature: Frontend Correctness, Accessibility, and Performance

## Overview

Two of the application's teacher pages — the assignments page and the announcements page — cannot function at all, because the context that supplies the selected cohort is never mounted; the context's default value is a silent no-op, so the pages read as permanently empty with their primary buttons permanently disabled. A signed-in user who signs in with a password never reaches the application: the sign-in succeeds, but the session context is never refreshed, so the application keeps rendering the sign-in page over the user's own valid session. The error the API throws carries no status, so the two status-dependent branches on the sign-in page are unreachable and the user sees raw server strings instead of the designed messages.

The design system is largely sound, but three of the four evidence chips fall below the contrast threshold for body text in the light theme, and the low-emphasis text token falls below it on the secondary surface in both themes. The mobile layout regression the project's own guidance warns about has not returned: the stylesheet now carries a consolidated narrow-screen block at its end whose rule wins the cascade, so the sidebar is correctly hidden below the breakpoint. The heaviest client dependency is in the initial bundle rather than in the chunk that needs it, and the application polls for announcement counts twice on a timer while also holding an event stream that already delivers them. The upload control cannot be reached from the keyboard, the settings page offers a password change that cannot be submitted and a two-factor row that describes nothing the application can do, and a transient server failure is presented to the user as "not signed in".

## Baseline

The cohort context provides a selected cohort and a setter, and three components consume it — the assignments page, the announcements page, and the cohort picker. The provider that supplies it is defined and never mounted. Because the context carries a default value rather than requiring a provider, the failure is invisible: the selected cohort is always null, the pages' data fetches never run because they return early on a null selection, the "new assignment" and "new announcement" buttons are disabled by a null selection, and the eyebrow label resolves to nothing.

The sign-in page calls the authentication endpoint directly and navigates on success, but never refreshes the session context. The application's root renders the sign-in page whenever the context holds no user, and the context is populated only at mount and by the development persona switch. In production, therefore, a successful sign-in leaves the sign-in page on screen.

The API client's error helper throws a plain error carrying only a message. The sign-in page branches on a status that the thrown error does not have, so its "invalid email or password" and "that email already exists" messages never appear; the user sees the server's own lowercase strings.

Every source chip in a chat answer renders as "direct quote", because the attribute that distinguishes a quote from a paraphrase is never stored and never selected. The client already reads it defensively and the shared type does not declare it. The practice page's "recent attempts" list does show the question text — that item from the previous QA report is closed — but the shared type omits the field, so the client reaches it through a cast.

A forbidden state is declared in the application root, cleared on every route change, never set, and read in a branch that therefore never runs.

The accent token used for the paraphrase evidence chip's text is not the failing one — the accent measures 7.50 to 1 in the light theme and 5.83 to 1 in the dark theme, comfortably above the threshold. The failing tokens are the amber one the paraphrase chip actually uses, the warning token the secondary chip uses, and the synthesis colour; in the light theme they measure 2.92 to 1, 4.08 to 1, and 4.44 to 1 against their own chip backgrounds. The low-emphasis text token measures 4.32 to 1 against the light theme's secondary surface and 3.98 to 1 against the dark theme's. The direct chip, at 4.64 to 1, passes.

The mobile layout regression has not returned. The base rule that shows the sidebar still comes after the base rule that hides it, but the stylesheet now ends with a consolidated narrow-screen block whose rule hides both the sidebar and the intelligence panel, and a later rule of equal specificity wins the cascade. The regression is recorded here as a thing to keep fixed rather than one that is currently broken.

The upload panel's drop zone is a plain container with mouse handlers and no keyboard equivalent, so a keyboard user cannot start an upload from it. The settings page's password section collects a current password and a new password into component state that no control ever reads, and the two-factor row beside it describes an action the application does not perform.

The session context treats every failure of the session lookup as "not signed in", so a server error or a dropped connection returns the user to the sign-in form as though they had signed out.

The document viewer — and with it the heaviest client dependency — is imported statically and therefore sits in the initial bundle. The announcement count is polled on a timer from two components while an event stream that already delivers the same count is open. On the server, the authentication routes resolve each of a user's cohorts with a separate query, so the number of queries grows with the number of cohorts on every sign-in, sign-up, and session lookup.

## Goals

- [ ] **G-1** — The pages that depend on the cohort context work, the sign-in flow lands the user in the application, and the API's failures reach the interface as the messages the interface was written for.
- [ ] **G-2** — The dead code and the unreachable branches are gone, and the source attribution carries the distinction the chip was designed for.
- [ ] **G-3** — Every token the interface renders as text meets the contrast threshold in both themes, the controls are reachable from the keyboard, and the interface offers no control that cannot be completed.
- [ ] **G-4** — The heaviest dependency is loaded only where it is needed, the redundant polling stops, and the session lookup does not issue a query per cohort.
- [ ] **G-5** — A transient server failure is reported as a failure and does not return the user to the sign-in form.

## Non-Goals

- Authorization and data isolation — F1.
- Rate limiting, response headers, cross-site rejection, and URL safety — F2.
- Reliability, observability, and deployment — F3.
- A full accessibility audit of every page and every interaction — this feature fixes the defects the evidence pass found and adds the checks that keep them fixed.
- Rewriting the design system, changing the visual language, or restyling the interface.
- Server-side pagination for the list endpoints, which is a data-volume concern rather than a frontend one.
- Internationalisation, translation, and right-to-left layout.
- Offline support, service workers, and native application packaging.
- Performance work on the server's query patterns beyond the session lookup named in the goals.

## Glossary

| Term | Definition |
| --- | --- |
| Cohort context | The client-side context that holds which cohort the teacher is currently working in, and a setter to change it. |
| Session refresh | The client asking the server who the signed-in user is and updating the shared session state with the answer. |
| Source attribution | The record describing where an answer's content came from — the resource, the chunk, the location within it, and whether it was quoted or paraphrased. |
| Evidence chip | The small labelled marker next to a source attribution that tells the reader how the material was used. |
| Lazy chunk | A part of the client bundle that is fetched only when the route that needs it is first opened. |
| Breakpoint | The viewport width at which the layout changes between the narrow, the medium, and the wide arrangements. |

## User Stories

### S-1: The teacher pages work (P-1)

**As a** teacher, **I want** the assignments page and the announcements page to show my cohort's content, **so that** I can assign work and post announcements.

**Acceptance Criteria:**

#### AC-1.1: The cohort context is available to the pages that need it
```gherkin
Scenario: The cohort context reaches the teacher pages
  Given a signed-in teacher who belongs to a cohort
  When the teacher opens the assignments page
  Then a cohort is selected
  And the assignment list for that cohort is shown
```
#### AC-1.2: The announcements page shows its cohort's content
```gherkin
Scenario: The announcements page loads
  Given a signed-in teacher who belongs to a cohort
  When the teacher opens the announcements page
  Then the announcement list for that cohort is shown
```
#### AC-1.3: The primary action becomes available
```gherkin
Scenario: The new-assignment action is available
  Given a signed-in teacher with a selected cohort
  When the teacher views the assignments page
  Then the new-assignment action is enabled
```
#### AC-1.4: The teacher can change the cohort
```gherkin
Scenario: Choosing another cohort reloads the content
  Given a signed-in teacher who belongs to two cohorts
  When the teacher selects the second cohort
  Then the content shown is the second cohort's
```
#### AC-1.5: The page names the selected cohort
```gherkin
Scenario: The page names the cohort
  Given a signed-in teacher with a selected cohort
  When the teacher views the assignments page
  Then the page names the selected cohort
```

### S-2: Signing in lands the user in the application (P-1)

**As a** signed-out user, **I want** signing in to take me to the application, **so that** I am not left staring at the sign-in form after a successful sign-in.

**Acceptance Criteria:**

#### AC-2.1: A successful sign-in enters the application
```gherkin
Scenario: Sign-in lands on the application
  Given a user with valid credentials
  When the user signs in
  Then the application shell is shown
  And the sign-in form is no longer shown
```
#### AC-2.2: A successful sign-up enters the application
```gherkin
Scenario: Sign-up lands on the application
  Given a user who creates an account
  When the account is created
  Then the application shell is shown
```
#### AC-2.3: The application shows the signed-in user's own details
```gherkin
Scenario: The shell shows the signed-in user
  Given a user who has just signed in
  When the application shell renders
  Then it shows that user's name and role
```
#### AC-2.4: The route the user lands on suits their role
```gherkin
Scenario: A teacher lands on the teacher surface
  Given a user whose role is teacher
  When the user signs in
  Then the teacher surface is shown
```

### S-3: The interface says what happened (P-1)

**As a** signed-out user, **I want** a failed sign-in to tell me in words what I got wrong, **so that** I know whether to fix my password or to create an account.

**Acceptance Criteria:**

#### AC-3.1: The wrong password reads as a wrong password
```gherkin
Scenario: A wrong password shows the designed message
  Given a user who enters an incorrect password
  When the sign-in fails
  Then the interface shows the message written for invalid credentials
  And it does not show the server's raw error string
```
#### AC-3.2: A duplicate account reads as a duplicate account
```gherkin
Scenario: A duplicate email shows the designed message
  Given a user who signs up with an address that already has an account
  When the sign-up fails
  Then the interface shows the message written for an existing account
  And it does not show the server's raw error string
```
#### AC-3.3: The failure keeps its status for other callers
```gherkin
Scenario: The thrown failure carries the status
  Given a request that fails
  When the client raises the failure
  Then the failure carries the response's status code
```
#### AC-3.4: An unexpected failure still reads sensibly
```gherkin
Scenario: A network failure shows a readable message
  Given a request that fails without a server response
  When the client raises the failure
  Then the message is readable and does not name an internal detail
```

### S-4: The dead paths are gone (P-2)

**As a** maintainer, **I want** the unused code and unreachable branches removed, **so that** the next change is not made against a codebase with two of every idea.

**Acceptance Criteria:**

#### AC-4.1: The unused composer is gone
```gherkin
Scenario: The superseded composer no longer exists
  Given the client source
  When it is searched for the superseded composer
  Then no file declares it
```
#### AC-4.2: The unreachable branch is gone
```gherkin
Scenario: The never-set forbidden state no longer exists
  Given the application root
  When it is searched for the forbidden state
  Then no branch reads a state that is never set
```
#### AC-4.3: The empty server directory is gone
```gherkin
Scenario: The empty server directory no longer exists
  Given the server source tree
  When its directories are listed
  Then no empty directory remains that the project guidance describes
```
#### AC-4.4: The unused dependency is gone
```gherkin
Scenario: The unused runtime dependency is removed
  Given the package manifest
  When its dependencies are inspected
  Then no dependency is listed that nothing in the source imports
```
#### AC-4.5: The source attribution carries the distinction the chip was designed for
```gherkin
Scenario: The source record distinguishes a quote from a paraphrase
  Given an answer whose material was paraphrased
  When the answer's sources are read
  Then the record states that the material was paraphrased
```
#### AC-4.6: The existing sources keep working
```gherkin
Scenario: An older record still renders
  Given a source record stored before the distinction existed
  When it is rendered
  Then the chip falls back to its default appearance
```

### S-5: The interface can be read and reached (P-1)

**As a** user who relies on assistive technology or on their own eyesight, **I want** the interface's text to be legible and its controls to be reachable, **so that** I can use the application.

**Acceptance Criteria:**

#### AC-5.1: The evidence chip's text meets the contrast threshold
```gherkin
Scenario: The paraphrase chip's text is legible
  Given the paraphrase evidence chip in the light theme
  When its text colour is measured against its background
  Then the ratio is at least 4.5 to 1
```
#### AC-5.2: Every evidence chip's text meets the contrast threshold
```gherkin
Scenario: The secondary and synthesis chips are legible
  Given the secondary and synthesis evidence chips in the light theme
  When each chip's text colour is measured against its background
  Then each ratio is at least 4.5 to 1
```
#### AC-5.3: The low-emphasis text token meets the contrast threshold
```gherkin
Scenario: The tertiary text token is legible
  Given the low-emphasis text token
  When it is measured against the secondary surface in both themes
  Then each ratio is at least 4.5 to 1
```
#### AC-5.4: The tab set is operable from the keyboard
```gherkin
Scenario: The tab set moves between tabs with the arrow keys
  Given a tab set with the keyboard focused
  When the user presses the right arrow
  Then the next tab becomes selected and focused
```
#### AC-5.5: The focus indicator stays visible
```gherkin
Scenario: A focused control shows a visible indicator
  Given a control focused from the keyboard
  When it is inspected
  Then a visible focus indicator is present
```
#### AC-5.6: The upload control can be reached from the keyboard
```gherkin
Scenario: The upload drop zone is reachable
  Given the upload panel with the drop zone
  When the user moves through it with the keyboard
  Then the drop zone receives focus and can be activated
```
#### AC-5.7: The settings page offers no control that cannot be completed
```gherkin
Scenario: The password change can be submitted
  Given the settings page's password section
  When the user enters a current and a new password
  Then the change can be submitted
```
#### AC-5.8: The settings page offers no control that does nothing
```gherkin
Scenario: The two-factor row is gone or functional
  Given the settings page
  When it is inspected
  Then it carries no row that describes an action the application cannot perform
```

**Independent Test:** Sign in as a teacher, open the assignments and announcements pages and confirm both show content; sign out, sign in with a password, confirm the application loads; submit a wrong password and read the message; measure the paraphrase chip's contrast against its background in the light theme; move through the upload panel and the settings page with the keyboard alone.

### S-6: The application loads less (P-2)

**As a** user on a slow connection, **I want** the application to download only what the current view needs, **so that** the first page appears sooner.

**Acceptance Criteria:**

#### AC-6.1: The heavy viewer is not in the initial bundle
```gherkin
Scenario: The initial bundle excludes the viewer dependency
  Given the built client
  When the initial chunk is inspected
  Then it does not contain the document viewer library
```
#### AC-6.2: The viewer still loads when it is needed
```gherkin
Scenario: The viewer loads on demand
  Given a user opening a document resource
  When the resource view renders
  Then the viewer loads and displays the document
```
#### AC-6.3: The announcement count is not polled twice
```gherkin
Scenario: The announcement count is requested by one mechanism
  Given a signed-in user with the notification stream open
  When the application is idle
  Then the announcement count is not requested on a timer in two places at once
```
#### AC-6.4: The session lookup does not query per cohort
```gherkin
Scenario: The session lookup issues a bounded number of queries
  Given a user who belongs to three cohorts
  When the session is looked up
  Then the number of queries does not grow with the number of cohorts
```

**Independent Test:** Sign in as a teacher, open the assignments and announcements pages and confirm both show content, sign out and sign in with a password and confirm the application loads, submit a wrong password and read the message, then measure the contrast of the paraphrase chip and check the sidebar's visibility at a narrow viewport.

### S-7: The client's fixes are covered by tests (P-2)

**As a** maintainer, **I want** the client's fixes covered by a test suite that runs with the repository's own checks, **so that** reverting any of them fails the build rather than passing unnoticed.

**Acceptance Criteria:**

#### AC-7.1: The client suite runs with the repository's checks
```gherkin
Scenario: The client suite runs in the test command
  Given the repository's test command
  When it runs
  Then the client suite runs as part of it
```
#### AC-7.2: A reverted cohort provider fails the suite
```gherkin
Scenario: Reverting the cohort provider fails the suite
  Given the client suite passing
  When the cohort provider is unmounted again
  Then the suite fails
```
#### AC-7.3: A reverted session refresh fails the suite
```gherkin
Scenario: Reverting the session refresh fails the suite
  Given the client suite passing
  When the session refresh after sign-in is removed again
  Then the suite fails
```
#### AC-7.4: A reverted status-carrying failure fails the suite
```gherkin
Scenario: Reverting the status-carrying failure fails the suite
  Given the client suite passing
  When the raised failure stops carrying the status again
  Then the suite fails
```
#### AC-7.5: A reverted source-attribution kind fails the suite
```gherkin
Scenario: Reverting the source-attribution kind fails the suite
  Given the client suite passing
  When the source attribution stops recording the kind again
  Then the suite fails
```
#### AC-7.6: A reverted dead-code removal fails the suite
```gherkin
Scenario: Reverting the dead-code removal fails the suite
  Given the client suite passing
  When the dead code is restored
  Then the suite fails
```
#### AC-7.7: A reverted contrast correction fails the suite
```gherkin
Scenario: Reverting the contrast correction fails the suite
  Given the client suite passing
  When the accent token returns to its former value
  Then the suite fails
```
#### AC-7.8: A reverted contrast correction fails the suite
```gherkin
Scenario: Reverting the contrast correction fails the suite
  Given the client suite passing
  When the failing text tokens return to their former values
  Then the suite fails
```
#### AC-7.9: A reverted keyboard-operable tab set fails the suite
```gherkin
Scenario: Reverting the tab keyboard handling fails the suite
  Given the client suite passing
  When the arrow-key handling is removed again
  Then the suite fails
```
#### AC-7.10: A reverted lazy boundary fails the suite
```gherkin
Scenario: Reverting the lazy boundary fails the suite
  Given the client suite passing
  When the resource viewer returns to a static import
  Then the suite fails
```
#### AC-7.11: A reverted single-count source fails the suite
```gherkin
Scenario: Reverting the single-count source fails the suite
  Given the client suite passing
  When the second announcement-count timer returns
  Then the suite fails
```

### S-8: A server failure is not mistaken for a sign-out (P-1)

**As a** signed-in user, **I want** a server failure to be reported as a failure, **so that** a brief outage does not sign me out and lose my place.

**Acceptance Criteria:**

#### AC-8.1: A failed session lookup does not clear the signed-in user
```gherkin
Scenario: A server failure keeps the session
  Given a signed-in user
  When the session lookup fails
  Then the application still shows the signed-in user
```
#### AC-8.2: A response saying the caller is not signed in does clear it
```gherkin
Scenario: An unauthorized response clears the session
  Given a signed-in user
  When the session lookup answers that the caller is not signed in
  Then the application shows the sign-in form
```
#### AC-8.3: The failure is shown to the user
```gherkin
Scenario: The failure reaches the user
  Given a signed-in user
  When the session lookup fails
  Then the application reports that the session could not be confirmed
```

**Independent Test:** Sign in, then make the server's session endpoint fail, and observe that the application stays signed in and reports the failure rather than returning the sign-in form.

## Assumptions

| ID | Assumption | Rationale | Status |
| --- | --- | --- | --- |
| ASM-1 | The cohort context's provider is mounted inside the session provider, because it reads the session to learn which cohorts the user belongs to. | The provider calls the session hook, so it must descend from the session provider or the hook has no context to read. | confirmed |
| ASM-2 | The session refresh after sign-in is a call the client already makes at start, so the sign-in page only has to make it again after a successful authentication. | The session context already exposes a refresh, and the development persona path already calls it after establishing a session. | confirmed |
| ASM-3 | The status the interface branches on is the response's status code, carried on the raised failure rather than in its message. | The server already sends the correct status codes and a message; the client's helper discards the status. | confirmed |
| ASM-4 | The source attribution's quote-versus-paraphrase distinction is a new column, added by migration and defaulted for existing rows. | The table has no such column today, and the client already reads it defensively, so an absent value falls back to the existing appearance. | confirmed |
| ASM-5 | The focus trap logic is consolidated into the existing standalone hook rather than duplicated. | The modal duplicates a hook that exists in the codebase and is used nowhere. | confirmed |
| ASM-6 | The document viewer is moved behind a lazy boundary at the component that renders a resource, not at the route. | The viewer is reached from more than one route, and the route boundary alone would still load it eagerly on the resource route. | confirmed |
| ASM-7 | The redundant announcement polling is removed in favour of the event stream, with the timer kept only as a fallback when the stream is not connected. | The event stream already delivers the announcement events that trigger the refresh. | confirmed |
| ASM-8 | The session lookup's per-cohort queries are replaced by one query that joins the cohort and its membership. | The same information is needed in one round trip; the output shape does not change. | confirmed |
| ASM-9 | The paragraph-level colour the practice page uses for a token that does not exist is corrected to a token that does. | The page already reads as correct because the colour falls back to the inherited value, but the intention is not expressed. | confirmed |
| ASM-10 | The failing text tokens are darkened in place rather than replaced, and the accent token is left alone because it already meets the threshold. | Measurement shows the accent at 7.50 to 1 in the light theme and 5.83 to 1 in the dark theme. The failing tokens are the amber one the paraphrase chip uses, the warning token the secondary chip uses, the synthesis colour, and the low-emphasis text token. | confirmed |
| ASM-11 | The upload drop zone becomes a real control rather than a keyboard-accessible imitation of one. | A focusable element that responds to the keyboard is the pattern the interface's other controls follow; the drop zone currently responds only to a pointer. | confirmed |
| ASM-12 | The settings page's password section either gains a working submission path or is removed, and the two-factor row is removed. | A control that collects input and cannot submit it, and a row that describes an action the application does not perform, are both worse than their absence: the first collects a password the user believes was changed and the second promises a protection that is not there. | confirmed |
| ASM-13 | A session lookup that fails for any reason other than "not signed in" leaves the signed-in user in place and surfaces the failure. | The server's unauthorized response is the only signal that the session is genuinely gone; every other failure is transient and the user's session is still valid on the server. | confirmed |

## Open Questions

| ID | Question | Answer | Status |
| --- | --- | --- | --- |
| OQ-1 | Should the evidence chip keep its current accent colour, darkened until it meets the text threshold, or should the chip use a different existing token that already meets it? | The premise was wrong: the accent token the plan named already meets the threshold in both themes, and it is not the token the paraphrase chip renders with. The chips that actually fail use the amber accent, the warning token, and the synthesis colour, and those are darkened in place. Their names and their other uses stay unchanged, so the palette stays coherent. | answered |
| OQ-2 | Should the event stream be the only source of the announcement count, with the timer removed entirely? | The timer stays but runs only while the stream is not connected. Removing it entirely would leave the count permanently stale whenever the stream is down — the exact condition in which a fallback is most valuable. | answered |
| OQ-3 | Should the client tests be added as a new suite, or should the existing server-side suite grow a set of client tests? | A new suite. The existing suite runs compiled server output under the server's test configuration; the client has its own bundler and type configuration, and mixing them would make the runner configuration ambiguous. | answered |
| OQ-4 | Should the settings page's password change be completed or removed? | It is removed. The application has no password-change endpoint, and adding one is an authentication feature outside this feature's scope. Leaving a control that cannot be completed is the defect. | answered |

## References

- TrustCal production readiness audit — `.artifacts/research/production-readiness-audit.md`
- TrustCal frontend QA report after the redesign — `.qa/REPORT-AFTER.md`
- TrustCal project guidance — `PUKU.md`
