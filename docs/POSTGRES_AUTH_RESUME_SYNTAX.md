# Resume preparation SQL syntax failure: offline diagnosis

## Evidence

Launcher run 5a1f26e076ee464ebfe2ff422af345db records Started=true,
TestsExecuted=0, TestExitCode=null, Stopped=true and CreatedRoles=[]. It reused
the three names from the original cb4af76bd2824feb8d9e495e5d2f6d65 ownership
manifest. No events/verification/preflight/Vitest result was generated in this
preparation-failure directory; none is silently treated as passing evidence.

Its server log records `syntax error at end of input at character 791`, followed
by normal shutdown. The observed terminal SQLSTATE is 42601. Reconstructing the
old role-check here-string places character 791 immediately before the inner
THEN in:

```sql
IF actual IS DISTINCT FROM CASE WHEN g IS NULL THEN ARRAY[]::text[] ELSE ARRAY[g] END THEN
```

PL/pgSQL's IF condition terminates at THEN; this unparenthesized embedded CASE
caused the incomplete expression. This is generated launcher DO-block SQL, not
0001/0002 or database authentication. No password prompt or Vitest execution was
reached. The original fixed-target/empty-table DO block precedes this failing
role check. No fixture writes or role creation occur in the resume branch.

## Fix and offline checks

The pure helper `scripts/postgres-auth-launch-config.ps1` computes an expected
text array with a separate IF/ELSE, then compares the two arrays with a simple
IF condition. Variable names distinguish login_name, group_name and membership
arrays. Role attributes and exact membership restrictions are unchanged.

The same helper emits fixed-target preflight SQL for both paths. A single fixed
true/false literal toggles the role-absence predicate; the old deletion of a long
SQL substring is removed. All nine empty-table checks and both migration checks
are retained. First use still refuses existing roles. Resume still requires an
earlier proven manifest and reuses roles without resetting passwords/granting
privileges. No user URL, name or password is interpolated into this SQL.

The launcher now records preparation stage, fixed SQLSTATE and native exit code
when available. It handles Windows PowerShell native stderr before performing
its explicit exit-code check. Password handling remains outside this logger.

Unit tests execute ONLY the pure helpers in real Windows PowerShell 5.1. They
compare fresh/resume generated SQL, verify role constraints and absence of the
ambiguous CASE, and compare all six environment-key/role pairs. On non-Windows
CI they inspect literal templates/map only; no SQL/PowerShell runtime claim is
made there. PowerShell AST parsing is separate. This is NOT PostgreSQL parsing:
no database, standalone backend or local SQL-parser package was executed/installed.

## Password mapping review

| Variable                           | Exact role                        |
| ---------------------------------- | --------------------------------- |
| MINDTRACE_PG_TEST_ADMIN_PASSWORD   | postgres                          |
| MINDTRACE_PG_APP_PASSWORD          | mindtrace_local_app_test          |
| MINDTRACE_PG_IDENTITY_PASSWORD     | mindtrace_local_identity_test     |
| MINDTRACE_PG_AUTH_GATEWAY_PASSWORD | mindtrace_local_auth_gateway_test |
| MINDTRACE_PG_AUTH_WORKER_PASSWORD  | mindtrace_local_auth_worker_test  |
| MINDTRACE_PG_PUBLIC_PASSWORD       | mindtrace_local_public_test       |

Prompts now explicitly display both role and variable name, in initial and resume
modes. Values are assigned by environment key, not array position, and cleared in
finally. No mapping/order defect was found. The earlier app-password failure is
not resolved or disproved by this syntax fix; the correct existing app password
is still required. No password file or secret value was read in this audit.

## State and next authorization

All three roles are expected to remain: the original run created them and this
resume did not enter CREATE/DROP paths. Their current catalog state and complete
privileges were not independently queried because PostgreSQL was not started or
connected. No business/secret fixtures were created by this failed preparation.
No PID/55432 listener remains. Historical evidence is retained unchanged.

After separate authorization, use the original creation manifest again:

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-auth-local.ps1" -AuthorizeLocalDatabase -ResumeRun cb4af76bd2824feb8d9e495e5d2f6d65
```

Do not use the newer failed-preparation run as creation proof: CreatedRoles is
empty. Current SQL role safety, correct existing passwords and later unexecuted
behavior assertions can still stop the next run. No permissions or migrations
were changed to get around those checks. This audit runs no real test or cleanup.
