# Credential recovery diagnostics and read-only verification

## Confirmed defects, not a guessed private-input cause

Run 6951f6e484c14e44a8a8a891368d2fc1 contains only lifecycle.json with a generic
failure, no initialization exit code and no login verification. Its exact input
failure cannot be recovered from existing evidence. The prior password helper
combined mismatch, format and administrator-password reuse into one error;
authorization/input/conversion had no persisted checkpoints. Exceptions before
Node startup therefore left no useful stage evidence. Node also printed results
only to stdout and the launcher did not require a persisted result file.

The changes record fixed stages in lifecycle.json/events.jsonl before each
credential operation, and classify known failures without original exception
messages. Shared input now distinguishes authorization declined, mismatch,
format rejection and administrator-password reuse. Unexpected errors retain
their safe stage plus LOCAL_TOOL_EXCEPTION; no password is inspected from history.

Initialization writes credential-initialization.json atomically, starting before
guard generation. It records pending phases, completed ALTER count (not committed
password count), rollback acknowledgement, whitelisted SQLSTATE and final state.
A process failure or missing result file prevents tests and requires read-only
verification. Missing evidence is never interpreted as unchanged credentials.
Lost commit acknowledgement is outcome_unknown, never an automatic retry.

## First next step: read only, no reset or browser

Open a normal PowerShell window:

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -VerifyCredentialsOnly
```

Enter the existing administrator password and each account's candidate CURRENT
password at hidden prompts. Use the intended new password only if that is the
state you want to verify; do not guess multiple passwords or send them in chat.
The tool performs one login attempt per fixed account, continuing past a test
role's 28P01 so all five can be diagnosed. Administrator or non-password safety
errors stop the run. It never alters credentials, runs migrations or opens HTTPS.
It starts/stops only the existing fixed local instance under the original guards.

Results are login-verification.json plus lifecycle/events. This is phase A only;
TestsExecuted remains 0 even when every login passes. Failed logins produce a
nonzero exit, without modifying the accounts. Stop and review the safe result.

## Later authorized actions

- If all logins pass, use the normal launcher with -ChinaBrowser, no reset switch.
- If a subset fails/28P01, review that result and authorize only the existing
  specifically scoped app or remaining-role repair mode. Passed accounts must not
  be reset to simplify recovery. Other errors need diagnosis, not reset.
- Five-role initialization now also requires -CredentialReviewRun pointing to a
  stopped read-only run with administrator passed and ALL FIVE test roles failed
  exactly 28P01. Mixed/passed/unattempted reports are rejected. The user's explicit
  initialization confirmation is still required; this is not an automatic action.
- Do not repeat initialization after missing/unknown evidence. Verify first.

Acceptance phases: A verifies credentials (and any separately authorized repair);
B is the existing protected database preflight (migration hashes, roles, empty
data) inside the browser runner; C starts only after B succeeds. Browser evidence
now records acceptancePhase and businessTestsStarted. Early environment/probe
stages are not business E2E, nor is normal shutdown a passing test.

No migration, RLS, role permission, Firebase, Qwen or journal assertion is changed.
This development run uses only mock clients and mock hidden input, no real
database connection, password reset, browser E2E or cloud operation.
