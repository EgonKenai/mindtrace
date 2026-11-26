# China isolated HTTPS browser acceptance

## Scope and runtime proof

This is a closed local test tool, not production China authentication enablement.
The test entry explicitly installs a frozen runtime registration on Node `process`
under a symbol, bound to the installing PID. Separately compiled modules in that
same process resolve the same registration. No visibility across workers, child
processes or VMs is assumed: an unregistered execution context fails closed.

Access additionally requires all existing test/provider/backend gates. A request
cannot install a runtime, select a provider/database or provide a trusted user ID.
Ordinary Next production configuration remains disabled. No Firebase fallback is
introduced. The page meta and API header carry only a random, non-authorizing
diagnostic identity with the PID, never a session identifier or credential.

The actual compiled page/API handshake is tested over HTTPS, not inferred from
source imports, matching PIDs alone, or server startup.

## Isolated build and HTTPS

`scripts/china-browser-build.cjs` stages allowlisted source/config/public files in
an ignored `.tmp/cn-browser-*` directory. It does not copy environment files,
service-account credentials or deployment builds. A minimal child environment
excludes cloud secrets, proxy settings and PostgreSQL passwords during the build.
The ordinary `.next` is not replaced. Source fingerprints guard reuse of a
successful staged build. Dependencies reuse the existing local node_modules;
there is no dependency installation.

The staged App Router includes root layout, the original China pages/API and the
unchanged Firebase entries endpoint used for negative cookie-isolation testing.
It is not a full international-app build. A fresh full Webpack build encountered
an existing non-route `handleCreateSession` export in the Firebase session route;
that production route was not modified or accepted by disabling type validation.

The staged Next config alone enables `skipMiddlewareUrlNormalize`: Next otherwise
normalizes 127.0.0.1 to localhost and breaks exact HTTPS Origin comparison. The
original Origin/CSRF decisions and production Next config remain unchanged.

The custom HTTPS server binds only `127.0.0.1:9443`, rejects other peers/hosts and
discards incoming forwarded headers. A self-signed certificate/private key is
generated with the existing bundled PowerShell 7/.NET runtime, transferred through
a captured pipe and kept in memory. No certificate store is changed; no private
key file is created. The bundled PowerShell path is explicit and must be reviewed
if that local runtime moves; there is no automatic download/install fallback.

The test Node process permits outbound TCP only to 127.0.0.1 ports 9443 and 55432.
Playwright uses installed Chrome, no download, and blocks browser destinations
outside the fixed HTTPS origin. Its certificate exception is confined to that
test context. Provider HTTP is an injected mock, never real CloudBase. Test AES,
session, challenge and HMAC keys are generated only in the test process.

## Run locally

Use an ordinary PowerShell window you opened yourself:

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -ChinaBrowser
```

The launcher first validates the compiled HTTPS probe with no database access.
Then enter the six EXISTING local test passwords at hidden prompts; no passwords
are reset, saved, printed or placed in command-line arguments. Do not send them
in chat. The existing launcher starts only the fixed stopped instance, verifies
each login and stops on authentication failure without retry or reset.

Target: PostgreSQL 16.16, `D:\MindTraceLocal\postgres16-test\data`,
`127.0.0.1:55432/mindtrace_schema_test`. Both ports must be free before startup.
Database preflight requires all nine tables empty, exact 0001/0002/0003 migration
file and registration hashes, fixed role memberships with no unexpected role
privileges, and the suite advisory lock. No migration is applied by the browser
runner. Unknown data or failed checks stop execution.

Full mode composes the existing real PostgreSQL account/identity repositories and
gateway/worker SQL function pool. No fake SQL store substitutes for PostgreSQL.
Only upstream CloudBase is simulated, with fictional `example.invalid` addresses
and a fixed mock OTP that is not available in a production provider.

## Assertions and evidence

The runner drives Playwright's Node API, rather than the old Playwright Test CLI
configuration. It runs serially, with retries=0, and records named stages, not a
Playwright Test test-count report. No screenshots, videos, traces, emails, OTPs,
cookies, tokens, raw SQL errors or provider bodies are written to evidence.

The full scenario covers explicit signup/signin, anonymous protection, basic
consent and optional AI refusal, China-only redirects, browser session cookie
attributes, Origin/CSRF rejection, OTP replay/failed-attempt limits, persistent
send limits, cross-user owner rejection, deletion protection, logout and reuse of
an invalidated old session. The real unchanged Firebase entries handler must
reject a China session cookie. A synthetic Firebase-named cookie must not
authenticate China routes; a genuinely signed live Firebase token is not used.

Latest completed no-database probe:
`.tmp/china-browser-728cdc20-82be-4247-bb27-ca00a8b6c3fe.json`.
Nine stages passed, process exit 0, HTTPS closed, zero real CloudBase calls.
These stages include build/server/browser startup and must NOT be reported as
nine complete authentication E2E cases. Actual compiled page/API identity,
prelogin Secure/HttpOnly/SameSite=Strict cookies, Origin/CSRF denial before SQL,
default Firebase deny and uninstall-with-flags deny were observed.

The subsequent full PostgreSQL browser execution has now been reviewed:
launcher `.tmp/postgres-auth-launch-144b596b284d45b7ab8a2b459e7536de`,
browser `.tmp/china-browser-191442c1-cbe2-470e-b7ae-8375a6554939.json`.
All six logins passed. One full invocation exited 0, retries=0; all 25 named
stages passed, zero failed/not-covered stage records. This includes setup stages,
not 25 independently reported Playwright Test cases. Runtime identity matched
across installer, compiled page and API. `databaseCleanup=true` confirms the
runner's ownership checks and final nine-empty-table assertions passed;
`listenerClosed=true`, launcher `Stopped=true`, the matching PostgreSQL shutdown
log marker and a subsequent no-listener/no-PID check confirm normal shutdown.
There was no new database connection during this evidence review.

This run used only mock CloudBase. It does not prove real mail delivery,
upstream expiry/refresh/signout, valid signed Firebase-token handling, production
proxy provenance, or real database lock waiting. The no-page-error assertion
monitors the primary page; it is not a complete console audit of every context.
The launcher does not persist an explicit child-evidence UUID link: association
uses the matching completion time, full-mode marker, exit 0 and adjacent probe
record. This is a traceability limitation, not grounds to claim additional tests.
Offline checks at this checkpoint passed 969/969 unit tests, Lint and TypeScript.

Each invocation writes `.tmp/china-browser-<UUID>.json`; the PowerShell launcher
also writes its own `lifecycle.json` in a fresh evidence directory. Earlier failed
probe/build evidence is preserved. Success cleans only captured test-owned
account IDs, challenge hashes and rate-limit bucket keys after ownership checks,
then asserts all nine tables are empty. Failure preserves data for review. Pools,
browser and HTTPS are closed in finally; the launcher normally stops its own
PostgreSQL and checks PID/port status. Do not infer cleanup or shutdown without
reading the corresponding result fields.

## Still outside acceptance

Real CloudBase signup/mail/token semantics, production proxy provenance,
production key custody/rotation, public deployment and international full-app
regression acceptance remain separate gates. Do not enable public email sending,
reuse test keys or deploy this harness as an authentication runtime.
