---
name: f4-frontend-correctness-a11y-performance
spec: .artifacts/specs/production-readiness/f4-frontend-correctness-a11y-performance/spec.md
status: ready
---

# Design: Frontend Correctness, Accessibility, and Performance

## Architecture Overview

Five client fixes, one server fix, one migration, and one new test suite.

The client fixes share a single theme: the client has duplicated knowledge that the server already holds, and where the duplication diverged, the interface broke. The cohort context is mounted but never provided. The session is established but never read back. The failure's status is thrown away. The source attribution's kind is stored nowhere. The dead composer and the unreachable forbidden branch are leftovers from the redesign.

The accessibility fix touches the token layer, not the component layer, because the failing contrast comes from tokens used as text.

The performance fix moves the document viewer behind a lazy boundary, removes one of two duplicate pollers, and replaces a per-cohort query loop with one join on the server.

```mermaid
graph TD
  APP[App root] --> SP[SessionProvider]
  SP --> CP[CohortProvider<br/>new: mounted here]
  CP --> AI[AppInner]
  SP --> AI
  AI --> TABS[Route tree]
  TABS --> RV[ResourceViewer<br/>lazy]
  RV --> PDF[PDF viewer]
  SIGNIN[SignInPage] -->|calls refresh| SP
  API[api client] -->|throws with status| SIGNIN
```

## Components

### Cohort provider mounting
- **Purpose:** Makes the cohort context available to the pages and the picker that consume it.
- **Location:** `client/src/App.tsx`
- **Interfaces:** the provider element placed between the session provider and the application body.
- **Depends on:** none
- **Reuses:** the existing provider implementation, which already reads the session and auto-selects the user's first cohort.

### Session refresh after authentication
- **Purpose:** A successful sign-in or sign-up leaves the client in the application rather than on the sign-in form.
- **Location:** `client/src/pages/SignInPage.tsx`
- **Interfaces:** the session context's existing refresh, called after a successful authentication, before the role-based navigation.
- **Depends on:** none
- **Reuses:** the refresh the development persona path already calls.

### Status-carrying client failure
- **Purpose:** The raised failure carries the response's status so the interface can branch on it.
- **Location:** `client/src/lib/api.ts`
- **Interfaces:** `ApiError` — a failure carrying the status code and the response body alongside the message; the request helper raises it.
- **Depends on:** none
- **Reuses:** the existing message text, which is unchanged.

### Source attribution kind
- **Purpose:** The evidence chip can distinguish a quote from a paraphrase.
- **Location:** `db/migrations/017_source_kind.sql`, `server/chat/repository.ts`, `shared/types.ts`
- **Interfaces:** a new column on the source-attribution table, defaulted; the shared attribution type gains the optional field; the write path records the kind and the read path returns it.
- **Depends on:** none
- **Reuses:** the client's existing defensive read, which already falls back when the field is absent.

### Dead-code removal
- **Purpose:** One copy of each idea rather than two.
- **Location:** `client/src/components/chat/Composer.tsx`, `client/src/App.tsx`, `server/rag/`, `package.json`, `client/src/pages/practice/GeneralTab.tsx`
- **Interfaces:** none — the removal itself.
- **Depends on:** none
- **Reuses:** the surviving implementations.

### Contrast correction
- **Purpose:** Every token the interface renders as text meets the threshold for text in both themes.
- **Location:** `client/src/styles/global.css`
- **Interfaces:** the values of the amber accent, the warning token, the synthesis colour, and the low-emphasis text token, each darkened until its ratio against the surfaces it is used on meets the threshold.
- **Depends on:** none
- **Reuses:** the existing token names; the chips and the other uses keep their names and change only in value. The accent token is left alone because it already meets the threshold.

### Keyboard-operable tab set
- **Purpose:** The tab set moves between tabs with the arrow keys, as the tab pattern requires.
- **Location:** `client/src/components/ui/Tabs.tsx`
- **Interfaces:** the tab list's key handler and the per-tab focus management.
- **Depends on:** none
- **Reuses:** the existing roles and selected state.

### Keyboard-reachable upload control
- **Purpose:** The upload drop zone can be reached and activated from the keyboard.
- **Location:** `client/src/components/upload/UploadModal.tsx`
- **Interfaces:** the drop zone becomes a focusable control that responds to the keyboard and opens the file picker, carrying an accessible name.
- **Depends on:** none
- **Reuses:** the existing file picker input and the existing click handler.

### Settings control correction
- **Purpose:** The settings page offers no control that cannot be completed and no row that describes an action the application cannot perform.
- **Location:** `client/src/pages/SettingsPage.tsx`
- **Interfaces:** the password section and the two-factor row are removed; the page's remaining controls are unaffected.
- **Depends on:** none
- **Reuses:** the surrounding row and card primitives.

### Session failure distinction
- **Purpose:** A transient server failure is reported as a failure rather than presented as a sign-out.
- **Location:** `client/src/context/SessionContext.tsx`
- **Interfaces:** the refresh distinguishes an unauthorized response from any other failure; only the unauthorized response clears the user, and every failure surfaces a message.
- **Depends on:** Status-carrying client failure
- **Reuses:** the status the raised failure carries.

### Focus-trap consolidation
- **Purpose:** One implementation of the focus trap rather than two.
- **Location:** `client/src/components/ui/Modal.tsx`, `client/src/components/ui/useFocusTrap.ts`
- **Interfaces:** the existing hook, used by the modal.
- **Depends on:** none
- **Reuses:** the hook already in the codebase.

### Lazy document viewer
- **Purpose:** The document viewer library is fetched only when a resource is opened.
- **Location:** `client/src/components/viewer/ResourceViewer.tsx`
- **Interfaces:** the resource viewer loaded through a lazy boundary, with the loading state the route already has.
- **Depends on:** none
- **Reuses:** the lazy boundary pattern already used for the administrative page.

### Single announcement-count source
- **Purpose:** The count is not requested on a timer from two components at once.
- **Location:** `client/src/components/sidebar/Sidebar.tsx`, `client/src/components/common/Bell.tsx`
- **Interfaces:** the shared notification context, carrying the count and the stream's connection state; the timer runs only while the stream is not connected.
- **Depends on:** none
- **Reuses:** the existing event stream and the event handler that already triggers a refresh.

### Bounded session lookup
- **Purpose:** The number of queries does not grow with the number of cohorts.
- **Location:** `server/routes/auth.ts`, `server/cohorts/repository.ts`
- **Interfaces:** a repository function returning the user's cohorts with their membership roles in one query; the three authentication routes use it.
- **Depends on:** none
- **Reuses:** the existing per-cohort role shape, which the returned rows preserve.

### Client test suite
- **Purpose:** The client fixes are covered by tests that fail when the fixes are reverted.
- **Location:** `tests/client/`, `package.json`
- **Interfaces:** a script that runs the client tests; the tests exercise the client's pure logic and the components' rendered output.
- **Depends on:** none
- **Reuses:** the existing test runner and its assertions; the client's own type configuration.

## Interfaces

| Operation | Errors | Between |
| --------- | ------ | -------- |
| `ApiError(status, message, body)` | carries the status | Status-carrying client failure and every caller that branches on the status |
| `getCohortsWithRolesForUser(userId)` | none | Bounded session lookup and the authentication routes |
| the source-attribution kind field | absent for records stored before the column existed | Source attribution kind and the evidence chip |

## Data Model

One new column on the source-attribution table, recording whether the attributed material was quoted or paraphrased. The column is added by a migration that is safe to re-run and defaults for existing rows, so the client falls back to its current appearance for older records and no existing row changes meaning.

## Endpoints

No endpoint changes. The session lookup keeps its response shape; only the number of queries behind it changes.

## Decisions

| Decision | Choice | Rejected | Source |
| -------- | ------ | -------- | ------ |
| Where the cohort provider is mounted | Between the session provider and the application body | Above the session provider — the provider reads the session to learn which cohorts the user belongs to, so it must descend from it | the provider calls the session hook |
| How the sign-in page enters the application | Call the session context's refresh after a successful authentication, before navigating | Navigating by hash alone — the application's root renders the sign-in form whenever the context holds no user, and only the refresh populates it | the application root's branch on the session user |
| How the failure carries its status | A dedicated failure type carrying the status and the body | Parsing the message — the server's messages are written for humans and are not a stable contract | the client's helper already reads the response's status and discards it |
| How the source attribution's kind is stored | A new column, defaulted, written by the answer path | Deriving it at render time from the excerpt's shape — the distinction is a property of how the answer used the material, not of the text | the client's chip already reads a field that nothing populates |
| Where the new column is added | A new migration file, applied in numeric order | Editing the initial migration — the initial migration has already run against existing databases | the migration runner applies files in numeric order and tracks what it has applied |
| Which client tests are written | Tests over the client's pure logic and the components' rendered output | Browser-driven tests — the project's browser harness exists but is a smoke check, not a regression suite | the project's existing browser harness is a smoke check |
| Where the client tests run | A separate script from the server suite | Inside the server suite — the two have different type and bundling configurations, and mixing them makes the runner configuration ambiguous | the server suite runs compiled output under the server's configuration |
| Which tokens are darkened | The tokens that actually fail — the amber accent, the warning token, the synthesis colour, and the low-emphasis text token | The accent token — measurement shows the accent at 7.50 to 1 in the light theme and 5.83 to 1 in the dark theme, so changing it would darken a passing token and shift unrelated surfaces | the paraphrase chip's text colour is defined by the amber accent through a named alias, not by the accent |
| Where the tab keyboard handling lives | In the tab list, with the per-tab focus moved to follow the selection | A general keyboard handler for every composite — only the tab set needs the arrow pattern | the tab set already carries the tab roles and selected state |
| How the focus trap is consolidated | The modal uses the existing hook | Keeping both copies — the hook exists and is used nowhere, which is exactly the duplication this feature removes | the modal duplicates the hook's logic inline |
| Where the lazy boundary sits | On the resource viewer component | On the route — the viewer is reached from more than one route, and a route boundary alone still loads it eagerly | the resource viewer is imported statically by the component that renders a resource |
| How the announcement count is kept fresh | The event stream, with the timer running only while the stream is not connected | The timer only — it is the fallback that matters when the stream is down | the event stream already delivers the announcement events |
| How the session lookup is bounded | One query joining the cohort and its membership | A cached lookup — the roles change rarely but the cache's invalidation is another thing to get wrong | the three authentication routes each loop over the user's cohorts |
| Whether the empty server directory and the unused dependency are removed | Both | Keeping them — the directory is described by the project guidance as holding logic that lives elsewhere, and the dependency is imported by nothing | the project's own guidance describes a directory that does not exist |
| How the upload drop zone becomes keyboard-reachable | It becomes a focusable control that opens the file picker when activated | A separate hidden button beside it — the drop zone is the thing the user aims at, and a second control elsewhere is not what they aimed at | the drop zone responds to a click that opens the file picker |
| What becomes of the settings page's password section | It is removed | Completing it — that means adding a password-change endpoint, which is an authentication feature outside this feature's scope | the section collects two passwords that no control reads, and the application has no password-change endpoint |
| What becomes of the settings page's two-factor row | It is removed | Leaving it as a static note — the row describes a protection that does not exist, which reads as a claim the application does not make | the row is a static informational line |
| How a failed session lookup is classified | Only an unauthorized response clears the signed-in user; every other failure keeps the session and surfaces a message | Clearing the user on any failure — the current behaviour, which turns a transient outage into a sign-out | the session refresh catches every error and sets the user to null |

## Risks & Concerns

| Concern | Impact | Mitigation |
| -------- | ------ | ---------- |
| Mounting the cohort provider makes the teacher pages start issuing requests they never issued before | A request the pages have never made may fail, or may return data the pages' rendering has never handled | The provider already auto-selects the first cohort and the pages already contain the fetch path, so the code path exists; the change is that it now runs |
| Refreshing the session after sign-in exercises the whole application route tree for the first time in production mode | Latent faults in routes that previously never ran in production become visible | The change is a defect fix and the faults it exposes are real; the test suite and the browser harness cover the route tree |
| Carrying the status on the raised failure changes what every caller receives | A caller that relied on the failure being a plain error still receives an error, now with an extra field | The failure extends the error type rather than replacing it, so the message and the prototype chain are unchanged |
| Darkening the failing tokens changes several surfaces at once | The evidence chips and the low-emphasis text shift | The change is a small number of token values; the browser harness captures per-viewport screenshots for comparison |
| Keeping the session on a failed lookup leaves a stale session on screen when the session really has expired | The user sees the application until the next request fails | The failure message tells the user the session could not be confirmed, and the next failed request surfaces the same message |
| Making the drop zone a control changes how it is announced | A screen reader announces a button where there was a plain container | The control carries an accessible name that says what it does |
| The lazy viewer introduces a loading state the route did not have | A brief placeholder where the viewer used to render synchronously | The route already has a loading pattern, and the placeholder matches it |
| The bounded session lookup changes the shape of the rows the route consumes | The three authentication routes read the returned rows | The repository function returns the same fields the loop assembled, so the routes' output does not change |
| Removing the timer entirely, were it done, would leave the count stale | The bell would show a stale count whenever the stream is down | The timer is kept and runs only while the stream is disconnected |
