# Authentication provider isolation (Phase 2C-2A)

Phase 2C-2B adds an isolated, offline-tested HTTP adapter described in
[CLOUDBASE_AUTH_HTTP_ADAPTER.md](CLOUDBASE_AUTH_HTTP_ADAPTER.md). The original
factory and live Firebase wiring remain unchanged. The interface-only statements
below record the Phase 2C-2A scope; they do not claim the newer adapter is wired
into production.

## Scope and status

This is an offline foundation, not an authentication migration. Existing Firebase
login, session Cookie, logout, route guards, consent services, Firestore access and
the public Qwen Demo remain unchanged. Nothing in the live application imports
these modules. No SDK dependency, HTTP request, Cookie, session table, database
migration or cloud configuration is introduced.

## Modules

| Module                                   | Responsibility                                                                    |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| `src/server/auth/providers/contracts.ts` | Minimal identities, login proofs, errors, provider and future session interfaces  |
| `src/server/auth/providers/config.ts`    | Server-only deployment configuration and combination allowlist                    |
| `src/server/auth/providers/firebase.ts`  | Firebase adapter and asynchronous loader interfaces only                          |
| `src/server/auth/providers/cloudbase.ts` | CloudBase adapter, asynchronous loader and future token lifecycle interfaces only |
| `src/server/auth/providers/factory.ts`   | Deferred selected-loader invocation and result isolation checks                   |

All modules use `server-only`. Provider SDKs and databases are not imported. The
factory receives trusted server composition callbacks; a future callback may use
`import()` to load its adapter. Constructing the factory loads neither adapter.
There is intentionally no default live loader. Calling a provider without its
loader produces `AUTH_ADAPTER_NOT_IMPLEMENTED`, never a synthetic success or
fallback to Firebase. A loader failure is not automatically retried or cached.

## Deployment configuration

These names are reserved for this foundation; they do not currently switch the
website. No production environment setting should be changed for this phase.

| Variable                   | Meaning/default                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| `AUTH_PROVIDER`            | `firebase` if absent; otherwise exactly `firebase` or `cloudbase`                            |
| `DATA_BACKEND`             | `firestore` if absent; otherwise exactly `firestore` or `postgres`                           |
| `FIREBASE_PROJECT_ID`      | Firebase project; falls back to `GCLOUD_PROJECT`, then the existing `mindtrace-demo` default |
| `CLOUDBASE_AUTH_ENV_ID`    | Required nonempty CloudBase environment identifier when explicitly selected                  |
| `CLOUDBASE_AUTH_REGION`    | Required region identifier, for example `ap-shanghai`                                        |
| `CLOUDBASE_AUTH_CLIENT_ID` | Required nonempty configured client identifier; not a client secret                          |

Only Firebase + Firestore and CloudBase + PostgreSQL are allowed. Selecting
CloudBase without explicitly selecting PostgreSQL fails closed. Empty, unknown,
whitespace or malformed selectors are errors, not defaults. Stray CloudBase
settings do not enable CloudBase. APP_MARKET, AI_PROVIDER, locale, IP and HTTP
parameters are not authentication selectors. Unselected-provider settings are not
required, preserving deployment isolation.

Firebase issuer is `https://securetoken.google.com/<projectId>`. CloudBase mapping
issuer is `cloudbase:<region>:<environmentId>`, derived from validated deployment
components, not a free-form override, request or decoded JWT. This CloudBase issuer
is an application identity namespace, NOT a claim that the upstream token uses
that exact JWT `iss`. The future adapter must independently validate the actual
upstream environment, audience/client, token kind, expiry and revocation semantics.

Configuration parsing is explicit and performs no import-time reads. It selects
only the required values and never returns raw environment data or validation
issues. The legacy Firebase demo-project fallback is preserved for compatibility;
it is not sufficient approval for production. Explicit project configuration and
production emulator rejection still need review before live wiring.

## Identity and adapter contract

`verifyLoginProof` accepts a strict discriminated Firebase ID-token proof or
CloudBase access-token proof. No email, UID, appUserId or extra claims are accepted.
This is a future token-exchange boundary, not an implemented OTP/password flow.

An adapter must authenticate the credential before returning
`VerifiedAuthIdentity`: the existing `(provider, issuer, subject)` tuple plus
`authenticatedAt` and `expiresAt` in integer UTC seconds. Shape parsing and the
TypeScript brand are not cryptographic proof; mock adapters are only for tests.
The factory checks the selected adapter name, provider, exact deployment issuer,
strict result shape, future authentication time, expiration and cancellation.
It returns a frozen result/identity tuple without provider bodies or profile data.
It forwards AbortSignal but does not yet implement a network deadline: the future
HTTP adapter must supply finite transport deadlines and cleanup.

`SessionIdentity` adds an `appUserId` obtained from the trusted IdentityRepository,
not from the proof. Parsing a session shape cannot replace a verified session
store. The session manager interface is only a design boundary; it issues no
Cookie and has no implementation. Refresh/revoke interfaces contain sensitive
server-only token fields; they must never be serialized to logs or public APIs.

## PostgreSQL integration boundary

The existing IdentityRepository remains authoritative for atomic account/mapping
creation and full-tuple conflict resolution. Preserve Firebase legacy UID mapping;
new CloudBase accounts use server-generated `cn_<UUID>`. Never merge by email or
bare subject, and never reactivate deletion-requested accounts. AccountRepository
continues to own current base consent and separate optional AI consent.

No adapter here accesses a repository. Future orchestration must validate proof,
resolve/provision identity, check account state and consent, then create a session.
Application and identity database roles remain separate. The allowlist is a
configuration guard, not a database connection or automatic repository selector.
Existing services still directly depend on Firebase/Firestore; connecting only
this factory would NOT complete a China authentication/data migration.

## Errors and privacy

Fixed codes distinguish configuration errors, absent adapters, invalid proofs,
identity mismatch, expiration, revocation, timeout, rate limiting and unavailable
providers. Only actual `AuthProviderError` instances with allowlisted codes retain
their classification; arbitrary provider exception objects are unavailable.
Errors are recreated without original messages, causes, bodies or custom fields.
No new module emits logs, so no credentials, input, token, email or SQL parameters
are logged. Mapping vendor-specific errors is a future adapter responsibility.
No HTTP error response format is changed by these internal errors.

## Offline acceptance and limitations

Run `pnpm test:unit` (or the focused
`pnpm exec vitest run tests/unit/auth-provider-contracts.test.ts`). Tests cover
default behavior, both allowed combinations, denied combinations, missing and
malformed settings, issuer binding, wrong provider/project/environment, strict
proof/result fields, expiration, cancellation, lazy loading, absent/failed loaders,
no automatic fallback/retry and sanitized errors. Static assertions check the new
server-only modules have no SDK, HTTP or database initialization and the old login
path does not import them. All identities/credentials in tests are synthetic.

Not verified or implemented: CloudBase HTTP/SDK interoperability, email delivery,
OTP/password login, real token signature/audience/kind checks, real revocation,
refresh rotation, session persistence, CSRF integration, Cookie isolation,
account deletion execution and end-to-end China data routing. No live auth or
database tests are authorized in this phase.

Local verification: the new suite passed 52/52 and the full offline unit suite
passed 694/694 across 46 files. Format, lint, TypeScript and `git diff --check`
passed. The initial focused run failed before collecting tests because the host
temporary-cache rename failed; rerunning with process-local TEMP/TMP pointing to
an ignored repository temporary directory resolved that infrastructure issue.
No test assertions, retry settings or global environment settings were changed.

## Next implementation authorization

First implement an injected HTTP transport for CloudBase only, against a fixed
deployment-owned endpoint. Confirm official API/token schemas for the selected
authentication generation before writing requests; do not infer user identity
from unverified JWTs, administrator profile lookups or service-account tokens.
Mock successful verification, wrong environment/client, disabled/expired/revoked
users, malformed bodies, 401/403/429/5xx, network errors, cancellation and bounded
timeouts. Confirm no automatic provider fallback or sensitive output.

Session persistence, refresh locking, Cookie/CSRF integration and live wiring need
separate authorization. Real CloudBase tests require an isolated configured test
environment and explicit permission; no production login switch is implied.

## Local credential-path check

The read-only Git-path check found an untracked Firebase Admin SDK-named JSON file
in the repository root. It is not tracked and is not covered by the current
`service-account`/`serviceAccount` filename ignore patterns. Its content was NOT
read, so whether it contains a real private key is not established. Do not stage
or package it. Moving/protecting the file or changing ignore rules requires a
separate deliberate action; no credential or ignore file was modified here.
