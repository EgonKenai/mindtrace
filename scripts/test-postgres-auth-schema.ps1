param(
  [switch]$AuthorizeLocalDatabase,
  [Parameter(Mandatory=$true)][string]$PsqlPath,
  [string]$AdminUser = 'postgres'
)
$ErrorActionPreference = 'Stop'
if (-not $AuthorizeLocalDatabase) { throw 'Explicit authorization required. No connection attempted.' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ((Get-Location).Path -ne $root) { throw 'Run from repository root.' }
if (-not (Test-Path -LiteralPath $PsqlPath -PathType Leaf)) { throw 'Existing local psql required.' }
if ($env:PGSERVICE -or $env:PGOPTIONS -or $env:PGPASSWORD) { throw 'Use protected PGPASSFILE; service/options/password overrides rejected.' }
$arguments = @('-X','-w','-h','127.0.0.1','-p','55432','-U',$AdminUser,'-d','mindtrace_schema_test','-v','ON_ERROR_STOP=1')
$preflight = @'
DO $guard$
BEGIN
 IF current_database()<>'mindtrace_schema_test' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
 OR inet_server_port()<>55432 OR current_setting('server_version_num')::integer<160000
 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 1::bigint
 OR EXISTS (SELECT FROM pg_namespace WHERE nspname='mindtrace_auth')
 OR EXISTS (SELECT FROM mindtrace.accounts) OR EXISTS (SELECT FROM mindtrace.auth_identities)
 OR EXISTS (SELECT FROM mindtrace.product_consents) OR EXISTS (SELECT FROM mindtrace.ai_processing_consents)
 OR EXISTS (SELECT FROM mindtrace.journal_entries) THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='LOCAL_EMPTY_CORE_SCHEMA_REQUIRED'; END IF;
END;
$guard$;
'@
& $PsqlPath @arguments -c $preflight
if ($LASTEXITCODE -ne 0) { throw 'Preflight failed; no migration applied.' }
$core = (Get-FileHash -LiteralPath 'db/postgres/migrations/0001_accounts_identity_journal.up.sql' -Algorithm SHA256).Hash.ToLowerInvariant()
$up = 'db/postgres/migrations/0002_auth_storage.up.sql'
$hash = (Get-FileHash -LiteralPath $up -Algorithm SHA256).Hash.ToLowerInvariant()
& $PsqlPath @arguments -v "core_sha256=$core" -v "migration_sha256=$hash" -f $up
if ($LASTEXITCODE -ne 0) { throw 'Migration failed; preserve evidence. No retry or automatic rollback.' }
& $PsqlPath @arguments -f 'tests/postgres/auth-schema.test.sql'
if ($LASTEXITCODE -ne 0) { throw 'Auth SQL tests failed; preserve evidence. No retry.' }
Write-Output 'AUTH_SCHEMA_TESTS_COMPLETED'
# No database startup/shutdown, credential creation or automatic destructive rollback.
