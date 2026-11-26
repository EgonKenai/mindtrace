# Auth storage behavior test tools (2C-2C-3A)

## Authorization and status

Tools were developed and checked offline only. PostgreSQL was NOT started or
contacted. Phase 3A changed no migration. The subsequent 3B correction changes only
undeployed 0002 and its directly related tests/docs, not runtime source, Cookie,
API or cloud configuration.
Prepared cases are not passing database evidence. The earlier 787 unit results
proved neither SECURITY DEFINER behavior nor concurrency.

Offline verification: 23 new tool checks and all 810 unit tests pass (49 files).
TypeScript, formatting and lint checks pass. No real behavior case has run.
Early source-check failures caused by whitespace-sensitive assertions were fixed
by normalizing formatting; no database behavior expectation was weakened.

Phase 3B verification: all 812 offline unit tests pass, including two additional
SQL source checks for initial/rolling time bounds and minimal reversible USAGE
grants. Real expiry, deletion and revocation touch rejection assertions are
prepared but have NOT executed against PostgreSQL.

## Source-review findings and 2C-2C-3B correction

1. The original creation-based 24-hour CHECK conflicted with rolling touch.
   Phase 3B changes it to last_seen_at + 24 hours, keeps initial idle validation
   separately in create_session, and uses one captured timestamp per write.
   Renewal must remain below the immutable absolute deadline. Real tests now
   assert renewal beyond the creation-day bound, absolute capping and rejection
   after revocation, plus initial 25-hour rejection. No real test has run.
2. Gateway now receives core Schema and app_user_id domain USAGE required by its
   create_session signature. Worker still receives no core Schema access. No
   runtime raw table or extra function privileges are added. Down reverses the
   added grants. Actual role behavior still requires the prepared live tests.
3. SQL cannot authenticate a deployment client. A trusted gateway can supply
   another syntactically valid client_id; relational constraints do not prove it
   is a configured CloudBase client. Wrong identity/environment is tested as an FK
   failure; verified client binding remains an application obligation.

## Entry point and prerequisites

### Batch authorization: interactive local launcher

The launcher now verifies all six supplied passwords through independent pg
connections before starting Vitest, in the displayed password-role order. It
requires SCRAM/reject-only host HBA rules to avoid mistaking trust authentication
for a successful password check. Admin additionally checks the fixed directory;
all six check the loopback/database/version/current role and expected privilege
attributes. One failure stops immediately, without password reset/retry or fixture
writes. `login-verification.json` in the launcher run directory records only fixed
role names, statuses and allowlisted SQLSTATE; later roles remain not_attempted.
This new verifier does not query password hashes or read credential files.

For the current preserved roles, use the original creation manifest:

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-auth-local.ps1" -AuthorizeLocalDatabase -ResumeRun cb4af76bd2824feb8d9e495e5d2f6d65
```

Enter the six existing passwords in the hidden prompts; no role password is reset
in resume mode. If the app-test login still returns 28P01, stop and inspect the
fixed role label. A future separately authorized reset must use psql's interactive
`\password mindtrace_local_app_test` against this same verified local instance,
using the protected admin connection. It must not reset postgres or other users;
never send the password in chat, SQL arguments or logs. This reset is NOT run by
the launcher or by the login verifier.

### Explicit single-role reset authorization

### Remaining-password batch (explicit authorization only)

Use `-ResolveRemainingPasswords` with the original ResumeRun manifest, WITHOUT
`-ResetLocalAppPassword`. Existing postgres and the successfully reset app password
are entered but never reset. Diagnosis tests all six named passwords once, continuing
only after 28P01 for identity/gateway/worker/PUBLIC. Any protected-login or non-password
failure stops; Vitest cannot start until the complete authentication gate passes.

For each diagnosed 28P01, the launcher checks fixed local-role attributes, exact
membership and visible cross-database usage/dependencies without changing grants.
The operator must explicitly type RESET, then use hidden psql password prompts and
re-enter the new password for immediate single-role verification. A failed new
password is not guessed/retried. Existing successful passwords stay unchanged.
Each reset remains effective even if later work fails; no password rollback is
attempted. These checks do not claim knowledge about unrelated remote deployments.

`login-diagnosis.json` preserves every attempted/unattempted result; per-role
`reset-verification-<fixed role>.json`, final `login-verification.json` and lifecycle
metadata retain the sequence. These files contain no passwords. After all resets
pass, the standard six-login check gates exactly one Vitest behavior run. All
finally cleanup/shutdown and failure-evidence preservation rules remain unchanged.

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-auth-local.ps1" -AuthorizeLocalDatabase -ResumeRun cb4af76bd2824feb8d9e495e5d2f6d65 -ResolveRemainingPasswords
```

The latest reviewed 2ea0e238ec114a53bfd28873f130683f evidence has postgres/app
passed, identity 28P01, other logins not_attempted, zero Vitest invocations and
normal shutdown. No fresh database connection, reset or cleanup was performed
while developing this batch option. Current roles/tables are rechecked by the
interactive launcher before any password change.

### Legacy single-app reset option

The optional `-ResetLocalAppPassword` switch requires ResumeRun and separate user
authorization. It validates the fixed local cluster and unchanged empty Schema,
checks that the existing app login is nonprivileged and belongs only to
mindtrace_app, and rejects visible use/dependencies in another local database.
It cannot prove facts about unrelated remote deployments; no remote connection is
made, and only this known local cluster role is addressed.

It then invokes psql's hidden `\password mindtrace_local_app_test` prompt, using
SCRAM. No other login password or membership is changed. Re-enter the new app
password once for the immediate app-only verification. That verifier checks exact
role, target and nonprivileged attributes using one connection. On failure it
stops without collecting other passwords or starting Vitest; no automatic retry.
On success the retained process-local value is reused for the six-login check,
so the later prompts request only the other five passwords. All secrets are
cleared in finally and database shutdown follows the existing path.

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-auth-local.ps1" -AuthorizeLocalDatabase -ResumeRun cb4af76bd2824feb8d9e495e5d2f6d65 -ResetLocalAppPassword
```

Safe `app-reset-verification.json` and lifecycle flags distinguish the reset from
subsequent authentication. The password reset persists even if later tests fail;
no rollback/reset of that password is attempted. The previous generic statement
that resume never resets passwords applies to resume WITHOUT this explicit flag.
No real reset is performed during development of this entry point.

`scripts/run-postgres-auth-local.ps1` is a new one-time local entry point for an
administrator-authorized batch. It must run in the user's visible PowerShell,
not an invisible agent process. It uses the existing protected PGPASSFILE without
reading it, pins the existing cluster and both migration hashes, requires all nine
tables empty and the three new test roles absent, then creates only those fixed
roles with minimal membership and CONNECT on the test database. PostgreSQL's
`\password` prompts set their new SCRAM passwords without plaintext SQL arguments.
It subsequently asks for all six passwords using masked Read-Host solely for the
test child environment; these values are cleared in finally. Inputs are never
saved to a new password file. Existing postgres/app/identity passwords are reused,
not reset. No cloud service or actual authentication token is used.

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-auth-local.ps1" -AuthorizeLocalDatabase
```

After tests succeed the launcher removes only the three roles it just created;
unexpected ownership/dependencies make DROP ROLE fail rather than broad cleanup.
On failure, it preserves fixtures/roles/evidence and stops; do not blindly rerun
this initial-state-only launcher. Review the failure and separately approve any
necessary narrow fixture cleanup/recovery. Database startup log suppression is
limited to this test server invocation, not global config. A lifecycle JSON under
ignored .tmp records test exit and stop status. No migration rollback/reapply or
fault-injection tests are added implicitly by this wrapper.

Separate test config: `vitest.postgres-auth.config.ts`, retries=0, one bounded
suite. Nothing added to package.json or ordinary database entry points.
Future authorized invocation from repository root:

```powershell
pnpm exec vitest run --config vitest.postgres-auth.config.ts
```

Before invoking, separately authorize/start the existing PostgreSQL 16.16 instance
at D:/MindTraceLocal/postgres16-test/data, port 55432. Apply/check 0001 and 0002
using their protected scripts; this tool NEVER applies, modifies or rolls back a
migration. Both recorded checksums must equal the current local files. All five
business tables and four auth tables must be empty. Extra migration versions
are rejected. Never run against a copied production database.

Set process-local, nonsecret gates: MINDTRACE_PG_AUTH_TEST_AUTHORIZATION=
LOCAL_AUTH_BEHAVIOR_ONLY; MINDTRACE_PG_HOST=127.0.0.1; MINDTRACE_PG_PORT=55432;
MINDTRACE_PG_DATABASE=mindtrace_schema_test. PGSERVICE, PGOPTIONS, PGPASSWORD and
PGSSLMODE overrides must be absent. No dotenv or credential file is read by code.

Provide six passwords through protected, interactive local process environment
setup, never command arguments, source, chat or ordinary logs:

| Login                             | Password variable                  | Exact direct role membership  |
| --------------------------------- | ---------------------------------- | ----------------------------- |
| postgres                          | MINDTRACE_PG_TEST_ADMIN_PASSWORD   | Dedicated local administrator |
| mindtrace_local_auth_gateway_test | MINDTRACE_PG_AUTH_GATEWAY_PASSWORD | mindtrace_auth_gateway only   |
| mindtrace_local_auth_worker_test  | MINDTRACE_PG_AUTH_WORKER_PASSWORD  | mindtrace_auth_worker only    |
| mindtrace_local_app_test          | MINDTRACE_PG_APP_PASSWORD          | mindtrace_app only            |
| mindtrace_local_identity_test     | MINDTRACE_PG_IDENTITY_PASSWORD     | mindtrace_identity only       |
| mindtrace_local_public_test       | MINDTRACE_PG_PUBLIC_PASSWORD       | None (PUBLIC baseline only)   |

These logins must be prepared in a separately authorized local administration
step after migration. Tests create no roles, passwords, services or resources.
Runtime logins must be NOSUPERUSER/NOBYPASSRLS/NOCREATEROLE/NOCREATEDB/NOREPLICATION.
Review indirect grants and ownership too before authorization: membership checks
alone do not prove absence of every historical direct object privilege. Tests
attempt actual secret SELECT/UPDATE and executor role escalation.

## Behavior and competition

Prepared cases cover session create/read/revoke, returned deployment binding,
wrong identity-owner/environment, idle/absolute expiration, secret permissions
under five nonprivileged logins, rollback, deletion revocation and secret removal,
refresh operation/generation fencing, uncertainty, challenge state/version/prelogin
binding, five failed attempts, single consumption and durable denied rate count.

Five races use two independently checked-out real pg clients, explicit BEGIN,
distinct backend PIDs, and a third observer. The first transaction holds its lock;
the second starts its operation; pg_blocking_pids must actually identify the first
backend as blocker before it is committed. Bounded polling is observational,
not a fixed sleep used as proof. No blocking evidence means test failure.

Both account race directions are prepared: create -> deletion must revoke the
created session; deletion -> create must reject creation after waiting. Other
races cover one refresh winner, one challenge consumer and a one-slot limiter.
The limiter loser returns false and is COMMITTED, then the observer checks count=2.
A 24-hour window minimizes boundary races; a boundary crossing fails, never retries.

No schema downgrade or automatic retry masks failures. Only after all cases pass
are this run's tracked fictional account/challenge/bucket records deleted. Any
failure preserves committed fixtures for review; active test transactions are
rolled back and pools closed. No cleanup by broad user prefix or table truncation.

## Evidence and remaining coverage

Each run writes ignored `.tmp/postgres-auth-behavior-<random>.json` containing fixed
case names, passed/failed/not_covered, allowlisted SQLSTATE, observed race labels
and cleanup status. Raw exceptions, query parameters, database rows, credential
values and token hashes never enter evidence or console diagnostics. First failure
stops subsequent cases; they remain not_covered. Password-bearing environment
variables must be cleared by the invoking shell after the process completes.

Not yet prepared as executable cases: full migration up/down/reapply, transaction
commit-outcome loss injection, lease expiry/crash recovery, rate window boundary
control, challenge expiry/uncertain recovery and credential nonce collisions.
Current rollback case covers session creation only, not every domain. Full
refresh-versus-deletion competition is also not covered by the five races.
Do not report these as verified just because related source code exists.

Migration 0002 reapplication intentionally refuses max version 2. Down requires
explicit local authorization and empty auth tables; RESTRICT and a transaction
must preserve objects on failure. Test role memberships prevent a subsequent up
bootstrap from accepting those role groups; separately remove reviewed test-login
memberships before a down/reapply drill. Never drop/recreate a database automatically.

Application-only future work: AEAD correctness/AAD/key rotation, Cookie/CSRF and
session fixation defenses, trusted proxy extraction and HMAC namespaces, actual
CloudBase OTP/signup/refresh/revoke, verified identity provisioning and persistent
operation recovery. Synthetic byte arrays here are NOT encryption tests.

The suite does not manage server lifecycle. After any future real run, inspect
evidence and committed fixtures before authorizing cleanup, and stop PostgreSQL
normally using pg_ctl. This development phase authorizes none of those operations.
