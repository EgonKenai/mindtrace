# CloudBase Auth HTTP adapter (Phase 2C-2B)

Latest isolated integration preparation and official-protocol review:
[2C-2F runbook](CLOUDBASE_AUTH_INTEGRATION_PREPARATION.md). The real PostgreSQL
mock-provider browser run has now passed; real CloudBase protocol, mail delivery
and environment authentication mode remain unverified. Historical checkpoints
below are not evidence of a production runtime or real refresh/signout support.

## Status and boundaries

This is a server-only, dependency-injected adapter, tested entirely offline. No
live login route, Firebase adapter, Cookie, protected page/API, Qwen Demo,
PostgreSQL repository or migration is changed. The factory still has no default
CloudBase loader. Nothing automatically activates authentication through an
environment variable in the current website.

No SDK or other dependency is installed. All tests use fictional data and mock
Response objects; no account is created and no verification email is sent.

## Official API evidence

Reviewed the CloudBase **native Auth HTTP v1** documentation on 2026-11-21. Do not
substitute the Web v4 default GoTrue API or older administrator SDK examples.

| Method | Endpoint                       | Implementation / official reference                                                                                                                |
| ------ | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/auth/v1/verification`        | `sendEmailCode`: `{email, target: "ANY"}`; [send verification](https://docs.cloudbase.net/http-api/auth/auth-send-verification)                    |
| POST   | `/auth/v1/verification/verify` | `verifyEmailCode`: `{verification_id, verification_code}`; [verify code](https://docs.cloudbase.net/http-api/auth/auth-verify-verification)        |
| POST   | `/auth/v1/signin`              | `signInWithVerificationToken`: `{verification_token}`; [sign in](https://docs.cloudbase.net/en/http-api/auth/auth-sign-in)                         |
| POST   | `/auth/v1/signup`              | Isolated 2C-2D `signUpWithVerificationToken`: `{email, verification_token}`; [registration](https://docs.cloudbase.net/http-api/auth/auth-sign-up) |
| GET    | `/auth/v1/token/introspect`    | Check the exact bearer token, client, user subject and scope; [introspection](https://docs.cloudbase.net/http-api/auth/auth-token-introspect)      |
| GET    | `/auth/v1/user/me`             | Check the same subject and active, non-admin profile; [current user](https://docs.cloudbase.net/http-api/auth/user-me)                             |

Every endpoint includes the configured `client_id` query parameter. Hostname is
derived ONLY from validated deployment configuration:
`https://<CLOUDBASE_AUTH_ENV_ID>.api.tcloudbasegateway.com`. Region belongs to the
trusted identity namespace; it is not a user-supplied hostname. Real environment
routing and native authentication generation must be confirmed before live use.

The email-verification response supplies `verification_token`, not a user identity.
Sign-in supplies Bearer access/refresh tokens, `expires_in` in seconds and `sub`.
The adapter checks the resulting access token through introspection AND user/me
before returning a minimal identity. No profile, email or raw body is returned.
The token values returned by sign-in are sensitive server-only results, NOT a
public API response. Do not serialize the entire result or attach it to errors.

## Time and identity correctness

The documented introspection response has token type, client, subject and scope;
invalid, expired or revoked tokens may return `{}`. It does **not** document a
login/authentication timestamp or expiry timestamp. Therefore the adapter does
not decode unverified JWTs, invent a token lifetime, or claim an empty response
proves specifically expiration rather than revocation.

For a new verification-token sign-in, `authenticatedAt` is the server time just
before sign-in; expiry is that conservative start time plus the authoritative
`expires_in`. The adapter checks expiry again after the profile request, so time
spent on requests cannot extend the lifetime. Verification-token validity does
not establish an application session or consent.

For `verifyLoginProof`, the caller must inject a **trusted server-side**
`CloudBaseTokenMetadataResolver`. Records contain a SHA-256 token fingerprint,
environment, client, subject and issuance/authentication/expiry metadata from an
actual verified issuance or session store. Lookup uses only the fingerprint, not
an email or browser-provided appUserId. Missing resolver is a configuration error;
missing/invalid metadata is rejected. No metadata cache/store is implemented.
This deliberately does not support exchanging arbitrary external access tokens
without trustworthy time metadata. Future refresh must retain the original
authentication time; refreshing a token is NOT recent reauthentication.

Introspection client and subject must match trusted metadata. Only user scope is
accepted; anonymous/admin/service-account scopes are rejected. Profile subject
must match introspection and metadata. Only ACTIVE profiles are currently
accepted; BLOCKED/PENDING/DEFAULT are rejected until their intended semantics are
explicitly verified. An explicit non-generalUser internal type is rejected.
The configured application issuer is never read from a request/JWT/profile.

## Transport, failure and privacy controls

- HTTP transport is mandatory constructor injection. The optional fetch wrapper
  also requires an explicitly supplied fetch implementation; imports do not send
  requests. Tests never supply a real network transport.
- Fixed endpoint union, strict input objects, bounded tokens, email and six-digit
  code validation prevent clients from supplying URL, issuer, UID or appUserId.
- Fetch uses redirect:error, credentials:omit, no-store and no-referrer. Redirects
  and unexpected response URLs are rejected. No credential is placed in a URL.
- Default **10-second overall operation deadline**, configurable only through
  trusted constructor options between 100 ms and 15 s. It includes limiter/store
  waits, every HTTP step and body reads. AbortSignal is forwarded; a race bounds
  even a transport ignoring cancellation. Response streams are cancelled on abort
  or excessive size. A timeout does not prove an upstream email/sign-in was undone.
- JSON only, at most 32 KiB, valid UTF-8 and endpoint-specific schemas. Only
  allowlisted fields leave parsing. Additive profile fields are discarded, not
  returned or logged. Malformed success bodies fail closed.
- No retries, provider fallback, refresh request, administrator credentials or
  API-key authentication. Timeout/network/5xx remain safe fixed errors. 429,
  resource_exhausted and captcha_required map to AUTH_RATE_LIMITED. Captcha
  handling itself is not implemented; do not bypass it or automatically resend.
- Account-not-found, blocked-user, already-exists, bad-code and other 4xx errors
  map to AUTH_INVALID_PROOF. Explicit allowlisted token-expired/revoked codes can
  retain their fixed category. No exception message, response description,
  numeric vendor payload or cause is propagated.
- The adapter emits **no logs**: no email, OTP, token, refresh token, Cookie,
  profile, raw exception, request body or provider response is logged.

## Abuse prevention and anti-enumeration

`CloudBaseAuthRateLimiter.consume` is a contract for an atomic shared limiter.
All send/verify/login calls require it and fail before HTTP when absent, denied or
unavailable. No process-local Map, fake production limiter or new database table
is supplied. Keys must be derived by trusted server code (for example HMACs of
normalized address and trusted network identity), not passed through from an
untrusted caller. Request identity extraction and key derivation are not implemented.

Use `target: ANY`, discard `is_user`, expose no account-existence branch, and map
enumerating errors uniformly. This is not a claim of constant-time responses.
Before public exposure, implement shared atomic quotas for recipient/network,
challenge attempts, environment-wide sends, cooldowns and upstream email budgets.
Bind each challenge to its email/purpose/environment/client/expiry in trusted
storage, add CSRF controls and approved public response mapping. These are
**production blockers**, not optional workarounds. There is no public endpoint
for this adapter in this phase.

## Explicitly unimplemented

- The original phase-2C-2B adapter was signin-only. Phase 2C-2D adds explicit
  registration using the documented email + verification_token request and the
  same issuance/introspection/profile checks. It never retries signup on signin
  failure or merges by email. Actual CloudBase signup remains unverified.
- Isolated persistent sessions, challenge/rate storage and Cookie/CSRF handlers
  are now available in `CHINA_EMAIL_AUTH.md`; no public route or existing login
  path imports them. Production activation, trusted proxy integration and real
  email/registration validation remain blocked pending isolated acceptance.
- Refresh and logout/revocation HTTP requests. `CloudBaseTokenLifecycle` remains
  an interface only. Official [refresh](https://docs.cloudbase.net/http-api/auth/auth-grant-token)
  rotates refresh tokens immediately; [signout](https://docs.cloudbase.net/http-api/auth/auth-sign-out)
  invalidates upstream state. Do not retry these blindly or claim local logout
  exists just because a method signature exists.
- PostgreSQL identity/account provisioning or consent changes. Repeated proof
  verification returns the same identity tuple, not a new appUserId; repository
  idempotency remains the existing repository's responsibility. OTP replay is
  not made idempotent: single-use credentials must remain single-use.

A separately reviewed PostgreSQL session store is recommended for the future
BFF: hashed opaque session handles, encrypted upstream credentials, expiry,
revocation, environment binding and serialized refresh. Challenge and rate-limit
storage also require a reviewed design. None of the existing five tables or
migrations is changed here.

## Offline verification and live-test prerequisites

Local verification completed: 70 new HTTP-adapter tests passed; all 764 offline
unit tests passed across 47 files. TypeScript and formatting checks passed. No
real authentication request, verification email or database connection was made.

Run `pnpm exec vitest run tests/unit/cloudbase-http-auth.test.ts` or the complete
`pnpm test:unit`. Mocks cover endpoint/body contracts, fixed config, recipient
enumeration stripping, client/environment mismatches, malformed and blocked user
responses, subject consistency, token expiry, replay-independent stable identity,
rate-limit fail-closed behavior, 400/401/403/404/429/5xx, malformed/oversized JSON,
network exceptions, caller cancellation and stalled transport/body/limiter waits.

Live testing requires separate permission: isolated Shanghai CloudBase environment,
confirmed native authentication API generation, enabled/configured email channel,
approved synthetic test account/recipient, client settings and billing/quotas.
Confirm actual scopes, ACTIVE/default state semantics, expiration and revocation,
hostname routing, HTTP error forms and email delivery. No real credential, email
or user creation is authorized by this phase. Live integration must not start
until shared abuse controls and challenge binding are reviewed.

## Credential protection

Only path and Git metadata were inspected. The root Firebase Admin SDK-named JSON
was untracked and not ignored. `.gitignore` now contains its exact root filename
plus `*-firebase-adminsdk-*.json`; Git tracking remains absent and check-ignore
matches. File content was not inspected, copied, moved or deleted. Git ignore is
not an access control or proof that old ZIPs are safe: archive exclusion and any
historical credential exposure require a separate review. No archive was opened
or rebuilt for this task.
