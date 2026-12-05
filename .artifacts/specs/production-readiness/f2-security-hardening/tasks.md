---
name: f2-security-hardening
spec: .artifacts/specs/production-readiness/f2-security-hardening/spec.md
design: .artifacts/specs/production-readiness/f2-security-hardening/design.md
status: ready
---

# Tasks: Security Hardening and Abuse Controls

## Scope

This breakdown covers the security-hardening work for the TrustCal production-readiness programme's second feature: bounding the work one caller can cause, adding the standard protective response headers and a same-origin allowlist, rejecting cross-site state changes, keeping the server's URL ingestion off the private network, deriving a stored file's type from its content, and requiring the cookie secret and the secure cookie attribute in production. It excludes authorization and data isolation, which F1 delivers; it excludes reliability, observability, and deployment, which F3 delivers; and it excludes rate limiting the health probe, bot detection, account lockout policy, encryption at rest, TLS termination, and the YouTube ingestion path's stored-URL validation, which is recorded as a known remaining item.

**Runner:** `npm run typecheck && npm test`

## Task List

### [x] T-1: Make password verification non-blocking
- **Slice:** S-1 — One caller cannot take the service down
- **Description:** Move the password hash and verify operations to the asynchronous scrypt entry point, keeping the same cost parameters and the same salt-prefixed stored format so existing hashes stay verifiable, and update every call site to await them.
- **Builds:** Non-blocking password verification
- **Depends on:** none
- **Covers:** AC-1.2
- **Test:** `tests/auth.signup.test.ts` — a password signed up before the change still verifies, and a wrong password still fails
- **Gate:** concurrent sign-in attempts do not delay an unrelated request
- **Done when:** neither the hash nor the verify path occupies the event loop.

### [x] T-2: Add the per-tier rate limiters
- **Slice:** S-1 — One caller cannot take the service down
- **Description:** Add a limiter module that keys on the signed-in user's identifier when the caller is resolved and on the request address otherwise, and apply it as separate allowances for the authentication routes, the generation routes, and the ingestion routes, plus a generous general allowance. Every refusal answers a too-many-requests status with a retry-after header. Configure the proxy trust so the request address is meaningful behind a proxy.
- **Builds:** Rate limiters
- **Depends on:** T-1
- **Covers:** AC-1.1, AC-1.3, AC-1.4, AC-1.5, AC-1.7, AC-1.8
- **Test:** `tests/security.rateLimit.test.ts` — the sign-in allowance is exhausted after the configured number of attempts and the next attempt answers a too-many-requests status
- **Test:** `tests/security.rateLimit.test.ts` — the account-creation allowance is exhausted after the configured number of attempts and the next attempt answers a too-many-requests status
- **Test:** `tests/security.rateLimit.test.ts` — the generation allowance is exhausted after the configured number of attempts and the next attempt answers a too-many-requests status
- **Test:** `tests/security.rateLimit.test.ts` — the ingestion allowance is exhausted after the configured number of attempts and the next attempt answers a too-many-requests status
- **Test:** `tests/security.rateLimit.test.ts` — one user exhausting their allowance does not refuse a second user
- **Test:** `tests/security.rateLimit.test.ts` — a refusal carries a retry-after header
- **Gate:** each tier refuses past its allowance, one user's refusal does not affect another, and the refusal carries a retry-after header
- **Done when:** every expensive route class carries an allowance and no refusal blocks the event loop.

### [x] T-3: Cap the request body
- **Slice:** S-1 — One caller cannot take the service down
- **Description:** Tighten the request body parsers to the configured cap so an oversized body is refused at the parser rather than buffered, and set the cap below the upload allowance so the upload path keeps working.
- **Builds:** Body cap
- **Depends on:** none
- **Covers:** AC-1.6
- **Test:** `tests/security.bodyCap.test.ts` — a request body above the cap is refused and the server continues to answer other requests
- **Gate:** an oversized body is refused at the parser and the upload path still succeeds within the allowance
- **Done when:** no request body is buffered beyond the configured cap.

### [x] T-4: Add the protective response headers and the origin allowlist
- **Slice:** S-2 — The browser is told how to treat the response
- **Description:** Serve the standard protective headers with a content security policy written to admit the application's own assets — its stylesheet, its fonts, and its embedded video frame — and refuse everything else. Replace the permissive cross-origin grant with an allowlist drawn from configuration, approving a request that carries no origin.
- **Builds:** Security header policy, Origin allowlist for CORS
- **Depends on:** none
- **Covers:** AC-2.1, AC-2.2, AC-2.3, AC-2.4, AC-2.5, AC-2.6
- **Test:** `tests/security.headers.test.ts` — a response carries a content security policy header
- **Test:** `tests/security.headers.test.ts` — the policy restricts script sources to the application's own origin
- **Test:** `tests/security.headers.test.ts` — a response carries a no-sniff header
- **Test:** `tests/security.headers.test.ts` — a response carries a framing refusal
- **Test:** `tests/security.headers.test.ts` — the policy names the hosts the application loads its fonts and its embedded video from
- **Test:** `tests/security.headers.test.ts` — a request from an origin outside the allowlist receives no credentialed cross-origin grant
- **Gate:** every response carries the protective headers, the policy admits the application's own assets and nothing else, and an unlisted origin receives no credentialed grant
- **Done when:** the headers are present on every response and the cross-origin grant is limited to the configured list.

### [x] T-5: Reject cross-site state changes
- **Slice:** S-3 — A cross-site page cannot change the user's account
- **Description:** Add a middleware that applies to the state-changing methods only, compares the request's origin against the same allowlist the cross-origin grant uses, accepts a same-origin referrer when the origin header is absent, and refuses a request carrying neither outside development. The sign-in and sign-up endpoints are covered by the same check.
- **Builds:** Cross-site request rejection
- **Depends on:** T-4
- **Covers:** AC-3.1, AC-3.2, AC-3.3, AC-3.4, AC-3.5
- **Test:** `tests/security.origin.test.ts` — a state change carrying a foreign origin is refused and the record is unchanged
- **Test:** `tests/security.origin.test.ts` — a same-origin state change is applied
- **Test:** `tests/security.origin.test.ts` — a request with no origin and a same-origin referrer is permitted
- **Test:** `tests/security.origin.test.ts` — the server-sent event stream connects and delivers events
- **Test:** `tests/security.origin.test.ts` — a sign-in carrying a foreign origin is refused and sets no session cookie
- **Gate:** a foreign-origin state change is refused, a same-origin one succeeds, and the event stream still connects
- **Done when:** no state-changing method is reachable from a foreign origin.

### [x] T-6: Keep the URL ingestion off the private network
- **Slice:** S-4 — The server fetches only where it should
- **Description:** Add a URL safety module that resolves the target host and refuses any resolved address in the loopback, link-local, private, or unique-local ranges, plus the cloud metadata address. Apply it before the first fetch and again after each redirect hop, follow redirects manually with a hop cap, and cap the fetched body while it streams rather than reading it whole.
- **Builds:** URL safety guard
- **Depends on:** none
- **Covers:** AC-4.1, AC-4.2, AC-4.3, AC-4.4, AC-4.5, AC-4.6
- **Test:** `tests/security.ssrf.test.ts` — a loopback URL is refused and nothing is fetched
- **Test:** `tests/security.ssrf.test.ts` — a URL in a private network range is refused and nothing is fetched
- **Test:** `tests/security.ssrf.test.ts` — the cloud metadata address is refused and nothing is fetched
- **Test:** `tests/security.ssrf.test.ts` — a redirect to a private address is refused and the target is not fetched
- **Test:** `tests/security.ssrf.test.ts` — a public URL is fetched, stored, and made available
- **Test:** `tests/security.ssrf.test.ts` — a response body above the cap is refused without being fully buffered
- **Gate:** a refused address is never fetched, including by way of a redirect, and a public URL still ingests
- **Done when:** no address in a refused range is ever contacted.

### [x] T-7: Derive the stored file's type from its content
- **Slice:** S-6 — Uploaded files are served as what they are
- **Description:** Determine an uploaded file's kind from its extension and its leading bytes rather than from the uploader's declaration, refuse a file whose kind is outside the permitted list, store the sniffed type instead of the declared one, and serve the stored file under that type with a no-sniff header and an attachment disposition.
- **Builds:** Upload type enforcement
- **Depends on:** none
- **Covers:** AC-6.1, AC-6.2, AC-6.3
- **Test:** `tests/security.uploads.test.ts` — a file whose declared type does not match its content is stored under the sniffed type
- **Test:** `tests/security.uploads.test.ts` — a file outside the permitted kinds is refused with a client error
- **Test:** `tests/security.uploads.test.ts` — a stored file is not served as an inline markup document
- **Gate:** a mislabelled upload is stored and served under its actual type, and an unsupported upload is refused
- **Done when:** no response content type originates from the uploader's declaration.

### [x] T-8: Require the cookie secret and the secure attribute in production
- **Slice:** S-5 — The session cookie is configured correctly
- **Description:** Add a production configuration check that refuses to start when the cookie secret is absent, drive the secure cookie attribute from the environment so it is on by default in production, and document the cookie secret, the secure switch, the rate-limit settings, the permitted origins, the body cap, and the log level in the example environment file.
- **Builds:** Production configuration guard
- **Depends on:** none
- **Covers:** AC-5.1, AC-5.2, AC-5.3, AC-5.4
- **Test:** `tests/security.config.test.ts` — a production configuration with no cookie secret refuses to start and names the missing variable
- **Test:** `tests/security.config.test.ts` — a production configuration issues a cookie carrying the secure attribute
- **Test:** `tests/security.config.test.ts` — a development configuration with no cookie secret starts and issues a working cookie
- **Test:** `tests/security.config.test.ts` — the example environment file names the cookie secret, the secure switch, the rate-limit settings, the permitted origins, the body cap, and the log level
- **Gate:** a production start without a secret refuses and says which variable is missing, and a production cookie carries the secure attribute
- **Done when:** a deployment cannot run in production with an unset or undocumented secret.

### [x] T-9: Neutralise formula-leading values in the exported spreadsheets
- **Slice:** S-7 — An exported spreadsheet cannot execute what it carries
- **Description:** Extend the cell-escaping function so a value beginning with a character a spreadsheet reads as a formula is written as text, and apply it to every CSV export — the cohort roster and the at-risk list — so a student's display name or email cannot execute on the teacher's machine when the export is opened.
- **Builds:** Spreadsheet formula neutralisation
- **Depends on:** none
- **Covers:** AC-7.1, AC-7.2, AC-7.3, AC-7.4
- **Test:** `tests/security.csv.test.ts` — an exported cell whose value begins with an equals sign does not begin with a formula character
- **Test:** `tests/security.csv.test.ts` — an exported cell whose value begins with an equals sign still contains the value
- **Test:** `tests/security.csv.test.ts` — the at-risk export neutralises a value beginning with a plus sign
- **Test:** `tests/security.csv.test.ts` — an exported value with no formula character is written exactly as it is stored
- **Gate:** a roster export containing a formula-leading name produces a cell a spreadsheet reads as text
- **Done when:** no exported cell can be evaluated as a formula.

## Commit Boundary Notes
- T-1 through T-9 are one commit each.
- T-4 lands before T-5 because the cross-site check reads the same permitted-origin list the cross-origin grant uses.
- T-6, T-7, T-8, and T-9 are independent of one another and of T-1 through T-5, so they may land in any order.
- The dependency packages added by T-2 and T-4 are added in the commit that first uses them.
