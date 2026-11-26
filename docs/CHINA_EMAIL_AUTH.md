# China email authentication: isolated phase 2C-2D

## Status and isolation

This is server-only isolated implementation, not a production authentication switch.
No page, Next.js API route, Firebase login/session, Firestore, Qwen Demo, locale
routing, cloud configuration or database migration has been changed. No new
dependency, environment variable, cloud user or real email is created. No real
CloudBase request or new PostgreSQL integration run occurred during development.

Composition is explicit via `createIsolatedChinaAuth`: CloudBase + PostgreSQL is
required; no environment auto-detection, locale/IP selection, Firebase import,
default fetch, provider fallback or route registration exists. Caller must supply
protected keys, trusted repositories, auth SQL, HTTP transport and a trusted
network resolver. The historical Firebase + Firestore deployment remains intact.

## Protocol and identity

Official native Auth HTTP v1 documentation reviewed:

- [Email registration](https://docs.cloudbase.net/http-api/auth/auth-sign-up):
  `/auth/v1/signup` with email and verification_token; optional username/password
  are deliberately omitted. Successful issuance still undergoes introspection,
  fixed client/environment and active end-user profile checks.
- [Email login](https://docs.cloudbase.net/en/http-api/auth/auth-sign-in):
  `/auth/v1/signin` with verification_token.
- [OTP verification](https://docs.cloudbase.net/http-api/auth/auth-verify-verification):
  verification_id + six-digit verification_code yields verification_token,
  not a trusted user ID.

The existing send/introspection/profile paths are reused without changing their
protocol; the current attempt to refetch those three documentation pages timed
out. Their prior reviewed contracts and all behavior remain offline-only until
separately verified in an isolated CloudBase environment. In particular signup
profile ACTIVE versus DEFAULT/PENDING semantics must not be guessed or relaxed.

User explicitly selects signin or signup when requesting a challenge. The intent
and address are encrypted and cannot be replaced when submitting the OTP. A signin
error never triggers registration. No request UID, email-derived account match,
decoded unverified JWT or client appUserId becomes an identity. Only successful
provider verification enters the existing full `(provider, issuer, subject)`
IdentityRepository provisioning transaction. Distinct subjects stay distinct even
when using the same email; repeat verified subjects resolve idempotently.

## Durable challenge lifecycle

Before allocating a challenge, shared PostgreSQL admission limits must pass.
Challenge handle and prelogin nonce are random 256-bit values; only their SHA-256
hashes are persisted. Recipient/network identifiers use deployment-namespaced HMAC.
Email, verification_id, explicit intent, locale/timezone defaults and conservative
expiry are encrypted using an independent AES-256-GCM challenge key. No plaintext
OTP or verification_token is stored. AAD binds purpose, version, handle hash,
prelogin hash, recipient HMAC, environment and client. Max lifetime is ten minutes.

The existing 0002 functions are used without new SQL grants:

1. gateway creates a record and CAS-claims `created -> sending`.
2. Provider send occurs outside SQL; worker replaces encrypted payload using CAS;
   gateway marks sent. Neither send nor verification is retried automatically.
3. Only one request CAS-claims `sent -> verifying`. A known invalid proof restores
   sent and commits a failed attempt; five failures exhaust further attempts.
4. Successful verification transitions to authenticating, calls exactly the
   selected signin/signup method, then validates the verified identity again.
5. Challenge consumption commits BEFORE identity provisioning/session creation.
   If a later database operation fails, start a new login; do not replay the OTP.
   This deliberately does not claim a cross-role transaction spanning remote signup,
   local challenge consumption, account provisioning and session creation.

Timeout/network/unknown outcomes attempt the matching uncertain transition. If
that write cannot be confirmed, the last sending/verifying/authenticating claim
is not reusable by finish. A stale CAS may fail harmlessly; never reset someone
else's winning operation. A remote account may already exist after timeout, or an
unreturned local session may exist after unknown creation commit: no Cookie is
issued on failure, no blind retry is made, and later explicit signin/local expiry
and reviewed cleanup are required. Not all remote operations are reversible.

`AuthConnectionPool` adds only five allowlisted existing calls with their existing
gateway/worker ACLs. Challenge composite reads are projected to JSON with version
explicitly cast to text, preserving int8 precision. Roles still have no direct
authentication table access, no role switching and no privilege elevation.

## Limits and network trust

PostgreSQL consume_limit commits each atomic counter result before returning denial.
Rejected requests remain counted (saturating at cap+1 per existing SQL semantics).
Preallocation admission covers trusted network and deployment-global buckets.
Provider operations additionally cover recipient, network, client and global
hourly quotas. No in-process Map or new service provides production limits.
Partial multi-bucket consumption is intentionally conservative, not refunded.
Database/configuration errors fail closed. Policies/keys must match on all instances.

No X-Forwarded-For parser or fallback is supplied. Request lacks independently
verifiable peer metadata: production composition MUST provide a CloudBase-aware
resolver using documented, non-client-overridable ingress provenance. Blindly
reading forwarded headers is prohibited. Missing/empty resolver results stop
before writes/email. The test resolver is synthetic and is not production proof.
External request-volume controls and scheduled expired-record cleanup are still
required before public exposure; PostgreSQL operation limits are not a full WAF.

## Cookie, CSRF and admission

Unregistered handler functions: begin, send, verify, session, touch, logout.
There are NO new public URLs. All require POST, exact configured HTTPS Origin,
matching request URL origin and no cross-/same-site Fetch Metadata. Strict JSON
inputs are capped at 2 KiB and five seconds; no arbitrary endpoint/issuer is accepted.
Registration does not imply adulthood, product/privacy consent or AI consent.

Cookies are independent from Firebase: **Host-mindtrace-cn-prelogin (ten minutes)
and **Host-mindtrace-cn-session (at most the absolute session expiry). Both are
HttpOnly, Secure, SameSite=Strict, Path=/, with no Domain attribute. Duplicate or
malformed target cookies are rejected. Session creation always generates a fresh
handle, never reuses the prelogin or a browser-supplied session identifier.

Login mutations require a signed HMAC CSRF header bound to prelogin, purpose,
deployment, origin and timestamp. Session mutations bind it to the session handle.
The read-only POST session method bootstraps a new CSRF token only after Origin
and server session verification; it does not require an old CSRF token. No CORS
allow-origin response is added. These are opaque database session Cookies, not
Firebase Cookies or browser-visible CloudBase tokens. No real browser cookie was
issued during development; tests inspect synthetic Response headers only.

Local session verification uses 0003 owner/deployment/expiry/revocation gates and
current AccountRepository access snapshots. `authorize` enforces current adult,
product/privacy and independent AI versions, returning server scope only. An AI
refusal never blocks valid basic access. Touch cannot extend absolute expiry;
logout succeeds only after local SQL revocation. It does NOT revoke upstream
CloudBase tokens or implement immediate remote-account-block propagation.
Authorization is per request, not a reusable credential. Future business writes
must preserve their transaction-level deletion/ownership checks; a prior session
snapshot is not a lock spanning another repository transaction.

Public failure text is uniform AUTHENTICATION_FAILED, with 429 for quotas and 400
otherwise. No account-existence branch, raw error, SQL, email, OTP, token or key is
returned/logged. This is not a claim of constant-time response behavior.

## Tests and execution boundaries

Offline checkpoint: 949/949 tests across 61 unit-test files passed; formatting,
Lint, TypeScript, PowerShell syntax and diff checks passed. This adds 35 offline
assertion cases over the 914-test baseline. No newly prepared real database test
was executed; do not count mocked SQL/HTTP tests as PostgreSQL or CloudBase proof.

Ordinary tests are offline: `pnpm test:unit`, format:check, lint, typecheck and
git diff --check. Fakes explicitly model SQL/HTTP for tests only; their maps do not
implement production storage. Unit coverage includes explicit signup/signin bodies,
subject/client/environment checks, replay and concurrent consumption, failed OTP
budget, CSRF, expiry, Cookie fixation/duplicates, local revocation, independent
consents, cross-subject isolation, database/provider failure, AEAD/AAD integrity,
body deadlines, HMAC namespaces and sensitive-data exclusion.

Prepared (NOT run in this phase):

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -ChinaEmailFlow
```

The existing six passwords are entered once through masked prompts. No reset,
new role, membership change, credential-file read or persistent key is needed.
The default launcher still runs only the earlier Session suite. The explicit flag
selects `vitest.postgres-china-auth.config.ts`, retry 0, fixed target only:
PG16.16 at D:\MindTraceLocal\postgres16-test\data,
127.0.0.1:55432/mindtrace_schema_test. All nine tables must be empty; all three
recorded/file migration hashes and all six roles must pass. This new test requires
already-installed 0003 and never applies/down/rebuilds any migration.

The prepared suite combines actual auth/core pools, identity/account repositories,
encrypted challenges, shared SQL quotas and Cookie orchestration with simulated
CloudBase HTTP. It tests signup/signin, consent, duplicate OTP winner, persisted
failure budget, quota denial and local logout. It records fixed case/status codes
in `.tmp/postgres-china-auth-<run>.json`. It does NOT claim observed blocking PID
edges; the flag lockWaitObserved remains false. The two earlier 0003 race edges
are historical coverage, not evidence this new suite has run.

On complete success delete only accounts, challenge hashes and quota keys captured
from this invocation, then verify nine empty tables. On failure preserve data and
evidence, do not remove unknown rows. The launcher always attempts normal shutdown
and checks PID/listener. Test keys exist only in memory. Failed-run encrypted data
may become undecryptable after process exit; review ownership before later cleanup.

## Before real CloudBase or public deployment

Consumed challenges still contain encrypted address metadata. Existing SQL cleanup
removes challenges only after expiry plus 24 hours, and no scheduler is enabled by
this change. Do not claim immediate data deletion after OTP use or account deletion;
review this retention and anonymous challenge cleanup before any public activation.

- Separate explicit authorization and isolated environment/client/recipient, no
  production accounts. Enable and budget email verification; confirm costs/quotas
  in the console rather than assuming free delivery.
- Validate native endpoint routing, signup and existing-user semantics, token
  lifetimes/scopes/profile state and captcha/error forms. Do not relax validation
  for DEFAULT/PENDING profiles without reviewed protocol evidence.
- Run the prepared PostgreSQL suite and inspect cleanup evidence. Current real
  database coverage is the previous 0003 Session suite only (12 groups, two observed
  lock edges, six logins, verified migration registration/cleanup/shutdown).
- Configure stable protected purpose-specific 256-bit session/challenge/HMAC keys
  on every instance. The isolated factory rejects key reuse. No secret loader,
  production keyring distribution, persisted key generation or rotation manager
  is supplied here; the factory currently accepts one version, so planned rotation
  must retain required historical session/challenge keys before activation.
- Implement and verify trusted ingress provenance, outer abuse controls, cleanup,
  CSP/frontend error states, and reviewed consent/business transaction wiring.
- Real refresh, upstream revoke, registration UI, mounted APIs and production
  auth activation are NOT included. No locale-based switch or Firebase fallback.

This phase is an isolated development foundation, not production readiness or
authorization to change the existing website authentication.
