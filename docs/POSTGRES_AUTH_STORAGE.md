# PostgreSQL authentication storage: Phase 2C-2C-2

## Status

The new 0002 migration is an isolated SQL design/implementation with offline
source checks. It is NOT applied to any database and has NOT been parsed or
executed by PostgreSQL. Database guarantees below are intended enforcement,
pending real local PostgreSQL 16+ tests. No Firebase login, Cookie, API, page,
Qwen Demo, production configuration or existing repository is wired to it.
The bytes/checksums of both 0001 migration files remain unchanged.

## Tables and privacy

`mindtrace_auth.sessions` uses an internal random UUID and a unique 32-byte handle
hash, never a plaintext browser credential. Composite foreign keys bind identity
UUID, appUserId, provider and issuer to ONE existing identity mapping. A new
unique constraint is added to the existing identity table by 0002, not by editing 0001. Only CloudBase sessions are accepted. Issuer must match configured region
and environment. Creation, authentication, absolute/idle expiration, last seen,
revocation and version are explicit. Absolute lifetime is at most seven days;
initial idle lifetime at most 24 hours; touching clamps renewal to the absolute
deadline. All timestamps are finite UTC instants with microsecond precision.

### Undeployed 0002 correction (2C-2C-3B)

The original table CHECK incorrectly capped every idle deadline at creation +
24 hours. It now caps at last_seen_at + 24 hours while retaining the absolute
cap, seven-day lifetime and all revocation/account checks. create_session checks
the initial deadline explicitly against one captured creation timestamp and
inserts that same timestamp for created_at/last_seen_at. touch_session captures
one timestamp after locking, rejects expiration or clock regression, and writes
both last_seen_at and min(absolute expiry, timestamp + 24 hours) atomically.

Gateway now has only the additional core Schema/domain USAGE needed to name
mindtrace.app_user_id; worker does not need this domain and receives no new core
privilege. SECURITY DEFINER owners, pg_catalog-only search paths, forced RLS,
PUBLIC execution revocations and raw table prohibitions are retained. No core
table privilege is granted to gateway/worker. Down explicitly revokes these new
USAGE grants. This fixes the source-level blocker, NOT proof of live PostgreSQL
correctness. Both migrations remain unapplied; 0001 bytes remain unchanged.

`session_credentials` contains one opaque AEAD envelope for both upstream tokens,
12-byte nonce, 16-byte authentication tag, key version, access-token fingerprint,
expiry, generation and refresh operation state. The database enforces lengths,
nonce uniqueness per key version within this table and valid state combinations.
It cannot prove ciphertext is encrypted or an upstream token is genuine.

`verification_challenges` stores handle/prelogin hashes, recipient HMAC,
environment/client/purpose and an encrypted payload for email, upstream challenge
and temporary verification credentials. TTL is at most ten minutes. Attempt
count is capped at five; version/operation UUID fences transitions. Gateway has
no raw payload read access; only the trusted token worker can retrieve envelopes.
No OTP column exists. A future worker must erase secrets promptly on completion;
the current immutable-size envelope is retained until the cleanup deadline.

`rate_limit_buckets` stores only HMAC keys and fixed-window counters, bounded
policy and expiration. The composite key includes purpose/window duration/start.
Counters saturate at limit+1; policy changes within a bucket reject rather than
resetting counts. SQL supplies the clock and atomically increments via ON CONFLICT.
Fixed windows permit boundary bursts; overlapping short/long windows and global
budgets must be composed by the future server rate limiter.

All tables have primary keys, validation checks, FORCE RLS and expiration indexes;
sessions also have account and idle-expiration indexes. No email, IP, cookie or
plaintext application handle is stored. SQL accepts only fixed-size hashes, but
random generation, HMAC derivation and preventing low-entropy inputs remain
application duties. Avoid storing request bodies or parameters in database logs.

## Roles and controlled interfaces

- `mindtrace_owner` owns tables and migration records, never a runtime login.
- `mindtrace_auth_executor` is NOLOGIN, NOBYPASSRLS, not a table owner and has no
  runtime role membership. Fixed-search-path SECURITY DEFINER functions run as
  it, subject to explicit RLS policies. Temporary schema CREATE privilege used
  for function ownership transfer is revoked within the migration transaction.
- `mindtrace_auth_gateway` gets only explicit session/challenge-state/limit
  function execution. It cannot SELECT or modify authentication tables directly.
- `mindtrace_auth_worker` can execute specific encrypted-token/challenge envelope
  and cleanup functions, not raw table access. It is a trusted service role with
  sensitive capabilities and must not be available to ordinary business calls.
- Existing `mindtrace_app`, `mindtrace_identity` and PUBLIC have no auth Schema,
  table or function access. No function uses caller-supplied GUC identity for
  prelogin authentication. Internal lock and trigger functions are not public.

The executor has only account ID/status SELECT and status UPDATE privilege needed
for row locking; an UPDATE policy permits selection but WITH CHECK(false) rejects
actual updates. This exact interaction MUST be verified on PostgreSQL before use.
All runtime role groups are separate from the existing application/identity pools.
Existing driver config recognizes only those two pool roles; a future separately
reviewed auth pool/transaction wrapper is required, not automatic SET ROLE.

Only a verified server orchestrator may call create_session with appUserId and
identity UUID. SQL proves their relational binding, not external authentication.
Read returns nonsecret deployment bindings which the future session service must
compare to its fixed config before granting access. Do not expose these functions
as generic public SQL/API endpoints. RLS protects normal roles, not superusers or
a compromised trusted authentication executor.

## Lock order, revocation and refresh

Create locks account first. Session read/touch/revoke and credential mutations
look up scope without locking, then lock account, then session, then credentials.
Only active accounts and unexpired/unrevoked sessions pass. Refresh state uncertain
or a timed-out in-flight operation prevents authenticated session reads.

A new AFTER UPDATE OF status trigger on accounts revokes sessions and removes
credential rows in the SAME deletion-request transaction. Existing 0001 protection
against account reactivation remains. Creation and refresh completion serialize
behind that account lock and must reject deletion_requested. This needs real
two-connection verification; it does not retroactively cancel requests already
authorized or retract credentials already sent to an upstream service.

claim_refresh changes only idle -> in_flight and returns the encrypted envelope
to the worker with a 30-second lease and unique caller-generated operation UUID.
store_credentials initially permits insert only (no upsert); completion requires
matching operation, generation, valid lease and live session, then increments
generation. mark_refresh_uncertain is terminal until reauthentication/revocation.
Expired leases are NOT reclaimed for automatic retries. A crash before/after an
upstream call is not proof that the old refresh token remains usable.

Claim must COMMIT before a network request. Complete must COMMIT before releasing
new credentials to the next request. On unknown commit outcome, query local
operation evidence using a future reviewed recovery interface; do NOT resend the
upstream request. That recovery interface, token metadata resolver and real
refresh/revoke transport are not implemented in this phase. No network request
belongs inside a database row-lock transaction.

## Challenges and abuse boundary

Allowed transitions: created -> sending -> sent -> verifying -> authenticating ->
consumed. Definitive wrong OTP may return verifying -> sent, incrementing attempts;
unknown upstream outcomes must go to uncertain. failed/expired/consumed/uncertain
cannot restart. State changes require handle, prelogin hash, expected version,
operation ID and unexpired challenge. Payload updates separately use the same
version/operation fence. The fifth failed attempt blocks further operations even
if the row remains sent. Caller orchestration must distinguish definitive failure
from timeout and persist the appropriate terminal state.

consume_limit is an atomic bucket primitive, NOT a complete production limiter.
Caller derives recipient/network/client/environment HMAC namespaces using trusted
configuration and trusted proxy provenance, and uses multiple policies/windows.
Do not accept browser-selected keys/caps. A missing/failed limiter fails closed.
Rejected bucket counts must be COMMITTED; throwing/rolling back the transaction
would lose that charge. Commit the charge before sending email. CSRF, Origin,
anti-enumeration messages, captcha handling and challenge/browser binding still
need application implementation. No in-process cache substitutes for these tables.

## Migration, rollback, retention and cost

0002 requires administrator execution, UTF8 PostgreSQL 16+, max migration version
1 and the exact passed 0001 checksum. Shared advisory lock serializes migrations.
Version/checksum recording is in the same transaction. Reapplication rejects
without regranting permissions. Existing auth role names are accepted only if
attributes/memberships pass strict checks; unsafe roles cause rollback.

The down migration is explicit, loopback-only, fixed database, empty auth tables
and an authorization GUC. It uses RESTRICT, never CASCADE, and refuses out-of-order
rollback. Test admins must review added objects before rollback. NOLOGIN groups
are retained to avoid destroying externally reviewed grants. 0001 cannot be
rolled back before 0002. Production rollback is NOT automatic: stop new auth
traffic, preserve evidence/backups, and prefer forward fixes.

cleanup_expired processes batches of at most 100 per domain: expired/revoked
session secrets, expired session metadata after seven days, challenges after
24 hours, and expired rate buckets. It schedules nothing and cleans no business
data. Future schedules, resource budgets and lock timeouts require authorization.
Challenge ciphertext may remain for its short retention interval; a future
scrubbing extension is needed for immediate secret destruction after consumption.
Use distinct cryptographic keys for session and challenge envelopes: per-table
nonce constraints do not guarantee cross-table nonce uniqueness. Key storage,
rotation, backup encryption/retention and restore drills remain unimplemented.

## Local validation and future entry point

Offline result: all 787 unit tests passed (48 files), including 23 new auth SQL
source checks. Formatting, lint, TypeScript, PowerShell parser validation and
git diff --check passed. These results do not establish PostgreSQL SQL syntax,
runtime privilege behavior, migration/down execution or concurrent correctness.

Offline tests are source guards, NOT a SQL parser, syntax proof, cryptographic
test or live RLS/concurrency test. They cover immutable 0001 checksums, four-table
RLS declarations, composite ownership, role isolation, safe function paths,
refresh/challenge fences, count/cleanup controls and rollback/local runner gates.

After separate authorization, start only the existing local test instance and
apply 0001 through its protected runner if it was rolled back. Supply a protected
repository-external PGPASSFILE (never a password argument), and run from root:

```powershell
& .\scripts\test-postgres-auth-schema.ps1 -AuthorizeLocalDatabase -PsqlPath '<existing portable psql.exe>'
```

The new runner fixes 127.0.0.1:55432/mindtrace_schema_test, requires empty five
business tables, existing core migration and absent auth Schema, verifies core
checksum through 0002, and stops on failure without retry/down/startup. Its SQL
test currently verifies catalogs, RLS flags, role grants and function ownership;
it does NOT yet exercise CRUD, FK/check violations or actual concurrent locking.
It leaves the new Schema for inspection; stopping the database is a separate
authorized pg_ctl operation. Do not run any of this during offline-only development.

Before integration readiness, add real functional and two-client cases for:
correct/wrong-owner session creation, missing scope, idle/absolute expiry, nonce
collision, challenge double consumption, bucket caps/window boundary, refresh
single winner and generation conflict, commit-unknown/crash fault injection,
deletion versus create/refresh, transaction rollback and unprivileged logins.
Verify migration -> tests -> empty-table down -> reapply on the dedicated local
database. No claim of these tests passing is made here.
