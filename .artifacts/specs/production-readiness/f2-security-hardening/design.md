---
name: f2-security-hardening
spec: .artifacts/specs/production-readiness/f2-security-hardening/spec.md
status: ready
---

# Design: Security Hardening and Abuse Controls

## Architecture Overview

Six independent defenses, one per concern, layered on the existing Express assembly in `server/index.ts`. None of them changes the shape of a route; each is either a middleware in front of the routers or a check inside an existing path.

The ordering constraint drives the design. The middleware chain today is `cors` → body parsers → `cookieParser` → `currentUserMiddleware`. Two of the new pieces need the resolved caller (the rate limiter's user key) and one must run before the body is parsed (the body cap). The origin check needs the cookie's presence only to decide whether a request is state-changing, so it runs after `cookieParser` but does not need the caller.

```mermaid
graph LR
  R[Request] --> C[cors allowlist]
  C --> H[helmet + CSP]
  H --> B[body cap]
  B --> CP[cookieParser]
  CP --> CU[currentUserMiddleware]
  CU --> CSRF[origin check<br/>state-changing only]
  CSRF --> RL[rate limiters]
  RL --> RT[Routes]
  RL --> S[SSRF guard<br/>URL ingestion only]
  S --> RT
  F[file endpoint] --> SN[sniffed type + nosniff]
```

## Components

### Origin allowlist for CORS
- **Purpose:** Stops any origin from receiving credentialed API responses.
- **Location:** `server/index.ts`
- **Interfaces:** a function returning the permitted origin list, from configuration; the CORS origin callback approves only those origins and answers no origin for same-origin and non-browser callers.
- **Depends on:** none
- **Reuses:** the existing CORS registration and the `cors` package already in the dependency list.

### Security header policy
- **Purpose:** Every response carries a content security policy, the MIME-sniffing refusal, the framing refusal, and a referrer policy.
- **Location:** `server/index.ts`
- **Interfaces:** `helmet` with a content security policy built from the application's own asset sources.
- **Depends on:** none
- **Reuses:** the `helmet` package, added to the dependency list.

### Body cap
- **Purpose:** A request body above the permitted size is refused before it is buffered.
- **Location:** `server/index.ts`
- **Interfaces:** the existing `express.json` and `express.urlencoded` limits, tightened to the configured cap.
- **Depends on:** none
- **Reuses:** the existing body parsers.

### Rate limiters
- **Purpose:** Bounds how much work one caller can cause, per class of endpoint.
- **Location:** `server/middleware/rateLimit.ts`, `server/index.ts`, `server/routes/auth.ts`
- **Interfaces:** `limitFor(tier): RequestHandler` — a limiter whose key is the signed-in user's identifier when the caller is resolved and the request address otherwise; every refusal answers `429` with a `Retry-After` header.
- **Depends on:** none
- **Reuses:** the `express-rate-limit` package, added to the dependency list; the caller resolved by `currentUserMiddleware`.

### Non-blocking password verification
- **Purpose:** Password hashing and verification stop occupying the event loop.
- **Location:** `server/auth/password.ts`
- **Interfaces:** `hashPassword(plain): Promise<string>` and `verifyPassword(plain, stored): Promise<boolean>` — both asynchronous, using the asynchronous scrypt entry point with the same cost parameters and the same stored format.
- **Depends on:** none
- **Reuses:** the existing scrypt parameters and the salt-prefixed encoding, so stored hashes stay valid.

### Cross-site request rejection
- **Purpose:** A request that arrives with a foreign origin cannot change state.
- **Location:** `server/middleware/originCheck.ts`, `server/index.ts`
- **Interfaces:** `requireSameOrigin(req, res, next): void` — applies to `POST`, `PUT`, `PATCH`, and `DELETE`; a request with no origin is judged by its referrer; a request with neither is refused in production and permitted in development.
- **Depends on:** none
- **Reuses:** the origin allowlist from the CORS component, so one list governs both.

### URL safety guard
- **Purpose:** The server refuses to fetch a URL that names, or redirects to, a private, loopback, or link-local address.
- **Location:** `server/resources/urlSafety.ts`, `server/resources/ingest.ts`, `server/routes/resources.ts`
- **Interfaces:** `assertPublicUrl(url): Promise<void>` — resolves the host, rejects when any resolved address falls in a refused range; `followPublicly(url)` — follows redirects manually, applying the same assertion to each hop, and caps the body size while streaming.
- **Depends on:** none
- **Reuses:** the existing protocol validation in the resource route; the streaming response body for the size cap.

### Upload type enforcement
- **Purpose:** A file's stored content type and its eligibility come from its actual content, not from the uploader's declaration.
- **Location:** `server/routes/resources.ts`, `server/config.ts`
- **Interfaces:** `sniffFileType(filePath): Promise<{ kind, mimeType }>` — reads the leading bytes and the extension; `allowedUploadExtensions` — the configured list of permitted kinds.
- **Depends on:** none
- **Reuses:** the existing `guessMime` extension mapping in the same file for the fallback.

### Production configuration guard
- **Purpose:** A production deployment cannot start without a cookie secret, and the session cookie is marked secure in production.
- **Location:** `server/config.ts`, `server/auth/cookie.ts`, `server/index.ts`
- **Interfaces:** `assertProductionConfig(): void` — throws when the environment is production and the cookie secret is absent; `cookieSecure` — a configuration value defaulting to true in production.
- **Depends on:** none
- **Reuses:** the existing configuration module and the existing cookie builder.

### Spreadsheet formula neutralisation
- **Purpose:** A value a user wrote cannot be executed as a formula when the exported spreadsheet is opened.
- **Location:** `server/reports/csv.ts`
- **Interfaces:** `quoteField(value)` — returns the cell text, prefixed so a spreadsheet reads it as text when the underlying value begins with a formula character.
- **Depends on:** none
- **Reuses:** the existing cell-escaping function in the same file, which already handles quotes, separators, and newlines.

## Interfaces

| Operation | Errors | Between |
| --------- | ------ | -------- |
| `limitFor(tier)` | refuses with 429 and a retry-after header when the tier's allowance is exhausted | Rate limiters and the routers they guard |
| `hashPassword(plain)` | propagates the scrypt failure; the stored format is unchanged | Non-blocking password verification and the sign-up and sign-in routes |
| `verifyPassword(plain, stored)` | answers false for a malformed stored value | Non-blocking password verification and the sign-in route |
| `requireSameOrigin(req, res, next)` | answers 403 for a foreign origin on a state-changing method | Cross-site request rejection and the routers |
| `assertPublicUrl(url)` | refuses a host that resolves into a refused address range | URL safety guard and the ingestion path |
| `assertProductionConfig()` | throws naming the missing variable | Production configuration guard and the server bootstrap |
| `sniffFileType(filePath)` | refuses a file whose kind is outside the permitted list | Upload type enforcement and the upload route |
| `quoteField(value)` | none; the value is always written, prefixed when it would otherwise read as a formula | Spreadsheet formula neutralisation and every CSV export |

## Data Model

No schema change. The rate limiters hold their counters in process memory, which is sufficient for a single-instance deployment and matches the process-local session bus the application already uses. A multi-instance deployment would need a shared store; that belongs to the deployment feature.

## Endpoints

| Endpoint | Input | Output | Responses |
| -------- | ----- | ------ | --------- |
| `POST /api/auth/login` | body: email, password | the session | 200 with the session; 401 for wrong credentials; 429 when the authentication allowance is exhausted |
| `POST /api/auth/sign-up` | body: email, password, name | the session | 200 with the session; 409 for a duplicate email; 429 when the account-creation allowance is exhausted |
| `POST /api/chat/stream` | body: conversation id, message | streamed events | the same stream as before; 429 when the generation allowance is exhausted |
| `POST /api/chat` | body: conversation id, message | streamed events | the same stream as before; 429 when the generation allowance is exhausted |
| `POST /api/resources/upload` | multipart: file | the resource | 201 with the resource; 400 for a file outside the permitted kinds; 429 when the ingestion allowance is exhausted |
| `POST /api/resources/url` | body: url | the resource | 201 with the resource; 400 for a URL naming a refused address; 429 when the ingestion allowance is exhausted |
| `POST /api/resources/youtube` | body: url | the resource | 201 with the resource; 429 when the ingestion allowance is exhausted |
| `GET /api/resources/:id/file` | path: resource id | the stored bytes | 200 with the bytes under the sniffed content type and a no-sniff header |
| any state-changing endpoint | the request | the change | unchanged for a same-origin caller; 403 for a foreign origin |
| any endpoint | the request | the response | every response carries the security headers; a foreign origin receives no credentialed CORS grant |

## Decisions

| Decision | Choice | Rejected | Source |
| -------- | ------ | -------- | ------ |
| How the cross-site check identifies a legitimate caller | Compare the request's origin against a configured list of permitted origins, and accept a same-origin referrer when the origin header is absent | A double-submit token cookie — the notification stream is opened by the browser's event-source API, which cannot carry a custom header, so a header-based token would break it | `server/routes/notifications.ts` opens a server-sent event stream; `client/src/components/common/Bell.tsx` consumes it |
| Whether the cross-site check applies to safe methods | Only to state-changing methods | Applying it to every request — a safe request changes nothing, so refusing it buys no protection and would break the event stream and every report download | the state-changing methods enumerated across `server/routes/*.ts` |
| How the rate limit identifies a caller | The signed-in user's identifier when one is resolved, the request address otherwise | The request address alone — behind a reverse proxy every caller shares one address unless the proxy is trusted, so an address-only limit would refuse every user at once | the application sets no proxy trust today; the address is only meaningful once the proxy trust is configured |
| Whether the address fallback counts as a shared bucket | Yes, one bucket per address, and a generous allowance for the authentication routes | One bucket per address and per user — the authentication routes run before a user exists, so the address is the only key there | the sign-in route resolves the caller only after the password check succeeds |
| How the password cost is applied | The same cost parameters, moved to the asynchronous scrypt entry point | Lowering the cost — the parameters are the stored format's contract, and lowering them would make every existing stored hash weaker than the new ones | the password module stores the cost parameters in the salt prefix so a hash stays verifiable |
| Which endpoints carry which limit | A separate allowance for the authentication routes, the generation routes, and the ingestion routes, plus a generous general allowance | One allowance for everything — the authentication routes need the tightest limit because each attempt costs a memory-hard hash, while the read routes need the loosest | the authentication route runs a memory-hard hash per attempt; the generation routes run a full model turn |
| Whether the response body cap is on the request or the response | Both — the request body is capped at the parser, and the fetched response is capped while it streams | Capping only the request — the ingestion path buffers an entire fetched document into memory, which is the larger exposure | the ingestion path reads the whole fetched body into a string |
| How a refused address range is determined | Resolve the host, then refuse any resolved address in the loopback, link-local, private, or unique-local ranges, and refuse the metadata address explicitly | A host allowlist — the feature's purpose is ingesting arbitrary guideline pages, so an allowlist would remove the capability | the ingestion route's existing protocol check is the only host-adjacent validation today |
| How redirects are handled | Follow them manually, applying the same address assertion to each hop, with a hop cap | Letting the fetch follow redirects automatically — the target of a redirect is never validated, so a permitted first hop can reach a refused one | the ingestion path's fetch currently follows redirects by default |
| How a stored file's content type is decided | From the file's extension and its leading bytes, never from the uploader's declaration | The uploader's declaration — it is a client-controlled string, stored on the record and later echoed as the response content type | the upload route stores the declared type on the record and the download route echoes it |
| Which files are accepted | The extension is the primary filter and the sniffed bytes are the confirmation | The declared content type alone — browsers declare inconsistent types for office documents, so a strict declared-type allowlist would refuse legitimate uploads | the upload route's classification branches on the declared type today |
| Where the production configuration check runs | At the bootstrap, before the server listens | At first use — a deployment that starts without a secret serves broken sessions for its whole lifetime | the bootstrap is the only point at which "the process is running" is decided |
| How the secure cookie attribute is decided | It follows the environment, defaulting to true in production and configurable for a plain-HTTP development setup | A separate switch alone — a switch nothing documents is a switch nobody sets | the current switch appears in no example file and no configuration module |
| Which headers to set | A content security policy, the MIME-sniffing refusal, the framing refusal, and a referrer policy | The full default set of the header package — the default includes directives that would break the application's own fonts and embedded video, so the policy is written out explicitly | the client loads fonts from a third-party host and embeds a video frame |
| How a formula-leading value is neutralised | Prefix the cell with a single quote, which every spreadsheet program treats as a text marker and which is not displayed | Strip the leading character — this changes the value the teacher reads; prefix with a tab — the prefix is not reliably honoured across spreadsheet programs | the cell-escaping function already handles the characters that break the file's structure, and the formula characters are the ones it does not |

## Risks & Concerns

| Concern | Impact | Mitigation |
| -------- | ------ | ---------- |
| A content security policy written from scratch breaks a page feature that is hard to notice | A missing font or a blocked embedded video, noticed by users rather than by the build | The policy names every host the client actually loads from, and the change is verified in the browser harness, which reports blocked requests |
| The rate limit refuses a legitimate burst | A teacher generating many resources in one session is refused mid-task | The ingestion allowance is generous and per-user rather than per-request, and every refusal carries a retry-after delay the client can honor |
| The cross-site check refuses a legitimate non-browser client | An integration script calling the API directly is refused | A request carrying neither origin nor referrer is permitted outside production, and the permitted-origin list is configurable |
| Making password verification asynchronous changes the call shape of four call sites | A route that awaited the old synchronous call now awaits a promise, and a missed `await` would silently succeed | Every call site is updated in the same commit, and the authentication routes are covered by the suite |
| Blocking private addresses breaks an operator's legitimate internal ingestion target | A private document server can no longer be ingested | The blocklist is unconditional here; the operator need does not exist today, and a trusted-source exception is available as a later, explicitly scoped change |
| Sniffing a file's type rejects a file the browser labelled correctly | An upload is refused that previously succeeded | The extension is the primary filter, so the sniffed bytes only confirm or correct the kind, and the sniffed type is used for serving rather than for eligibility |
| In-process rate limit counters do not survive a restart | A caller can reset their allowance by triggering a restart | Restarting the server requires deployment access; a shared store is a deployment-feature concern |
| The address fallback bucket becomes a shared denial of service | An attacker exhausting the address allowance refuses every unauthenticated caller behind the same address | The authentication allowance is generous relative to human sign-in frequency, and the user-keyed limit applies as soon as a caller signs in |
