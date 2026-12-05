---
name: f1-authorization-fixes
sources:
  - none
user-facing: false
status: ready
created: 2026-10-29
branch: f1-authorization-fixes
---

# Feature: Authorization and Data Isolation

## Overview

TrustCal lets a signed-in user change their own account, keeps their study material private, and reserves administrative actions for administrators. Today all three of those promises are broken in ways a signed-in student can exploit: a profile update can grant that student administrator rights, the administrative endpoints that list every user and every cohort answer callers who are not administrators, and the chat service reads and writes conversations without checking that the conversation belongs to the person asking. This feature closes those gaps so that a signed-in user can only reach their own data, and only an administrator can reach anyone's.

The work also lands the completed frontend redesign, which currently exists only as an uncommitted working tree, so that the fixes in this feature sit on a reviewable base.

## Baseline

A signed-in student can set their own account role to administrator by including it in a profile update. Three administrative endpoints that list every user's email, name and role, and every cohort's membership, answer requests from callers who are not administrators and from callers with no session at all. The chat endpoints accept a conversation identifier belonging to another user, append a message to it, and return the resource content attached to it. The endpoint that returns the signed-in user's own profile returns a different, default user's profile instead.

The frontend redesign — a design-system primitive library, a decomposed practice surface, a token-based stylesheet, and twenty-two chat and layout components — is complete and verified by the project's own QA report, but exists only as an uncommitted working tree of 156 changed and 46 untracked files. The last commit is the one that introduced real authentication.

The project has no continuous integration, so the typecheck and the 472-case test suite are advisory only and nothing blocks a regression. The authorization tests in the suite re-implement the authorization logic rather than exercising the shipped authorization module, so they would pass unchanged against a permissive implementation.

Cohort membership is enforced on the routes that read a cohort, but three write and read paths accept a user identifier from the caller without checking that the named user is in a cohort the caller belongs to. A teacher can therefore write a private note about any student, target an individual assignment at any student, and read the list of at-risk students that names their classmates. The same router also serves a runtime status endpoint with no session at all.

## Goals

- [ ] **G-1** — A signed-in user can modify only the profile fields they are entitled to change, and cannot obtain administrator rights by any request they make.
- [ ] **G-2** — Every administrative endpoint answers only to an administrator, and every endpoint that lists users or cohorts is closed to non-administrators.
- [ ] **G-3** — A signed-in user can read and write only their own conversations, and the content the assistant returns is drawn only from resources that user owns.
- [ ] **G-4** — The endpoint that returns the signed-in user's profile returns that user's profile.
- [ ] **G-5** — The authorization behavior is covered by tests that exercise the shipped authorization module, and those tests fail when the module is made permissive.
- [ ] **G-6** — The frontend redesign is in version control as reviewable commits, and every commit in the repository passes the typecheck and the test suite automatically.
- [ ] **G-7** — A teacher's reach stops at their own cohorts: a private note, an assignment target, and the at-risk alert list are all bounded by cohort membership, and every endpoint on the user's own router requires a session.

## Non-Goals

- Rate limiting, request throttling, and abuse controls — a separate feature.
- Security headers, cross-site request forgery protection, and cookie hardening — a separate feature.
- Server-side request forgery protection for user-supplied URLs — a separate feature.
- Reliability, observability, and deployment — separate features.
- Frontend correctness, accessibility, and performance beyond the profile and session behavior this feature touches — a separate feature.
- Multi-tenant isolation between institutions — the cohort membership boundary is already enforced; a tenant boundary would be a data-model change.

## Glossary

| Term | Definition |
| --- | --- |
| Administrator | A user whose account role is administrator; the only role permitted to reach administrative endpoints and change other users' roles. |
| Owner | The user whose identifier is stored on a row. A user owns their conversations, resources, practice attempts and preferences. |
| Shipped authorization module | The single shared implementation of role and ownership checks that routes call into, as opposed to a copy of that logic inside a test. |
| Privilege escalation | A user obtaining a capability their account role does not grant. |

## User Stories

### S-1: A user's own account changes only what they are entitled to change (P-1)

**As a** signed-in user, **I want** to correct my own profile details, **so that** I can keep my account accurate without the ability to change anything else about my account.

**Acceptance Criteria:**

#### AC-1.1: Profile update applies only the fields a user may change
```gherkin
Scenario: Profile update ignores fields the user may not change
  Given a signed-in user whose account role is student
  When the user submits a profile update that includes the account role
  Then the user's account role is still student
```
#### AC-1.2: Profile update keeps the fields a user may change
```gherkin
Scenario: Profile update applies an entitled field
  Given a signed-in user whose display name is "Old Name"
  When the user submits a profile update setting the display name to "New Name"
  Then the user's display name is "New Name"
```
#### AC-1.3: A user cannot set another user's identifier
```gherkin
Scenario: Profile update cannot retarget the account
  Given two signed-in users
  When one submits a profile update that includes another user's identifier
  Then the other user's account is unchanged
```
#### AC-1.4: A user cannot set their own password through a profile update
```gherkin
Scenario: Profile update cannot set credentials
  Given a signed-in user
  When the user submits a profile update that includes the stored password hash and salt
  Then the user's stored password hash and salt are unchanged
```
#### AC-1.5: A user cannot change another user's email through a profile update
```gherkin
Scenario: Profile update cannot change the account email
  Given a signed-in user
  When the user submits a profile update that includes a different account email
  Then the user's account email is unchanged
```
#### AC-1.6: Profile update reports an invalid field rather than failing opaquely
```gherkin
Scenario: Profile update rejects an out-of-range field
  Given a signed-in user
  When the user submits a profile update setting the practicing area to an unsupported value
  Then the response reports the field is invalid
```

**Independent Test:** Sign in as a student, send a profile update carrying the account role and another user's identifier, and observe the role and the other account are unchanged while an entitled field in the same request is applied.

### S-2: Administrative endpoints are closed to non-administrators (P-1)

**As a** signed-in student, **I want** the administrative endpoints to refuse me, **so that** I cannot read the institution's user directory or cohort membership.

**Acceptance Criteria:**

#### AC-2.1: The user directory endpoint refuses a non-administrator
```gherkin
Scenario: User directory refuses a student
  Given a signed-in user whose account role is student
  When the user requests the administrative user directory
  Then the request is refused with a forbidden status
```
#### AC-2.2: The cohort directory endpoint refuses a non-administrator
```gherkin
Scenario: Cohort directory refuses a student
  Given a signed-in user whose account role is student
  When the user requests the administrative cohort directory
  Then the request is refused with a forbidden status
```
#### AC-2.3: The administrative health endpoint refuses a non-administrator
```gherkin
Scenario: Administrative health refuses a student
  Given a signed-in user whose account role is student
  When the user requests the administrative health snapshot
  Then the request is refused with a forbidden status
```
#### AC-2.4: The user directory endpoint refuses an unsigned caller
```gherkin
Scenario: User directory refuses a caller with no session
  Given a caller with no session
  When the caller requests the administrative user directory
  Then the request is refused with an unauthorized status
```
#### AC-2.5: An administrator can still reach the administrative endpoints
```gherkin
Scenario: Administrator reaches the user directory
  Given a signed-in user whose account role is administrator
  When the user requests the administrative user directory
  Then the response lists the users and their roles
```

**Independent Test:** Sign in as a student and request each administrative endpoint, observing a refusal; sign in as an administrator and observe the same endpoints returning data.

### S-3: Conversations and their content belong to the person asking (P-1)

**As a** signed-in user, **I want** my conversations and the study material in them to be mine alone, **so that** no other signed-in user can read or alter them.

**Acceptance Criteria:**

#### AC-3.1: A user cannot read another user's conversation
```gherkin
Scenario: Conversation messages refuse a non-owner
  Given a conversation owned by one signed-in user
  And a second signed-in user
  When the second user requests the conversation's messages
  Then the request is refused
```
#### AC-3.2: A user cannot append to another user's conversation
```gherkin
Scenario: Conversation message append refuses a non-owner
  Given a conversation owned by one signed-in user
  And a second signed-in user
  When the second user sends a message into that conversation
  Then the conversation's messages are unchanged
```
#### AC-3.3: A conversation that does not exist is refused the same way
```gherkin
Scenario: Unknown conversation is refused
  Given a signed-in user
  When the user requests messages for a conversation identifier that does not exist
  Then the request is refused
```
#### AC-3.4: The assistant answers using only the requesting user's own material
```gherkin
Scenario: Assistant answer is grounded only in the owner's resources
  Given a conversation owned by one signed-in user with a private resource attached
  And a second signed-in user
  When the second user sends a message into a conversation that references the first user's resource
  Then no content from the first user's resource appears in the answer
```
#### AC-3.5: A resource the user does not own cannot be attached to the assistant's ground set
```gherkin
Scenario: Another user's resource is excluded from retrieval
  Given a signed-in user
  And a resource owned by a different user
  When the user requests an answer that references that resource identifier
  Then no chunk from that resource is returned
```
#### AC-3.6: A user can still use their own conversation
```gherkin
Scenario: Owner uses their own conversation
  Given a conversation owned by a signed-in user
  When the user sends a message into that conversation
  Then the message is recorded in that conversation
```

**Independent Test:** Sign in as two users, give the first a private resource and a conversation, then have the second attempt to read the conversation, post into it, and ground an answer in the first user's resource, observing refusals in all three cases.

### S-4: The signed-in user's own profile is returned (P-1)

**As a** signed-in user, **I want** my profile endpoint to return my own profile, **so that** the application shows me my details rather than another user's.

**Acceptance Criteria:**

#### AC-4.1: The profile endpoint returns the signed-in user's profile
```gherkin
Scenario: Profile returns the caller
  Given a signed-in user with a distinct display name
  When the user requests their profile
  Then the response carries that user's identifier and display name
```
#### AC-4.2: The profile endpoint refuses an unsigned caller
```gherkin
Scenario: Profile refuses a caller with no session
  Given a caller with no session
  When the caller requests a profile
  Then the request is refused with an unauthorized status
```

**Independent Test:** Sign in as a user whose details differ from the default account's, request the profile endpoint, and observe the signed-in user's details rather than the default account's.

### S-5: The shipped authorization behavior is covered by tests that would catch a regression (P-1)

**As a** maintainer, **I want** the authorization tests to exercise the shipped authorization module, **so that** a permissive change to it fails the suite rather than passing unnoticed.

**Acceptance Criteria:**

#### AC-5.1: The authorization tests exercise the shipped module
```gherkin
Scenario: Authorization test imports the shipped authorization module
  Given the authorization test suite
  When the suite is inspected for its imports of the shipped authorization module
  Then it imports that module rather than declaring its own copies of the checks
```
#### AC-5.2: A permissive change to the shipped module fails the suite
```gherkin
Scenario: Permissive authorization module fails the suite
  Given the authorization test suite passing against the shipped authorization module
  When the shipped authorization module is changed to permit every role
  Then the suite fails
```
#### AC-5.3: The suite runs automatically on every change
```gherkin
Scenario: Change triggers the suite
  Given a change pushed to the repository
  When the repository's automated checks run
  Then the typecheck and the test suite both run and report their result
```
#### AC-5.4: A failing check blocks the change
```gherkin
Scenario: Failing check is reported as a failure
  Given a change that fails the typecheck
  When the repository's automated checks run
  Then the checks report a failure
```

**Independent Test:** Temporarily make the shipped authorization module permit every role, run the suite, observe it fail, and restore the module.

### S-6: The frontend redesign is in version control as reviewable commits (P-2)

**As a** maintainer, **I want** the completed frontend redesign in version control as commits a reviewer can read one at a time, **so that** the authorization fixes in this feature land on a base that can be reviewed and reverted.

**Acceptance Criteria:**

#### AC-6.1: The redesign is committed in coherent units
```gherkin
Scenario: Redesign lands as separable commits
  Given the completed frontend redesign in the working tree
  When it is committed
  Then each commit contains one coherent part of the redesign
```
#### AC-6.2: No unrelated artifact is committed with the redesign
```gherkin
Scenario: Commits exclude local artifacts
  Given the completed frontend redesign in the working tree
  When it is committed
  Then no local-only artifact, secret, or generated output is among the commits
```
#### AC-6.3: Every commit passes the checks
```gherkin
Scenario: Committed redesign passes the checks
  Given the redesign committed in coherent units
  When the typecheck and the test suite run at that commit
  Then both pass
```

**Independent Test:** Review the commit list on the branch and confirm each commit is coherent and that the checks pass at the tip.

### S-7: A teacher's reach does not extend past their own cohorts (P-1)

**As a** teacher, **I want** the students I can act on to be the students in my own cohorts, **so that** I cannot read or write records about a colleague's students by guessing an identifier.

**Acceptance Criteria:**

#### AC-7.1: A teacher cannot write a private note about a student outside their cohorts
```gherkin
Scenario: Teacher note refuses a student outside the teacher's cohorts
  Given a teacher who is a member of one cohort
  And a student who is a member of a different cohort
  When the teacher submits a private note about that student
  Then the request is refused and no note about that student exists
```
#### AC-7.2: A teacher can still write a note about a student in their own cohort
```gherkin
Scenario: Teacher note accepts a student in the teacher's cohort
  Given a teacher who is a member of a cohort
  And a student who is a member of that cohort
  When the teacher submits a private note about that student
  Then the note is recorded
```
#### AC-7.3: A teacher cannot target an assignment at a student outside their cohorts
```gherkin
Scenario: Assignment target refuses a student outside the cohort
  Given a teacher who issued an assignment for one cohort
  And a student who is a member of a different cohort
  When the teacher adds that student to the assignment's target list
  Then the request is refused and the target list is unchanged
```
#### AC-7.4: A teacher can still target an assignment at a student in their own cohort
```gherkin
Scenario: Assignment target accepts a student in the cohort
  Given a teacher who issued an assignment for one cohort
  And a student who is a member of that cohort
  When the teacher adds that student to the assignment's target list
  Then the student appears in the assignment's target list
```
#### AC-7.5: The at-risk alert list is not readable by the students it names
```gherkin
Scenario: At-risk alerts refuse a student
  Given a cohort with an active at-risk alert naming one of its students
  And a student who is a member of that cohort
  When the student requests the cohort's at-risk alerts
  Then the request is refused
```
#### AC-7.6: A teacher can still read the cohort's at-risk alerts
```gherkin
Scenario: At-risk alerts accept a teacher
  Given a cohort with an active at-risk alert
  And a teacher who is a member of that cohort
  When the teacher requests the cohort's at-risk alerts
  Then the response lists the alert
```
#### AC-7.7: The system-status endpoint requires a session
```gherkin
Scenario: System status refuses an unsigned caller
  Given a caller with no session
  When the caller requests the system status
  Then the request is refused with an unauthorized status
```
#### AC-7.8: A signed-in user can still read the system status
```gherkin
Scenario: System status accepts a signed-in user
  Given a signed-in user
  When the user requests the system status
  Then the response reports the runtime's reachability
```

**Independent Test:** Sign in as a teacher in one cohort, then attempt to write a note about a student in a second cohort, target an assignment at that student, and request the at-risk alerts for the cohort that names them; observe refusals in all three cases and observe the same operations succeed for a student in the teacher's own cohort.

## Assumptions

| ID | Assumption | Rationale | Status |
|----|------------|-----------|--------|
| ASM-1 | The administrator role is the only role permitted to change another user's role, and that role is set exclusively through the administrative role endpoint. | The administrative role endpoint already exists and already refuses to demote the last administrator, so it is the established privileged path and the profile endpoint should not be a second one. | confirmed |
| ASM-2 | A profile update that includes a field the user may not change is accepted, and the disallowed field is ignored rather than failing the request. | The preferences endpoint already behaves this way — it drops unknown keys silently — and the application sends an entitled-field patch that must keep working. A rejection would break the existing profile form. | confirmed |
| ASM-3 | The shipped authorization module's existing checks are correct and are reused as-is; this feature adds the missing checks and removes the duplicated copies from the tests rather than rewriting the checks themselves. | The module is already used by the teacher, cohort and report routes, which the audit found to enforce their gates correctly. | confirmed |
| ASM-4 | A user who asks for a conversation that does not exist, or does not own, receives the same refusal, so the response does not reveal whether the conversation exists. | The chats router already answers a non-owned conversation with a not-found response rather than a forbidden one, so this matches established behavior. | confirmed |
| ASM-5 | The automated checks run on the main branch on every change, and the repository's existing package scripts are the commands they invoke. | The project has no CI today and its package scripts already expose a combined typecheck and a test command, so no new build system is needed. | confirmed |
| ASM-6 | A teacher's authority over a student derives from cohort membership in a cohort they belong to, and an administrator may act on any student. | This is the boundary the cohort-scoped routes already enforce. A teacher in one cohort acting on a student in another cohort is the gap; administrators are exempt on every other route in the application. | confirmed |
| ASM-7 | The at-risk alert list is teacher-and-administrator information, and the threshold configuration remains readable by any cohort member. | The alert list names individual students and their reasons for being flagged. The threshold configuration describes rules rather than people, and the route's own comment says a student may want to know the rules. | confirmed |
| ASM-8 | The runtime status endpoint requires a session but stays open to every signed-in role. | It reports model names and the installed model list, which is operational information rather than user data. The gap is the missing session requirement, not the content. | confirmed |

## Open Questions

| ID | Question | Answer | Status |
|----|----------|--------|--------|
| OQ-1 | Should the administrative health endpoint remain reachable to a signed-in non-administrator, given it exposes no user data but does reveal whether the database and model runtime are reachable? | It is restricted to administrators. The public health endpoint already reports dependency reachability without user data, so restricting it loses no operational signal and keeps every endpoint under the administrative prefix on one rule. | answered |
| OQ-2 | Should an administrator be able to see the full user directory including each user's email address, or only the identifiers and roles needed to promote accounts? | The directory keeps each user's email address. The administrative console's purpose is promoting an account to a teaching role, and email is the identifier an administrator recognizes and the one the sign-in form uses. | answered |
| OQ-3 | When a teacher submits a student identifier that is outside every cohort they belong to, should the request be refused or should the student be silently dropped from the batch? | The request is refused. Silently dropping the row would leave the teacher believing the student was targeted, which for an individual assignment decides whether that student ever sees the work. A refusal names the problem instead of hiding it. | answered |
| OQ-4 | Should the at-risk alert list be refused to a student, or filtered to omit the rows naming them? | It is refused to the student. The list's purpose is a teacher's intervention queue; a filtered list still tells the student they are on a watch list, which is the disclosure the refusal prevents. | answered |

## References

- TrustCal production readiness audit — `.artifacts/research/production-readiness-audit.md`
- TrustCal frontend QA post-redesign report — `.qa/REPORT-AFTER.md`
- TrustCal project guidance — `PUKU.md`
