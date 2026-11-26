# Session preflight failure: 2026-11-21

## Evidence inspected offline

- Launcher: `.tmp/postgres-auth-launch-91005fdeea524d9fa5d2e3269546cff1/`.
- Suite: `.tmp/postgres-session-691c8771-633e-431a-bc59-ce9172393c30.json`.
- Local server: `D:\MindTraceLocal\postgres16-test\session-local-91005fdeea524d9fa5d2e3269546cff1.log`.

All six password authentications passed. One suite invocation failed in preflight
with SQLSTATE 42501; all eleven later case groups are not_covered and locks is
empty. The server logged `permission denied for schema mindtrace_auth` and then
a completed fast shutdown. No database was started or connected during this
investigation. No credentials or credential-file contents were read.

## Root cause and limits of the evidence

The old preflight passes `mindtrace_auth.<table>` as a text argument to
has_table_privilege / has_any_column_privilege under each nonprivileged login.
Resolving that relation name requires schema USAGE. Migration 0002 intentionally
withholds USAGE from application, identity and PUBLIC-baseline roles. Expected
result was `direct_access=false`; actual result was an earlier name-resolution
error, so the boolean assertion was never reached.

By the source loop and expected 0002 ACLs, the first affected role is
mindtrace_local_app_test and the first table is sessions. The old JSON does not
record the substep or role, so this role attribution is source-based inference,
not an independent captured server-current_user observation. Do not report
all role ACL probes as completed merely because six logins authenticated.

The failing probe is before reading/executing the 0003 SQL file. Thus this suite
invocation made zero 0003 execution attempts and did not create a new migration
record or any fixtures. `migrationApplied=false` alone would not prove absence of
an already-existing version 3: the previous suite accepted either two or three
migration records but did not save the observed count/versions. Current catalog
registration and object state therefore cannot be independently confirmed from
these old files without another authorized read-only preflight. Do not assume
that version 3 is registered, or assert its current absence as a fresh observation.

The empty-table preflight and historical 0001/0002 file/catalog comparisons precede
this probe. They completed if execution followed the inspected source. No later
Session Repository, AES/database round trip, refresh race, definer ACL or new RLS
test ran. `cleanupConfirmed=false` means cleanup verification was not reached,
not evidence of leftover fixtures. No fixture creation path was reached.

## Minimal test-tool fix

`tests/postgres/session-preflight.ts` resolves only the four fixed tables' OIDs
using administrator catalog metadata. The original nonprivileged connection then
queries its own table/column privileges with explicitly typed OID parameters.
No schema USAGE, table access, role membership, SECURITY DEFINER function or
migration changes are required. Unexpected grants remain a failing assertion.
Actual table access denials still run later through the real restricted logins.

The suite now records a fixed preflight step, role alias, fixed table name and
boolean expected/actual values. It records observed migration versions, execution
attempt count, completion/uncertainty state and a separate catalog-registration
verification. No raw exceptions, SQL parameters, tokens, ciphertext or keys enter
this evidence. Old evidence is preserved, not rewritten to imply those fields
were captured historically.

Offline tests mock the original 42501 name-resolution failure, verify OID probes
on the restricted connection, and reject malformed metadata, unexpected grants
and arbitrary OID input. They cannot substitute for real PostgreSQL execution.

Offline verification after the fix: focused preflight/tool tests 14/14, complete
unit suite 914/914 (59 files), formatting and TypeScript passed. Lint and diff
checks are reported separately in the task outcome. No real integration test was
rerun and no migration was edited in this investigation.

## Other reviewed recovery blockers

- Historical and new migration files/hashes remain unchanged.
- Launcher pins all reviewed up hashes, requires the original role manifest,
  verifies all six logins and never resets passwords or changes memberships.
- It removes PG overrides in a child process, does not set them to empty strings.
- Resume at version 2 applies 0003 once; version 3 must match its reviewed hash
  and is verified without replay. Unknown versions/data still stop the suite.
- All nine tables must be empty before migration or fixture creation. No cleanup
  of unknown data and no automatic down/rebuild is permitted.
- Function-owner/search-path/PUBLIC/RLS checks and direct nonprivileged denial
  cases remain intact. No new SQL-security blocker was established by this log;
  actual 0003 SQL and runtime permissions remain unverified, not proven correct.
- Fixed two-connection lock tests and mocked refresh use no real CloudBase tokens.
  Their execution must still be evidenced; previous phase lock observations do
  not count as this suite passing.

## Future recovery (not executed in this investigation)

After renewed authorization, use the same user-opened PowerShell entry:

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase
```

Six existing passwords must be entered again, hidden. They were deliberately
cleared after the previous process; no reset or credential-file reading is needed.
Inspect the new preflight/migration evidence before claiming 0003 registration.
On any SQL-security failure stop and propose a reviewed incremental migration;
never rewrite a registered migration or grant broader runtime access to pass.
