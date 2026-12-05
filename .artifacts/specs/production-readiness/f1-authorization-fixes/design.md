---
name: f1-authorization-fixes
spec: .artifacts/specs/production-readiness/f1-authorization-fixes/spec.md
status: ready
---

# Design: Authorization and Data Isolation

## Architecture Overview

Three authorization gaps share one shape: a route receives an identifier the caller controls and passes it to a data-access function that does not constrain it by owner. The fix is therefore one shape too — resolve the caller's identity at the route, then resolve the target row through an owner-scoped lookup before any read or write proceeds. The owner-scoped lookups already exist in the repository layer (`getChat(chatId, userId)`, `getResource(id, userId)`); what is missing is that four routes and the streaming service never call them.

The second gap is a different shape: a write path builds a SQL `SET` clause from the keys of a caller-supplied object rather than from a fixed column list. The fix reuses the pattern the preferences path already uses — a fixed column map — so both write paths behave identically.

The third is a gap in coverage rather than in code: the tests assert against copies of the authorization logic. The fix replaces the copies with imports of the shipped module, and adds the missing HTTP-level seam so that a permissive change to that module fails the suite.

```mermaid
graph LR
  R[Routes] --> A[server/middleware/auth.ts<br/>shipped authorization module]
  R2[Routes] --> B[server/middleware/currentUser.ts<br/>requireUser / requireUserId]
  A --> Q[(server/db/pool.ts)]
  B --> Q
  T[tests/] --> A
  T --> B
```

## Components

### Profile field allowlist
- **Purpose:** Restricts which columns a profile update may write, so a caller-supplied object can never name the account role, credentials, email, or identifier.
- **Location:** `server/users/repository.ts`
- **Interfaces:**
  - `updateProfile(userId, patch): Promise<User>` — rejects a practicing-area value outside the supported set with a validation error the route maps to a client error.
- **Depends on:** none
- **Reuses:** the fixed-column-map pattern already used by `updatePreferences` in the same file.

### Profile subject resolution
- **Purpose:** Resolves the profile endpoint's subject from the caller's session rather than from the default account.
- **Location:** `server/routes/user.ts`
- **Depends on:** none
- **Reuses:** `requireUser` from `server/middleware/currentUser.ts`, which the other handlers in the same router already call.

### Ownership-scoped chat resolution
- **Purpose:** Resolves a conversation to the calling user, so a conversation identifier the caller does not own resolves to nothing before any read or write.
- **Location:** `server/routes/chats.ts`, `server/routes/chat.ts`
- **Interfaces:**
  - `requireOwnedChat(req, chatId): Promise<Chat>` — throws a not-found error when the conversation does not exist or belongs to another user.
- **Depends on:** none
- **Reuses:** `getChat(chatId, userId)` in `server/chat/repository.ts`.

### Owner-scoped retrieval
- **Purpose:** Constrains retrieval to chunks whose parent resource is owned by the calling user, so assistant context cannot be drawn from another user's material.
- **Location:** `server/chat/repository.ts`
- **Interfaces:**
  - `retrieveRelevantChunks(queryText, chatId, userId, k, region): Promise<RetrievalResult[]>` — returns chunks only from resources owned by `userId`.
- **Depends on:** none
- **Reuses:** the owner predicate already present in `retrieveRelevantChunksForResources` in the same file.

### Administrative route gate
- **Purpose:** Restricts every endpoint under the administrative prefix to administrators, applied once at the router rather than per handler.
- **Location:** `server/routes/admin.ts`
- **Depends on:** none
- **Reuses:** `requireAdmin` from `server/middleware/auth.ts`, which the role-change handler already calls.

### Authorization test seam
- **Purpose:** Provides the boundary the authorization tests exercise, so the suite fails when the shipped authorization module is made permissive.
- **Location:** `tests/`
- **Depends on:** Administrative route gate
- **Reuses:** the Express application assembled in `server/index.ts`, exercised over an in-process HTTP request.

### Continuous integration checks
- **Purpose:** Runs the typecheck and the test suite on every change and reports the result as a pass or a failure.
- **Location:** `.github/workflows/`
- **Depends on:** Authorization test seam
- **Reuses:** the `typecheck` and `test` package scripts.

### Redesign commit series
- **Purpose:** Records the completed frontend redesign in version control as a series of coherent commits, so the authorization changes land on a reviewable base.
- **Location:** the branch's history
- **Depends on:** none
- **Reuses:** the files already present in the working tree.

### Cohort-scoped student authority
- **Purpose:** Bounds a teacher's authority over a student to the cohorts the teacher belongs to, so a caller-supplied student identifier cannot reach across the cohort boundary.
- **Location:** `server/teacherNotes/service.ts`, `server/assignments/service.ts`, `server/routes/cohorts.ts`
- **Interfaces:**
  - `requireCohortStudents(teacherId, studentIds): Promise<void>` — throws a forbidden error naming the first identifier that is not a student in one of the teacher's cohorts.
  - `requireCohortStaff(req, cohortId): Promise<void>` — throws a forbidden error when the resolved caller is not a teacher or administrator.
- **Depends on:** none
- **Reuses:** `getMember` from the cohorts repository, which `requireCohortMember` already calls in `server/middleware/auth.ts`.

### Session requirement on the runtime status route
- **Purpose:** Requires a session on the status endpoint that reports the runtime's model inventory, so an unsigned caller cannot read it.
- **Location:** `server/routes/user.ts`
- **Depends on:** none
- **Reuses:** `requireUser` from `server/middleware/currentUser.ts`, which every sibling handler in the same router already calls.

## Interfaces

| Operation | Errors | Between |
|-----------|--------|---------|
| `updateProfile(userId, patch)` | validation error when a practicing area is outside the supported set | Profile field allowlist and the profile route |
| `requireOwnedChat(req, chatId)` | not found when the conversation does not exist or is owned by another user | Ownership-scoped chat resolution and the chat, chat-stream, and chat-resource routes |
| `retrieveRelevantChunks(queryText, chatId, userId, k, region)` | none | Owner-scoped retrieval and the chat service |
| `requireAdmin(req)` | forbidden when the caller's role is not administrator; unauthorized when no caller is resolved | Administrative route gate and the administrative routes |
| `requireCohortStudents(teacherId, studentIds)` | forbidden when an identifier names a user who is not a student in one of the teacher's cohorts | Cohort-scoped student authority and the teacher-note and assignment-target paths |
| `requireCohortStaff(req, cohortId)` | forbidden when the resolved caller is neither a teacher nor an administrator | Cohort-scoped student authority and the at-risk alert route |

## Data Model

No schema change. The `users` table already carries `role`, `email`, `password_hash`, `password_salt`, and `password_algo`; the `chats` table already carries `user_id`; `chat_resources` already links chats to resources; `resources` already carries `user_id`. Every ownership predicate this design needs is expressible against columns that exist.

## Endpoints

| Endpoint | Input | Output | Responses |
|----------|-------|--------|-----------|
| `PATCH /api/profile` | body: any subset of the user-editable profile fields | the updated user record | 200 with the updated record; 400 when a practicing area is outside the supported set; fields outside the allowlist are ignored and do not change the row |
| `GET /api/profile` | none | the signed-in user's record | 200 with the caller's own record; 401 when no caller is resolved |
| `GET /api/admin/health` | none | dependency reachability and model names | 200 for an administrator; 403 for a signed-in non-administrator; 401 for a caller with no session |
| `GET /api/admin/users` | none | each user's id, email, name, role, created_at, and cohort count | 200 for an administrator; 403 for a signed-in non-administrator; 401 for a caller with no session |
| `GET /api/admin/cohorts` | none | each cohort's identity, member count, and teacher count | 200 for an administrator; 403 for a signed-in non-administrator; 401 for a caller with no session |
| `GET /api/chats/:id/messages` | path: conversation id | the conversation's messages | 200 for the owner; 404 when the conversation does not exist or belongs to another user |
| `POST /api/chats/:id/messages` | path: conversation id; body: role, content | the recorded message | 201-equivalent success body for the owner; 404 when the conversation does not exist or belongs to another user |
| `POST /api/chat/stream` | body: conversation id, message, options | streamed events | the same event stream for the owner; 404 when the conversation does not exist or belongs to another user |
| `POST /api/chat` | body: conversation id, message, options | streamed events | the same event stream for the owner; 404 when the conversation does not exist or belongs to another user |
| `GET /api/chats/:id/resources` | path: conversation id | the attached resource identifiers | 200 for the owner; 404 when the conversation does not exist or belongs to another user |
| `PUT /api/chats/:id/resources` | path: conversation id; body: resource id list | the attached resource identifiers | 200 for the owner; 404 when the conversation does not exist or belongs to another user |
| `POST /api/chats/:id/resources` | path: conversation id; body: resource id | the attached resource identifiers | 200 for the owner; 404 when the conversation does not exist or belongs to another user |
| `DELETE /api/chats/:id/resources/:resource_id` | path: conversation id, resource id | the attached resource identifiers | 200 for the owner; 404 when the conversation does not exist or belongs to another user |
| `POST /api/teacher-notes` | body: student id, note body | the recorded note | 201-equivalent success body for a student in one of the teacher's cohorts; 403 when the student is outside them; 400 when the body is missing |
| `POST /api/assignments/:id/targets` | path: assignment id; body: student id list | the number of targets updated | 200 for students in the assignment's cohort; 403 when any identifier is outside it, with the target list unchanged |
| `GET /api/cohorts/:id/alerts` | path: cohort id | the cohort's active at-risk alerts | 200 for a teacher or administrator who is a cohort member; 403 for a student member; 401 for a caller with no session |
| `GET /api/system-status` | none | the runtime's reachability and installed models | 200 for any signed-in role; 401 for a caller with no session |

## Decisions

| Decision | Choice | Rejected | Source |
|----------|--------|----------|--------|
| Where the administrative gate is applied | A single gate on the administrative router, before the handlers | Per-handler `requireAdmin` calls — already the case for one handler and already the source of the gap, because three sibling handlers were left ungated | `server/routes/admin.ts` — `requireAdmin` called at one of four handlers |
| Which fields a profile update may write | A fixed allowlist of user-editable columns | Rejecting the request when a disallowed field appears — the client sends a partial profile object and the preferences path already drops unknown keys, so rejection would be a behavior change for no benefit | `server/users/repository.ts` — the `updatePreferences` column map |
| How a conversation the caller does not own is answered | Not found, the same answer as a conversation that does not exist | Forbidden — a distinct status confirms the conversation exists, which is the disclosure the chats router already avoids | `server/routes/chats.ts` — `getChat` returns null and the route answers 404 |
| Where the conversation ownership check sits | In the route layer, before the data-access call | Inside `addMessage` — the repository function is also called by the chat service, which has its own caller context, so the check belongs where the caller identity is known | `server/chat/repository.ts` — `addMessage` signature has no caller parameter |
| Whether the retrieval predicate filters by chat or by owner | By owner, in addition to the chat's attached resources | By chat alone — the current predicate admits chunks from any resource attached to the chat, which is how another user's material reaches the answer | `server/chat/repository.ts` — `retrieveRelevantChunks` has no owner predicate, while `retrieveRelevantChunksForResources` does |
| How the authorization tests reach the authorization behavior | Over HTTP, against the assembled Express application | Re-implementing the predicates inside the test file — the current approach passes unchanged against a permissive implementation, so it cannot detect the defect class this feature closes | `tests/studentCantAccessTeacherApis.test.ts` — local copies of `requireTeacher` and `requireCohortMember` |
| Where the automated checks run | On every push and pull request to the main branch | Only on pull request — the redesign commit series lands on the branch before the fixes, so the checks must cover both | the repository has no continuous integration today; `package.json` exposes `typecheck` and `test` |
| How the redesign enters version control | A series of coherent commits, one per cohesive part | One commit for the whole working tree — 13,416 insertions in a single commit is not reviewable, and the fixes that follow cannot be isolated from it | `git status` — 156 changed and 46 untracked files |
| Where a caller's authority over a student is decided | At the point the identifier is accepted, against the cohorts the caller belongs to | In the data-access layer alone — the repository's insert is generic and correct; the caller's membership is only knowable where the caller's identity and the target cohort are both in scope | `server/teacherNotes/service.ts` and `server/assignments/service.ts` — both receive a student id with no cohort relation |
| Whether an out-of-cohort student identifier is refused or dropped | Refused, naming the identifier | Silently dropped — for an individual assignment, dropping the row leaves the teacher believing the student was targeted when they never will see the work | `server/assignments/service.ts` — `setTargets` inserts each id unconditionally |
| Who may read the at-risk alert list | Teachers and administrators who are cohort members | Any cohort member — the list names individual students and their reasons, which is a teacher's intervention queue rather than cohort information | `server/routes/cohorts.ts` — the sibling threshold-configuration route carries an explicit role check that the alert route lacks |
| Who may read the runtime status | Any signed-in role | Administrators only — the content is operational rather than personal, and the client fetches it on every app mount for the status indicator | `server/routes/user.ts` — the route has no session requirement while every sibling handler does |

## Risks & Concerns

| Concern | Impact | Mitigation |
|---------|--------|------------|
| The owner-scoped retrieval predicate changes which chunks reach an answer | A conversation whose attached resources belong to another user — which the current code permits — now answers without that material | The change is confined to the retrieval query; the ranking and region reordering are untouched |
| The chat-resource routes gain an ownership check they did not have | A client that attached a resource to a conversation it does not own — only reachable through the gap this feature closes — now receives a not-found response | The client attaches resources it owns to conversations it owns; both are already fetched with the caller's identity |
| The profile allowlist drops fields the client sends | A client that sends the account role in a profile patch silently stops changing it | The account role is not user-editable in the interface; the administrative console is the only path that changes it, and the client sends only display fields |
| The HTTP-level test seam needs the assembled application | Importing the application module pulls in the database pool and the model client, so the tests need those dependencies available | The tests assert on responses rather than on database contents, so the pool only needs to be constructible; the seam sits at the route boundary |
| The redesign commit series touches files that later features also touch | Later features' diffs overlap the redesign's files | The series lands first, so later diffs are against a base that already contains the redesign |
