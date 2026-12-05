---
name: f1-authorization-fixes
spec: .artifacts/specs/production-readiness/f1-authorization-fixes/spec.md
design: .artifacts/specs/production-readiness/f1-authorization-fixes/design.md
status: ready
---

# Tasks: Authorization and Data Isolation

## Scope

This breakdown covers the authorization and data-isolation work for the TrustCal production-readiness programme's first feature: restricting profile writes to an allowlist, gating the administrative endpoints, enforcing conversation and resource ownership across the chat and chat-stream routes and the retrieval query, returning the signed-in user's own profile, bounding a teacher's authority over a student to their own cohorts across the private-note, assignment-target, and at-risk alert paths, requiring a session on the runtime status endpoint, replacing the re-implemented authorization tests with tests that exercise the shipped authorization module, adding the automated checks that run those tests and the typecheck, and landing the completed frontend redesign as a series of reviewable commits. It excludes rate limiting, security headers, cross-site request forgery protection, server-side request forgery protection, reliability, observability, deployment, and every other frontend concern beyond the profile and session behavior touched here; those belong to the remaining features of the programme.

**Runner:** `npm run typecheck && npm test`

## Task List

### [x] T-1: Commit the frontend redesign as a reviewable series
- **Slice:** S-6 — The frontend redesign is in version control as reviewable commits
- **Description:** Split the working tree's 156 changed and 46 untracked files into coherent commits — the design-system primitive library and its stylesheet, the token and stylesheet consolidation, the decomposed practice surface, the chat and layout component extraction, the remaining page and component adjustments, the client-side additions that have no server counterpart — and exclude local-only artifacts, generated output, and anything holding a secret. Each commit stands on its own and leaves the tree green.
- **Builds:** Redesign commit series
- **Depends on:** none
- **Covers:** AC-6.1, AC-6.2, AC-6.3
- **Test:** `git log --oneline <base>..HEAD` — the branch's commits are listed in order and each names one cohesive part of the redesign
- **Test:** `git diff --name-only <base>..HEAD` — no local-only artifact, generated output, or secret-bearing file appears in any commit
- **Test:** `npm run typecheck && npm test` at the branch tip — both pass
- **Gate:** `npm run typecheck && npm test` at the branch tip
- **Done when:** the branch carries the redesign as a sequence of coherent commits, each passing the typecheck and the test suite, and no local artifact or secret among them.

### [x] T-2: Restrict profile writes to an allowlist
- **Slice:** S-1 — A user's own account changes only what they are entitled to change
- **Description:** Build the profile update's column list from a fixed map of user-editable fields rather than from the keys of the submitted object, so the account role, the account email, the account identifier, and the stored credentials cannot be written through a profile update. Keep the practicing-area validation and its client-error mapping.
- **Builds:** Profile field allowlist
- **Depends on:** T-1
- **Covers:** AC-1.1, AC-1.2, AC-1.3, AC-1.4, AC-1.5, AC-1.6
- **Test:** `tests/authorization.profile.test.ts` — a profile update carrying the account role leaves the role unchanged
- **Test:** `tests/authorization.profile.test.ts` — a profile update setting the display name applies the new display name
- **Test:** `tests/authorization.profile.test.ts` — a profile update carrying another user's identifier leaves that account unchanged
- **Test:** `tests/authorization.profile.test.ts` — a profile update carrying the password hash and salt leaves both unchanged
- **Test:** `tests/authorization.profile.test.ts` — a profile update carrying a different email leaves the account email unchanged
- **Test:** `tests/authorization.profile.test.ts` — a profile update setting an unsupported practicing area answers a client error naming the field
- **Gate:** a profile update carrying the account role, a foreign identifier, and credential fields leaves those columns unchanged while an entitled field in the same request is applied
- **Done when:** a profile update writes only the allowlisted columns and the practicing-area validation still answers a client error.

### [x] T-3: Return the signed-in user's own profile
- **Slice:** S-4 — The signed-in user's own profile is returned
- **Description:** Resolve the profile endpoint's subject from the caller's session rather than from the default account, so a signed-in user receives their own record and a caller with no session receives a client error.
- **Builds:** Profile subject resolution
- **Depends on:** T-2
- **Covers:** AC-4.1, AC-4.2
- **Test:** `tests/authorization.profile.test.ts` — the profile endpoint returns the caller's own identifier and display name
- **Test:** `tests/authorization.profile.test.ts` — the profile endpoint answers an unauthorized status for a caller with no session
- **Gate:** the profile endpoint returns the caller's own identifier and display name, and answers a client error when no caller is resolved
- **Done when:** the profile endpoint answers with the signed-in user's record.

### [x] T-4: Gate the administrative endpoints
- **Slice:** S-2 — Administrative endpoints are closed to non-administrators
- **Description:** Apply the administrator check once on the administrative router so every endpoint under it — the health snapshot, the user directory, the cohort directory, and the role change — refuses a signed-in non-administrator and a caller with no session, while an administrator continues to reach all of them.
- **Builds:** Administrative route gate
- **Depends on:** T-1
- **Covers:** AC-2.1, AC-2.2, AC-2.3, AC-2.4, AC-2.5
- **Test:** `tests/authorization.admin.test.ts` — the user directory refuses a signed-in student with a forbidden status
- **Test:** `tests/authorization.admin.test.ts` — the cohort directory refuses a signed-in student with a forbidden status
- **Test:** `tests/authorization.admin.test.ts` — the administrative health snapshot refuses a signed-in student with a forbidden status
- **Test:** `tests/authorization.admin.test.ts` — the user directory refuses a caller with no session with an unauthorized status
- **Test:** `tests/authorization.admin.test.ts` — an administrator receives the user directory with each user's role
- **Gate:** each administrative endpoint refuses a student and refuses an unsigned caller, and answers an administrator
- **Done when:** no endpoint under the administrative prefix is reachable without the administrator role.

### [x] T-5: Enforce conversation ownership across the chat routes
- **Slice:** S-3 — Conversations and their content belong to the person asking
- **Description:** Resolve a conversation to the caller before any read or write in the message, chat-resource, and streaming routes, so a conversation the caller does not own is answered with a not-found response rather than acted on.
- **Builds:** Ownership-scoped chat resolution
- **Depends on:** T-1
- **Covers:** AC-3.1, AC-3.2, AC-3.3, AC-3.6
- **Test:** `tests/authorization.chats.test.ts` — a non-owner receives a not-found response for another user's conversation messages
- **Test:** `tests/authorization.chats.test.ts` — a non-owner's message append leaves the conversation's messages unchanged
- **Test:** `tests/authorization.chats.test.ts` — an unknown conversation identifier receives the same not-found response
- **Test:** `tests/authorization.chats.test.ts` — the owner receives a not-found response for a foreign conversation and records their own message in their own conversation
- **Gate:** a second user's requests against a foreign conversation are answered with a not-found response and the conversation's contents are unchanged, while the owner continues to use it
- **Done when:** every route that accepts a conversation identifier resolves it through the caller.

### [x] T-6: Constrain retrieval to the caller's own resources
- **Slice:** S-3 — Conversations and their content belong to the person asking
- **Description:** Add the owner predicate to the chat-scoped retrieval query so returned chunks come only from resources the calling user owns, and thread the caller's identity from the chat service into that query.
- **Builds:** Owner-scoped retrieval
- **Depends on:** T-5
- **Covers:** AC-3.4, AC-3.5
- **Test:** `tests/authorization.chats.test.ts` — an answer requested against a foreign resource identifier contains no chunk from that resource
- **Test:** `tests/authorization.chats.test.ts` — retrieval over a conversation attached to a foreign resource returns no chunk from that resource
- **Gate:** an answer requested against a foreign resource identifier contains no chunk from that resource
- **Done when:** no chunk from a resource the caller does not own reaches an answer.

### [x] T-7: Add the HTTP-level authorization test seam
- **Slice:** S-5 — The shipped authorization behavior is covered by tests that would catch a regression
- **Description:** Add a harness that drives the assembled Express application over in-process HTTP requests, so the authorization tests exercise the shipped route and middleware code rather than copies of it. Replace the local copies of the role and ownership checks in the existing authorization test files with imports of the shipped module.
- **Builds:** Authorization test seam
- **Depends on:** T-2, T-3, T-4, T-5, T-6
- **Covers:** AC-5.1, AC-5.2
- **Test:** `tests/authorization.*.test.ts` — the authorization suite imports the shipped authorization module and declares no local copy of a role or ownership check
- **Test:** `tests/authorization.*.test.ts` — making the shipped authorization module permit every role fails the suite, and restoring it passes the suite
- **Gate:** making the shipped authorization module permissive fails the suite, and restoring it passes the suite
- **Done when:** no test file declares its own copy of a shipped authorization check.

### [x] T-8: Run the checks automatically on every change
- **Slice:** S-5 — The shipped authorization behavior is covered by tests that would catch a regression
- **Description:** Add the automated workflow that runs the typecheck and the test suite on every push and pull request to the main branch, and reports a failure when either fails.
- **Builds:** Continuous integration checks
- **Depends on:** T-7
- **Covers:** AC-5.3, AC-5.4
- **Test:** `.github/workflows/` — the workflow triggers on every push and pull request to the main branch
- **Test:** `.github/workflows/` — the workflow invokes the repository's own `typecheck` and `test` commands and fails the job when either fails
- **Gate:** the workflow file runs the repository's own typecheck and test commands
- **Done when:** a push to the main branch runs both commands and reports their result.

### [x] T-9: Bound a teacher's authority over a student to their own cohorts
- **Slice:** S-7 — A teacher's reach does not extend past their own cohorts
- **Description:** Check a caller-supplied student identifier against the cohorts the caller belongs to before a private note is written and before an assignment target is added, so neither write can reach a student in another cohort. Restrict the cohort's at-risk alert list to teachers and administrators, leaving the threshold configuration readable by any member. Require a session on the runtime status endpoint.
- **Builds:** Cohort-scoped student authority, Session requirement on the runtime status route
- **Depends on:** T-1
- **Covers:** AC-7.1, AC-7.2, AC-7.3, AC-7.4, AC-7.5, AC-7.6, AC-7.7, AC-7.8
- **Test:** `tests/authorization.cohortScope.test.ts` — a teacher writing a note about a student in another cohort is refused and no note about that student exists
- **Test:** `tests/authorization.cohortScope.test.ts` — a teacher writing a note about a student in their own cohort records the note
- **Test:** `tests/authorization.cohortScope.test.ts` — a teacher adding a student from another cohort to an assignment's targets is refused and the target list is unchanged
- **Test:** `tests/authorization.cohortScope.test.ts` — a teacher adding a student from their own cohort records the target
- **Test:** `tests/authorization.cohortScope.test.ts` — a student member of the cohort receives a forbidden status for the at-risk alert list
- **Test:** `tests/authorization.cohortScope.test.ts` — a teacher member of the cohort receives the at-risk alert list
- **Test:** `tests/authorization.cohortScope.test.ts` — the runtime status endpoint answers an unauthorized status for a caller with no session
- **Test:** `tests/authorization.cohortScope.test.ts` — the runtime status endpoint answers a signed-in user with the runtime's reachability
- **Gate:** a teacher's write about a student outside their cohorts is refused, the at-risk alert list refuses a student, and the runtime status endpoint refuses an unsigned caller
- **Done when:** no caller-supplied student identifier reaches past the cohort boundary.

## Commit Boundary Notes

- T-1 produces several commits by design — one per cohesive part of the redesign — and is the only task whose commit count exceeds one.
- T-2 through T-9 are one commit each.
- T-7 and T-8 belong to the same slice but are separate commits: the seam lands first so the workflow can run it.
- T-9 lands after T-1 so its tests have the HTTP-level seam's harness available; it precedes T-7's final pass so the new checks are covered by the seam.
