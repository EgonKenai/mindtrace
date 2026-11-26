# Local authentication preflight failure: read-only diagnosis

## Evidence reviewed

Run `cb4af76bd2824feb8d9e495e5d2f6d65` has a lifecycle JSON and a separate
`postgres-auth-behavior-c3f84ea7-977c-470a-9c87-b2bd9b452260.json` under .tmp.
No events/verification/preflight file was produced by this version of the wrapper;
their absence is not passing evidence. The startup/shutdown server log was reviewed
only for fixed error categories and known test-login names; no credential file was
read, no password was output and no database was started or connected for this audit.

## Findings supported by this run

- Launcher created the three new gateway/worker/PUBLIC-baseline logins, set their
  passwords and reached one Vitest invocation. Test exit=1; launcher stopped server.
- One server authentication failure identifies `mindtrace_local_app_test`.
  Expected: supplied child-process password authenticates the existing test login.
  Actual: PostgreSQL rejects it. This is not evidence of a migration/RLS defect.
  Existing passwords were not reset by the launcher. Do not guess or print them.
- The old result reports SQLSTATE OTHER. It did not preserve the original specific
  code. Password-auth failure normally corresponds to 28P01, but this audit does
  not relabel the historical JSON as if that exact code had been recorded.
- By strict execution order, fixed target, both migration hashes, all nine empty
  tables, gateway login/attributes/membership and worker login/attributes/membership
  were checked before the app-login connection failed. Identity and PUBLIC-baseline
  login checks were not reached. None of the fourteen behavior groups or five lock
  races ran. observedLocks is empty.
- No business fixture write occurs before preflight finishes. The nine empty-table
  checks passed, and this test made no subsequent fixture writes. cleanupConfirmed
  false means successful cleanup was not performed, not that secret fixtures were
  known to remain. Current table counts cannot be independently re-queried with
  the database stopped under this read-only authorization.
- The failure branch skips role removal. The three created logins are expected
  to remain from committed CREATE/GRANT commands. Gateway/worker membership checks
  passed; PUBLIC's expected no-membership setup has not been independently verified
  by this test. Present-day role state is not reconfirmed without a new authorized
  local read-only connection.
- The server log confirms shutdown; current filesystem/network checks find no
  postmaster.pid and no port 55432 listener. No evidence was deleted.

## Tool defects fixed offline

1. The SQLSTATE sanitizer now preserves 28P01 without exception messages, and the
   result includes a fixed preflight checkpoint (target, migration, empty-table,
   role login or role membership). Historical evidence remains unchanged.
2. The original launcher only permits absent new roles. A blind rerun would fail
   before tests because this run left those roles. An explicit `-ResumeRun` accepts
   only a fixed-format earlier local launcher ID whose manifest records all three
   role creations and successful shutdown. It checks empty tables, unchanged
   migrations and exact safe role attributes/memberships before reuse. It does not
   reset passwords, grant extra privileges, recreate roles or clean earlier data.
   Reused roles remain for separate reviewed cleanup even after tests pass.

## Minimal next authorized operation

Confirm the correct existing app-test password locally; do not send it in chat.
If it is unavailable, resetting an existing test password is a separate explicit
administrative action, not an automatic workaround. This diagnosis resets nothing.
Once authorized, run in a visible PowerShell:

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-auth-local.ps1" -AuthorizeLocalDatabase -ResumeRun cb4af76bd2824feb8d9e495e5d2f6d65
```

Resume skips the three initial password-setting prompts; it asks for six existing
passwords for the child process. Use the original new-role passwords and correct
postgres/app/identity passwords. It will stop on unexpected data, unsafe or missing
roles, checksum drift or test failure. It never automatically retries SQL.
No real invocation, password entry or cleanup is authorized/executed in this audit.

No new SQL or authentication-system defect is established by this failure. Known
unverified database behavior and fault-injection gaps remain as documented in
POSTGRES_AUTH_BEHAVIOR_TESTS.md; passing preflight must not be mistaken for passing
those later tests.
