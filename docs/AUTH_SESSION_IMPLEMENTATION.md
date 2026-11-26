# Persistent authentication storage: 2C-2C-4

## Offline safety gate (before implementation)

0001/0002 remain immutable. No live auth, Cookie or API imports this foundation.
Runtime gateway and worker retain zero direct authentication-table privileges.
Only named SECURITY DEFINER functions may access rows. Function owner remains
the non-login, non-table-owner, NOBYPASSRLS executor with fixed pg_catalog search
path. No runtime SET ROLE or combined role membership is allowed.

0003 adds only narrow capabilities: atomic session/envelope creation, deployment-
bound metadata/envelope reads, handle-authorized revoke-all, fenced re-encryption
and fenced refresh completion/receipts. Internal helpers lock account first, then
session, then credential. The authenticated handle is hashed before SQL. Caller
cannot choose a database host, owner, role, issuer or client from request input.
Only verified server identity mapping may authorize initial creation; SQL proves
relational binding, NOT an external login. No email-based linking exists.

Worker-only atomic creation executes both existing inserts inside one SQL
transaction, eliminating the unsafe two-connection gateway/worker transaction.
AAD binds the known handle hash instead of a not-yet-created database UUID.
Read-only means no activity/refresh-state mutation, not absence of short row locks.
Gateway never receives envelopes. Executor gains only reviewed identity columns
needed to project the session subject, via an explicit SELECT RLS policy. This
does not grant identity data to runtime callers directly.

Crypto uses Node crypto AES-256-GCM, 32-byte keys, random 12-byte nonce, 16-byte
tag, strict versioned canonical AAD and strict plaintext schema. All output waits
for final authentication. Test keys are generated in memory only. No production
key fallback, .env.local, persisted test key or key logging is allowed. Distinct
purpose keys prevent cross-domain nonce reuse. JS memory erasure cannot be
guaranteed; minimize lifetimes and clear disposable buffers best-effort.

Refresh uses committed claim -> injected verified Provider outside transaction ->
committed completion. Session version, envelope version, generation and operation
UUID fence completion; expiry, logout and deletion win. No automatic retry of an
upstream refresh. Unknown outcome without a matching committed receipt fails
closed and revokes the local session; it must not restore old credentials. Receipt
readback is local only. A new claim cannot make an old completion valid.

This gate finds no need for broader runtime table privileges or role elevation.
Actual SQL correctness and privileges still require the separately guarded local
integration run; offline review is not proof that PostgreSQL has executed it.

## Authorization boundaries

Only the fixed D-drive PostgreSQL 16.16 instance and synthetic data are authorized.
Any unknown row, old migration hash change, isolation failure or unexpected role
privilege stops the batch. Credentials enter through the visible masked local
launcher. No real CloudBase, production keys, Cookies, CSRF or signup wiring.
An incremental 0003 migration must be recorded and have a local-only, empty-data,
explicitly authorized down path; no automatic production rollback.

## Implemented boundary and migration record

0003 up SHA-256:
`05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa`.
0003 down SHA-256:
`59bab0ce6575cee82776119bf8bf1be229eee6b98ffcdd6a85d27db312771a96`.
Historical 0001/0002 bytes are unchanged. The launcher pins all three up hashes.

Session envelopes gain an envelope version, claimed session version and last
completed operation receipt. Complete requires matching operation, generation,
envelope version, current session version and an unexpired claim. Rekey requires
idle state plus generation/envelope CAS; it never calls an upstream provider.
Revoke-all derives the account from a valid deployment-bound handle, not an input
appUserId. Account locks precede session and credential locks throughout.

The incremental migration revokes gateway's old separate create/read/touch/revoke
entry points and worker's old store/claim/mark-uncertain entry points. Otherwise
those functions would bypass the new deployment, atomic-create or version fences.
Executor-owned internal calls still work; no direct runtime table rights are added.
0002-only behavior tests require a version-2 database and must not be reused on
version 3 without an explicit, reviewed local rollback. Nothing invokes down
automatically. The down file requires all nine tables empty, fixed local database,
explicit transaction setting and administrator; it restores exactly the old ACLs.

`AuthConnectionPool` uses separate gateway/worker logins; every call borrows one
client, begins a short transaction, checks its role, invokes an allowlisted
parameterized function, commits and releases. No role switching or session-level
user GUC is used. Error/abort paths roll back or destroy the connection. Commit
failure is OUTCOME_UNKNOWN, never reported as a successful rollback. No SQL,
parameters, original errors, tokens, envelopes or keys are logged.

Initial create requires a trusted verified identity and full matching repository
identity mapping. These TypeScript shapes are not authentication themselves.
Only the existing, future trusted login orchestration may call them. Token expiry
must match the verified identity's integer-second expiry; other stored timestamps
are read using the existing exact PostgreSQL time parser, not JavaScript Date.

The refresh coordinator has no default HTTP implementation. Claim completes
before the injected provider is invoked; complete uses a new transaction after
HTTP. A timeout or any post-claim validation error attempts local revocation.
If revocation cannot reach the database, the in-flight claim cannot be claimed
again and its expired lease fails closed. It does not imply remote revocation.
On completion commit uncertainty, only a matching idle operation/generation
receipt may be accepted; otherwise return no token and attempt revocation. A
crash after claim requires login again, not replay of the previous Refresh Token.

## Local verification entry

Offline: `pnpm test:unit`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`.
The ordinary unit configuration does not include the PostgreSQL integration file.

In a user-opened ordinary PowerShell window:

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase
```

Enter the six existing login passwords through masked prompts. No resets,
new roles, membership changes, secret files, production calls or persistent
test encryption keys are created. This launcher uses the original role creation
manifest `cb4af76bd2824feb8d9e495e5d2f6d65`, verifies all six actual logins once,
and stops on any failure. It does not need to read a password file. It removes
PG environment overrides in its child process, never Windows persistent settings.

The launcher starts only the stopped fixed PG16.16 instance, suppresses SQL and
parameter server logging, then runs:
`pnpm exec vitest run --config vitest.postgres-session.config.ts` (retry 0).
The suite verifies fixed target, data directory, version, nine empty tables,
historical checksums and exact memberships before applying 0003 once. If already
at version 3 it must match the reviewed hash; no migration is replayed. Any
unknown data stops the run without cleanup. A test advisory lock excludes another
invocation of this suite. This is not a general database migration launcher.

Prepared real cases include atomic creation/rollback, identity/owner mismatch,
read without refresh mutation, touch, expiry, AES envelope round-trip and rekey,
direct secret denial under nonprivileged logins, PUBLIC function ACL checks,
deployment fences, successful fake refresh, losing claim, concurrent logout,
timeout fail-closed, revoke-all and injected post-commit receipt recovery.
Two explicit connection races require distinct backend PIDs and observed
`pg_blocking_pids` edges: claim-versus-claim and deletion-versus-read. The previous
version-2 suite's five races remain historical evidence, not rerun results here.

Safe JSON evidence uses fixed case labels, allowlisted SQLSTATE, backend lock PIDs
and passed/failed/not-covered state in `.tmp/postgres-session-<run>.json`.
Launcher login/lifecycle evidence uses `.tmp/postgres-auth-launch-<run>/`.
On success it deletes only the synthetic accounts created by this invocation,
checks all nine tables empty and leaves migration 0003 installed. On failure it
preserves fixtures for review and never resets/rebuilds the database. The launcher
always attempts fast normal shutdown and checks both PID file and port listener.

## Verification status and remaining work

The first preflight failure and its offline repair are recorded in
`POSTGRES_SESSION_PREFLIGHT_FAILURE.md`; that failure is not erased by rerunning.
The subsequent user-run acceptance evidence is
`.tmp/postgres-auth-launch-c2b5b2d4c2234f8da92dc2d5fde0860c/lifecycle.json` and
`.tmp/postgres-session-45e641b5-0376-4637-87df-8443cb174f4e.json`.
It records one migration attempt, completion and separate catalog-registration
verification; one Vitest test, exit 0, retry 0; all 12 case groups passed; cleanup
confirmed; six login checks passed and the instance normally stopped. The local
server log corroborates expected permission denials and shutdown, not a new error
in the passing suite. Session/envelope atomic rollback, expiry, rekey, local logout,
mock upstream refresh and receipt recovery therefore have real local SQL coverage.

Two observed lock edges are captured: claim-versus-claim (14504 -> 24908) and
deletion-versus-read (23584 -> 15304). The concurrent logout/mock-refresh test is
a logical synchronization case, not a third observed database lock wait. Gateway,
worker, app, identity and baseline restricted logins exercise secret denial;
PUBLIC function ACLs and executor ownership/search path/RLS are catalog assertions.
This does not mean that every possible definer exploit or crash has been tested.

Still unverified: real migration rollback/reapply,
process kill/network-partition fault injection, real crash after an upstream
rotation, database failover and distributed deployment key distribution. Unit
injection is not proof of recovery from a real network or database outage.

Phase 2C-2D adds an isolated email, challenge, limiter and Cookie orchestration
foundation; see `CHINA_EMAIL_AUTH.md`. It is not mounted in the current website.
Production key management, real CloudBase OTP/refresh/revocation protocol, public
website/API wiring and cleanup scheduling are still unimplemented/unverified.
No Firebase or Qwen behavior changes. Neither local acceptance nor this foundation
is authorization to switch the live authentication path.
