param(
  [switch]$AuthorizeLocalDatabase,
  [ValidateRange(1, 65535)][int]$Port = 5432,
  [string]$AdminUser = 'postgres',
  [switch]$RollbackAfterSuccess
)
$ErrorActionPreference = 'Stop'
if (-not $AuthorizeLocalDatabase) {
  throw 'Explicit -AuthorizeLocalDatabase is required. No database was contacted.'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ((Get-Location).Path -ne $root) { throw 'Run from the project root.' }
if (-not (Get-Command psql -ErrorAction SilentlyContinue)) { throw 'Local psql is not installed. No installation or connection attempted.' }
$arguments = @('-X', '-w', '-h', '127.0.0.1', '-p', "$Port", '-U', $AdminUser, '-d', 'mindtrace_schema_test', '-v', 'ON_ERROR_STOP=1')
# Fixed loopback/database, no URL/host/path override. Never create or drop a database.
$preflight = @'
DO $local$
BEGIN
  IF current_database() <> 'mindtrace_schema_test' OR inet_server_addr() IS NULL
    OR inet_server_addr() NOT IN (inet '127.0.0.1',inet '::1')
    OR current_setting('server_version_num')::integer < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
    OR EXISTS (SELECT FROM pg_namespace WHERE nspname IN ('mindtrace','mindtrace_test')) THEN
    RAISE EXCEPTION 'DISPOSABLE_LOCAL_DATABASE_REQUIRED';
  END IF;
END;
$local$;
'@
& psql @arguments -c $preflight
if ($LASTEXITCODE -ne 0) { throw 'Local preflight failed. No migrations applied.' }
& psql @arguments -f db/postgres/bootstrap/roles.sql
if ($LASTEXITCODE -ne 0) { throw 'Local role bootstrap failed.' }
$up = 'db/postgres/migrations/0001_accounts_identity_journal.up.sql'
$checksum = (Get-FileHash -LiteralPath $up -Algorithm SHA256).Hash.ToLowerInvariant()
& psql @arguments -v "migration_sha256=$checksum" -f $up
if ($LASTEXITCODE -ne 0) { throw 'Migration failed; transaction must roll back. No automatic down migration is run.' }
& psql @arguments -f tests/postgres/schema.test.sql
if ($LASTEXITCODE -ne 0) { throw 'SQL assertions failed. Keep the disposable database for review; no automatic rollback.' }
if ($RollbackAfterSuccess) {
  & psql @arguments -c "SET mindtrace.allow_destructive_rollback = 'yes'" -f db/postgres/migrations/0001_accounts_identity_journal.down.sql
  if ($LASTEXITCODE -ne 0) { throw 'Explicit development rollback failed.' }
}
Write-Output 'POSTGRES_SCHEMA_TESTS_COMPLETED'
