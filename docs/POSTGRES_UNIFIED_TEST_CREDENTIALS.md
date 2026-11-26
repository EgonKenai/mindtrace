# Unified local test credential initialization

The previous run e54d7be1615d468497fd6bd032531870 stopped before any journal E2E:
postgres passed, app failed/28P01, four other logins were not attempted, and the
database stopped. This mode replaces repeated per-role recovery with an explicit
five-role initialization, without requiring the five old passwords.

Use the existing launcher with `-AuthorizeLocalDatabase -ChinaBrowser
-InitializeTestPasswords`. Initialization and the older repair switches are
mutually exclusive. This development phase does not run live initialization.

Enter the existing postgres password once, then type
`INITIALIZE FIVE LOCAL TEST LOGINS`. Enter and confirm one NEW shared password
for the five fixed test logins. Use 16–128 printable ASCII characters without
spaces, different from the administrator password and never reused in production.
This constraint avoids SASLprep/terminal encoding ambiguity. Input stays hidden.
There is no password file, password command argument or persistent environment
configuration. Existing six-role mapping is reused; postgres is excluded from all
password changes. Temporary process variables are cleared by the launcher.

The Node helper reuses trusted checked-in PowerShell safety SQL generators in a
child process with a minimal environment that contains no credentials. No arbitrary
SQL, URL, database or role is accepted from CLI arguments/stdin. A fixed local
administrator connection validates the exact D-drive PostgreSQL 16.16 instance,
127.0.0.1:55432/mindtrace_schema_test, three migration registrations/checksums,
nine empty tables, advisory lock, role attributes, memberships and ownership/HBA
conditions. Launcher migration-file checks remain unchanged. Unsafe SQL logging,
sampling, debug-query logging or preload-library configuration causes rejection
before password changes rather than changing server settings.

Inside one transaction, all guards run before any ALTER ROLE. Only the five
fixed test logins receive new passwords. Node crypto generates distinct salted
SCRAM-SHA-256 verifiers, so plaintext passwords never enter SQL. Verifiers are
also credentials: they are never printed, written to files or included in results.
No role permissions, memberships, RLS, schemas or migration records are changed.

After commit the existing verifier logs in as all six accounts individually.
Any failure stops the batch; it does not guess, retry or silently reset again.
Only all-six success starts the unchanged mock-CloudBase HTTPS/browser E2E.
Success cleans captured fictional fixtures; failure preserves evidence; finally
the launcher stops its own PostgreSQL instance and clears temporary credentials.
Lost COMMIT acknowledgement reports outcome_unknown, never assumed rollback or
automatic retry. A committed password change remains committed if later login or
browser tests fail. Remember the newly chosen test password independently; the
tool cannot recover it later.

Diagnostics contain only fixed state, count and whitelisted SQLSTATE; driver
exceptions, SQL text and credential values are not printed. The initialization
exit code is recorded in lifecycle.json and normal login/browser evidence is
preserved. Existing Firebase, Firestore, Qwen and real CloudBase Auth are untouched.

Offline tests validate verifier derivation, fresh salts, fixed targets/roles,
guard-before-write ordering, no plaintext SQL, rollback, unknown commit results,
safe diagnostics and launcher selection. They do not prove real PostgreSQL
authentication with generated verifiers; that remains the next authorized local
execution. No real reset is performed during tool development.
