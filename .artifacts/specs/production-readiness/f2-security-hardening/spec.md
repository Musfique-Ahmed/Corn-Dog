---
name: f2-security-hardening
sources:
  - none
user-facing: false
status: ready
created: 2026-10-29
branch: f2-security-hardening
---

# Feature: Security Hardening and Abuse Controls

## Overview

TrustCal accepts requests from any origin, serves no security headers, applies no rate limit anywhere, signs its session cookie with a secret that silently falls back to a random per-process value, has no cross-site request forgery protection, and lets a signed-in user make the server fetch an arbitrary URL — including one on the machine's own private network. The password path compounds the exposure: hashing and verification use synchronous scrypt with a 64 MiB memory cost, so a handful of login attempts in parallel blocks the Node event loop for everyone.

This feature closes those gaps. It is the second of four features from the production-readiness programme and ships after F1, which closes the authorization holes. F2 assumes the authorization fixes are in place — a rate limit is only meaningful once the identity behind a request is trustworthy.

## Baseline

Every response from the server carries no `Content-Security-Policy`, no `X-Content-Type-Options`, no `X-Frame-Options`, no `Referrer-Policy`, and no `Strict-Transport-Security`. The CORS configuration approves every origin with credentials enabled, so a page on any site the user visits can make credentialed requests to the API.

No rate limit exists on any endpoint. The most expensive paths are unbounded: `POST /api/chat/stream` and `POST /api/chat` run a retrieval pipeline and a full model turn; `POST /api/resources/upload` accepts a 50 MB file and parses it; `POST /api/resources/url` makes the server fetch a caller-supplied URL and read the entire response body into memory; `POST /api/auth/login` runs a synchronous scrypt at N=32768 with a 64 MiB memory ceiling.

The session cookie is `HttpOnly` and `SameSite=Lax`, but `Secure` is opt-in through an environment variable that appears in no example file, no configuration module, and no project documentation. The cookie secret is read from `TRUSTCAL_COOKIE_SECRET`; when it is unset the signing function generates a fresh random 32-byte value per process, so every restart silently invalidates every session and a production deployment that never set the variable starts and appears healthy.

The URL ingestion path validates the protocol but not the host, and the underlying `fetch` follows redirects by default — so a permitted `http:` URL that redirects to `169.254.169.254` reaches the cloud metadata service, and the response body is stored on disk and served back to the caller. The uploaded file's declared MIME type is trusted for classification and is stored and later echoed as the response content type.

The exported spreadsheets carry user-written names and email addresses into the cells of a file a teacher opens in a spreadsheet program, and the escaping applied to those cells neutralises quotes and separators but not the leading characters a spreadsheet reads as the start of a formula.

## Goals

- [ ] **G-1** — No endpoint can be driven at unbounded rate by an unauthenticated or low-privilege caller, and the authentication path cannot be used to exhaust server memory or block the event loop.
- [ ] **G-2** — Every response carries a content security policy, the MIME-sniffing and framing protections, and a referrer policy appropriate to the application.
- [ ] **G-3** — Cross-site callers cannot cause a state change, and the SSE notification stream keeps working.
- [ ] **G-4** — The server never fetches a URL that resolves to a private, loopback, or link-local address, and never serves a stored file under a content type the uploader chose.
- [ ] **G-5** — The session cookie is `Secure` in production, the cookie secret is mandatory in production, and the documented configuration names every variable the server reads.
- [ ] **G-6** — A value a user wrote cannot be executed as a formula when the exported spreadsheet is opened.

## Non-Goals

- Authorization — the ownership and role checks are F1.
- Rate limiting the health endpoint as a load-balancer probe is out of scope; the probe exemption is stated in the design.
- Bot detection, CAPTCHA, and account lockout policy.
- Server-side request forgery protection for the YouTube ingestion path, which constructs its fetch URLs from a hardcoded base and is not reachable — the unvalidated stored URL is recorded as a known remaining item.
- Encryption at rest, key management for the database, and TLS termination.
- WAF or CDN-level protections.

## Glossary

| Term | Definition |
| --- | --- |
| Abuse control | A mechanism that bounds how much work one caller can cause the server to do, whether by count (rate limit), by size (body or response cap), or by destination (URL safety). |
| Origin check | A server-side comparison of the request's `Origin` header against the application's own origin, used to reject cross-site state changes without a token round trip. |
| Private address | An address in the loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.0.0/16`, `fe80::/10`), or RFC 1918 / unique-local ranges, plus the cloud metadata address `169.254.169.254` and the Docker bridge range. |
| EventSource | The browser API that consumes server-sent events; it cannot set custom request headers, so a header-carried token would break it. |
| Body cap | A maximum size on a request or response body, enforced while the bytes stream, rather than after they have all been buffered. |

## User Stories

### S-1: One caller cannot take the service down (P-1)

**As a** platform operator, **I want** every expensive endpoint bounded per caller, **so that** one script or one mistaken client loop cannot exhaust the server's memory, block its event loop, or monopolize the model runtime.

**Acceptance Criteria:**

#### AC-1.1: The authentication path is rate limited and does not block the event loop
```gherkin
Scenario: Repeated login attempts are refused
  Given a caller whose credentials are wrong
  When the caller submits more than the permitted number of login attempts in the window
  Then the further attempts are refused with a too-many-requests status
  And the server continues to answer other requests
```
#### AC-1.2: Password verification does not block the event loop
```gherkin
Scenario: Concurrent password checks do not stall the server
  Given several callers submit sign-in attempts at the same moment
  When the server verifies their passwords
  Then unrelated requests are still answered while the verification runs
```
#### AC-1.3: Account creation is rate limited
```gherkin
Scenario: Account creation is refused past the limit
  Given a caller repeatedly submits sign-up requests
  When the caller exceeds the permitted number in the window
  Then the further requests are refused with a too-many-requests status
```
#### AC-1.4: The generation endpoints are rate limited
```gherkin
Scenario: Generation is refused past the limit
  Given a signed-in caller repeatedly submits chat and practice generation requests
  When the caller exceeds the permitted number in the window
  Then the further requests are refused with a too-many-requests status
```
#### AC-1.5: Resource ingestion is rate limited
```gherkin
Scenario: Ingestion is refused past the limit
  Given a signed-in caller repeatedly uploads files and submits URLs
  When the caller exceeds the permitted number in the window
  Then the further requests are refused with a too-many-requests status
```
#### AC-1.6: The request body is size bounded
```gherkin
Scenario: An oversized request body is refused
  Given a caller submitting a request whose body exceeds the permitted size
  When the request reaches the server
  Then the request is refused without the body being buffered
```
#### AC-1.7: The limit identifies the caller, not only the address
```gherkin
Scenario: Limits are keyed by the signed-in user
  Given two signed-in users share one network address
  When one of them exhausts their limit
  Then the other is still permitted to make the same request
```
#### AC-1.8: A limited response tells the caller when to retry
```gherkin
Scenario: A refused response carries the retry delay
  Given a caller has been refused for exceeding a limit
  When the caller reads the refusal response
  Then the response carries a retry-after header
```

### S-2: The browser is told how to treat the response (P-1)

**As a** platform operator, **I want** every response to carry the standard protective headers, **so that** a content-injection or framing attack against the application is refused by the browser rather than reaching the user's session.

**Acceptance Criteria:**

#### AC-2.1: Every response carries a content security policy
```gherkin
Scenario: Responses carry a content security policy
  Given any request to the server
  When the response is received
  Then the response carries a content security policy header
```
#### AC-2.2: The policy permits the application and refuses injected content
```gherkin
Scenario: The policy restricts script sources
  Given the content security policy in force
  When it is inspected
  Then scripts are limited to the application's own origin
  And the policy names no source that would admit an arbitrary third-party script
```
#### AC-2.3: The response refuses MIME sniffing
```gherkin
Scenario: Responses refuse MIME sniffing
  Given any request to the server
  When the response is received
  Then the response carries a no-sniff header
```
#### AC-2.4: The response refuses framing
```gherkin
Scenario: Responses refuse framing
  Given any request to the server
  When the response is received
  Then the response carries a frame-ancestors or frame-options restriction
```
#### AC-2.5: The policy accommodates the application's own assets
```gherkin
Scenario: The application still renders under the policy
  Given the application is loaded in a browser
  When the page renders its fonts, its embedded video, and its styles
  Then no request is blocked by the content security policy
```
#### AC-2.6: Cross-origin callers are not admitted by default
```gherkin
Scenario: An unlisted origin is refused
  Given a request carrying an origin header that is not the application's own
  When the request is made to an API endpoint
  Then the response does not grant that origin credentialed access
```

### S-3: A cross-site page cannot change the user's account (P-1)

**As a** signed-in user, **I want** another site to be unable to act as me, **so that** visiting a page I did not choose cannot alter my profile, delete my data, or post into my conversations.

**Acceptance Criteria:**

#### AC-3.1: A cross-site state change is refused
```gherkin
Scenario: Cross-site profile change is refused
  Given a signed-in user
  And a request that carries a foreign origin header and attempts a state change
  When the request reaches the server
  Then the request is refused with a forbidden status
  And the user's record is unchanged
```
#### AC-3.2: The same-origin state change still works
```gherkin
Scenario: Same-origin state change succeeds
  Given a signed-in user
  When the user's own client submits a state change
  Then the change is applied
```
#### AC-3.3: A request with no origin is judged on its referrer
```gherkin
Scenario: Missing origin with a same-origin referrer is permitted
  Given a request that carries no origin header
  And a referrer naming the application's own origin
  When the request reaches the server
  Then the request is permitted
```
#### AC-3.4: The notification stream keeps working
```gherkin
Scenario: Server-sent events still connect
  Given a signed-in user
  When the browser opens the notification stream
  Then the stream connects and delivers events
```
#### AC-3.5: The sign-in and sign-up endpoints reject a cross-site caller
```gherkin
Scenario: Cross-site sign-in is refused
  Given a request to sign in carrying a foreign origin header
  When the request reaches the server
  Then the request is refused and no session cookie is set
```

### S-4: The server fetches only where it should (P-1)

**As a** signed-in user, **I want** the URL ingestion to fetch only public internet pages, **so that** the feature cannot be turned into a probe of the host's private network or its cloud credentials.

**Acceptance Criteria:**

#### AC-4.1: A loopback URL is refused
```gherkin
Scenario: Loopback ingestion is refused
  Given a signed-in user
  When the user submits a URL naming the loopback interface
  Then the request is refused and nothing is fetched
```
#### AC-4.2: A private-network URL is refused
```gherkin
Scenario: Private-network ingestion is refused
  Given a signed-in user
  When the user submits a URL naming an address in a private network range
  Then the request is refused and nothing is fetched
```
#### AC-4.3: The cloud metadata address is refused
```gherkin
Scenario: Metadata-address ingestion is refused
  Given a signed-in user
  When the user submits a URL naming the cloud metadata address
  Then the request is refused and nothing is fetched
```
#### AC-4.4: A redirect into a refused range is refused
```gherkin
Scenario: Redirect to a private address is refused
  Given a URL that answers with a redirect to a private address
  When the user submits that URL for ingestion
  Then the redirected target is not fetched
  And the request is refused
```
#### AC-4.5: A public URL still ingests
```gherkin
Scenario: Public ingestion succeeds
  Given a URL serving a public document
  When the user submits that URL for ingestion
  Then the document is fetched, stored, and made available to the user
```
#### AC-4.6: The fetched response is size bounded
```gherkin
Scenario: An oversized response is refused
  Given a URL serving a body larger than the permitted size
  When the user submits that URL for ingestion
  Then the fetch is stopped and the ingestion is refused without buffering the whole body
```

### S-5: The session cookie is configured correctly (P-1)

**As a** platform operator, **I want** the session cookie to be marked secure and the signing secret to be mandatory, **so that** a production deployment cannot silently run with a cookie that travels in clear text or with a secret that changes on every restart.

**Acceptance Criteria:**

#### AC-5.1: Production refuses to start without a cookie secret
```gherkin
Scenario: Missing secret stops a production start
  Given a production configuration with no cookie secret
  When the server starts
  Then the server refuses to start and says which variable is missing
```
#### AC-5.2: Production sets the secure cookie attribute
```gherkin
Scenario: Production cookie is marked secure
  Given a production configuration
  When the server issues a session cookie
  Then the cookie carries the secure attribute
```
#### AC-5.3: Development keeps working without a configured secret
```gherkin
Scenario: Development starts without a secret
  Given a development configuration with no cookie secret
  When the server starts
  Then the server starts and issues a working session cookie
```
#### AC-5.4: The configured variables are documented
```gherkin
Scenario: The example environment names every security variable
  Given the example environment file
  When it is inspected
  Then it names the cookie secret, the cookie-secure switch, the rate-limit settings, the allowed origins, and the log level
```

### S-6: Uploaded files are served as what they are (P-1)

**As a** signed-in user, **I want** an uploaded file to be stored and served according to its actual content, **so that** a file I upload cannot become a page that runs in my browser or in another user's browser.

**Acceptance Criteria:**

#### AC-6.1: The content type comes from the file, not the uploader
```gherkin
Scenario: A declared content type does not become the stored type
  Given a signed-in user
  When the user uploads a file whose declared content type does not match its content
  Then the stored content type reflects the file's actual type
```
#### AC-6.2: A file outside the permitted kinds is refused
```gherkin
Scenario: An unsupported upload is refused
  Given a signed-in user
  When the user uploads a file whose extension and content are outside the permitted set
  Then the upload is refused with a client error
```
#### AC-6.3: A stored file is never served as an executable document
```gherkin
Scenario: A stored file is not served inline as markup
  Given a stored file
  When the file is downloaded through the file endpoint
  Then the response is not served as an inline markup document
```

**Independent Test:** From a signed-in browser, call the profile endpoint with a foreign `Origin` and observe a refusal; open the notification stream and observe it connects; submit a loopback URL for ingestion and observe a refusal; submit a public URL and observe it ingests; inspect any response headers for the security policy.

### S-7: An exported spreadsheet cannot execute what it carries (P-1)

**As a** teacher who opens a roster export in a spreadsheet, **I want** the exported cells to be read as text, **so that** a name or email written by a student cannot run as a formula on my machine.

**Acceptance Criteria:**

#### AC-7.1: A cell whose value begins with a formula character is written as text
```gherkin
Scenario: Formula-leading value is neutralised
  Given a student whose name begins with an equals sign
  When the roster is exported
  Then the exported cell does not begin with a character a spreadsheet reads as a formula
```
#### AC-7.2: The neutralised cell still shows the value
```gherkin
Scenario: Neutralised value remains readable
  Given a student whose name begins with an equals sign
  When the roster is exported
  Then the exported cell contains the student's name
```
#### AC-7.3: Every exported cell is neutralised, not only the roster
```gherkin
Scenario: At-risk export is neutralised too
  Given an at-risk student whose name begins with a plus sign
  When the at-risk list is exported
  Then the exported cell does not begin with a character a spreadsheet reads as a formula
```
#### AC-7.4: A value without a formula character is unchanged
```gherkin
Scenario: Ordinary value is untouched
  Given a student whose name contains no formula character
  When the roster is exported
  Then the exported cell contains the name exactly as it is stored
```

**Independent Test:** Name a student so their display name begins with an equals sign, export the cohort roster, open the export in a spreadsheet, and observe the cell shown as text rather than evaluated; repeat with the at-risk export.

## Assumptions

| ID | Assumption | Rationale | Status |
| --- | --- | --- | --- |
| ASM-1 | The application is served from a single origin — the same server serves the built client and the API — so a same-origin check is sufficient for cross-site rejection. | The server serves the built client and mounts the API at `/api` in the same process, and the client's API calls are same-origin. | confirmed |
| ASM-2 | The notification stream is the only read that cannot carry a custom header, and the origin check is therefore scoped to state-changing methods. | `EventSource` cannot set headers; the chat stream uses `fetch` with a streaming body and can carry them. | confirmed |
| ASM-3 | The origin check applies to the application origin and to the development client's origin, which is a configurable list rather than a hardcoded value. | The Vite dev server runs on a different port from the API, so development requests legitimately carry a different origin. | confirmed |
| ASM-4 | The origin check may be satisfied by a same-origin referrer when the request carries no `Origin` header, and a request carrying neither is refused only in production. | Some clients and the project's own browser harness omit `Origin`; refusing them unconditionally would break the QA harness. | confirmed |
| ASM-5 | Rate limits are keyed by the signed-in user's identifier where one is available and by the request address otherwise, and the trust-proxy setting makes the request address meaningful behind a proxy. | The user identifier is the stable, non-spoofable key; the address is the only key available before sign-in. | confirmed |
| ASM-6 | The upload content type is derived from the file's extension and its leading bytes, and the extension is the primary filter because browsers declare inconsistent types for office documents. | Safari and iOS declare `application/octet-stream` for files that are valid documents, so a strict MIME allowlist would refuse legitimate uploads. | confirmed |
| ASM-7 | The server's public address list for URL ingestion is a blocklist of private and link-local ranges rather than an allowlist of permitted hosts. | The feature's purpose is ingesting arbitrary guideline pages; an allowlist would remove the feature. | confirmed |

## Open Questions

| ID | Question | Answer | Status |
| --- | --- | --- | --- |
| OQ-1 | Should the URL ingestion refuse a private-network address that the operator has explicitly configured as a trusted source, such as an internal document server? | No. The blocklist is unconditional in this feature. A trusted-source exception is a configuration surface with a clear abuse cost and no current operator need; it belongs in a later feature if one arises. | answered |
| OQ-2 | Should a limited caller be able to clear its limit by signing out and signing in again? | No. The limit key is the user's identifier, so it survives the session change. Clearing a limit by creating an account is exactly the behavior this feature removes; the account-creation limit bounds that path. | answered |

## References

- TrustCal production readiness audit — `.artifacts/research/production-readiness-audit.md`
- TrustCal project guidance — `PUKU.md`
- F1 authorization and data isolation — `.artifacts/specs/production-readiness/f1-authorization-fixes/spec.md`
