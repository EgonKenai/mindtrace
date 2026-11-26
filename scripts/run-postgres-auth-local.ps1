param([switch]$AuthorizeLocalDatabase, [ValidatePattern('^[a-f0-9]{32}$')][string]$ResumeRun, [switch]$ResetLocalAppPassword, [switch]$ResolveRemainingPasswords)
$ErrorActionPreference = 'Stop'
if (-not $AuthorizeLocalDatabase) { throw 'LOCAL_AUTH_AUTHORIZATION_REQUIRED' }
if ($ResetLocalAppPassword -and -not $ResumeRun) { throw 'APP_RESET_REQUIRES_REVIEWED_RESUME' }
if ($ResolveRemainingPasswords -and (-not $ResumeRun -or $ResetLocalAppPassword)) { throw 'REMAINING_RESET_REQUIRES_RESUME_WITHOUT_APP_RESET' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($root -ne 'D:\Projects\AI-Mood-Journal') { throw 'FIXED_REPOSITORY_REQUIRED' }
Set-Location -LiteralPath $root
. (Join-Path $PSScriptRoot 'postgres-auth-launch-config.ps1')
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) { throw 'EXISTING_PNPM_REQUIRED' }
$base = 'D:\MindTraceLocal\postgres16-test'
$data = Join-Path $base 'data'
$bin = Join-Path $base 'pgsql\bin'
$pass = Join-Path $base 'private\pgpass-concurrency-6846d8474f1b448cb6371566bbfafc35.conf'
$run = [Guid]::NewGuid().ToString('N')
$dir = Join-Path $root ".tmp\postgres-auth-launch-$run"
$created = [Collections.Generic.List[string]]::new()
$started = $false
$result = [ordered]@{Started=$false;TestsExecuted=0;TestExitCode=$null;Stopped=$false;Failure=$null;CreatedRoles=@()}
$resumedRoles=@()
if ($ResumeRun) {
  $manifest=Join-Path $root ".tmp\postgres-auth-launch-$ResumeRun\lifecycle.json"
  if (-not(Test-Path -LiteralPath $manifest -PathType Leaf) -or ((Get-Item -LiteralPath $manifest).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'RESUME_MANIFEST_REQUIRED' }
  $prior=Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
  $expected=@('mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')
  if ($prior.Stopped -ne $true -or $prior.TestExitCode -ne 1 -or
    @($prior.CreatedRoles).Count -ne 3 -or @(Compare-Object @($prior.CreatedRoles | Sort-Object) @($expected | Sort-Object)).Count) { throw 'RESUME_OWNERSHIP_NOT_PROVEN' }
  $resumedRoles=$expected
  $result['ResumedFrom']=$ResumeRun
}
$a = @('-X','-w','-h','127.0.0.1','-p','55432','-U','postgres','-d','mindtrace_schema_test','-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate')
$roles = @(
  @('mindtrace_local_auth_gateway_test','mindtrace_auth_gateway'),
  @('mindtrace_local_auth_worker_test','mindtrace_auth_worker'),
  @('mindtrace_local_public_test','')
)
$passwords = Get-MindTraceAuthPasswordRoles
function Read-LoginPassword([string]$key) {
  $secure=Read-Host ("Password for " + $passwords[$key] + " [" + $key + "]") -AsSecureString
  $ptr=[IntPtr]::Zero
  try {
    $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $value=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if (-not $value) { throw 'EMPTY_PASSWORD_REJECTED' }
    [Environment]::SetEnvironmentVariable($key,$value,'Process')
  } finally {
    $value=$null
    if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    $secure.Dispose()
  }
}
function Sql([string]$sql) {
  $savedPreference=$ErrorActionPreference
  try {
    # Windows PowerShell wraps native stderr in ErrorRecord; collect its fixed
    # SQLSTATE before applying our own exit-code failure, rather than losing it.
    $ErrorActionPreference='Continue'
    & "$bin\psql.exe" @a -c $sql 2>&1 | ForEach-Object {
      if ([string]$_ -match 'ERROR:\s+([0-9A-Z]{5})\b') { $result['SqlState']=$Matches[1] }
      Write-Output $_
    }
    $code=$LASTEXITCODE
  } finally { $ErrorActionPreference=$savedPreference }
  $result['LastPsqlExitCode']=$code
  if ($code -ne 0) { throw 'LOCAL_ADMIN_SQL_FAILED' }
}
try {
  foreach ($name in @([Environment]::GetEnvironmentVariables('Process').Keys)) {
    if ([string]$name -like 'PG*') { [Environment]::SetEnvironmentVariable([string]$name,$null,'Process') }
  }
  foreach ($path in @($base,$data,$bin,(Split-Path $pass),$pass)) {
    if (-not (Test-Path -LiteralPath $path)) { throw 'LOCAL_PATH_MISSING' }
    if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'LOCAL_LINK_REJECTED' }
  }
  foreach ($path in @((Split-Path $pass),$pass)) {
    foreach ($entry in (Get-Acl -LiteralPath $path).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
      if ($entry.AccessControlType -eq 'Allow' -and $entry.IdentityReference.Value -in @('S-1-1-0','S-1-5-11','S-1-5-32-545') -and
        ($entry.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData)) { throw 'PASSFILE_ACL_TOO_BROAD' }
    }
  }
  if ((Test-Path -LiteralPath "$data\postmaster.pid") -or @(Get-NetTCPConnection -LocalPort 55432 -State Listen -ErrorAction SilentlyContinue).Count) { throw 'INSTANCE_OR_PORT_CONFLICT' }
  if ((Get-FileHash 'db/postgres/migrations/0002_auth_storage.up.sql' -Algorithm SHA256).Hash.ToLowerInvariant() -ne '16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693') { throw 'MIGRATION_FILE_CHANGED' }
  New-Item -ItemType Directory -Path $dir | Out-Null
  $env:PGPASSFILE=$pass
  $env:PGCONNECT_TIMEOUT='5'
  & "$bin\pg_ctl.exe" start -D $data -l (Join-Path $base "auth-local-$run.log") -o '-h 127.0.0.1 -p 55432 -c log_statement=none -c log_min_error_statement=panic -c log_parameter_max_length=0 -c log_parameter_max_length_on_error=0' -w -t 20
  $started=Test-Path -LiteralPath "$data\postmaster.pid"
  $result.Started=$started
  if ($LASTEXITCODE -ne 0 -or -not $started) { throw 'LOCAL_START_FAILED' }
  $result['PreparationStage']='fixed_target_and_empty_tables'
  $preflight=Get-MindTraceAuthPreflightSql -Resume ([bool]$ResumeRun)
  Sql $preflight
  if ($ResumeRun) {
    # Resume only the three roles proved by this earlier launcher manifest.
    # Never alter passwords, add grants, remove data or create replacements.
    $result['PreparationStage']='resume_role_checks'
    Sql (Get-MindTraceAuthRoleCheckSql)
  }
  $env:MINDTRACE_PG_AUTH_TEST_AUTHORIZATION='LOCAL_AUTH_BEHAVIOR_ONLY'
  $env:MINDTRACE_PG_HOST='127.0.0.1'; $env:MINDTRACE_PG_PORT='55432'; $env:MINDTRACE_PG_DATABASE='mindtrace_schema_test'
  if ($ResetLocalAppPassword) {
    $result['PreparationStage']='app_reset_role_safety'
    Sql @'
DO $app$
DECLARE role_oid oid; memberships text[];
BEGIN
 SELECT oid INTO role_oid FROM pg_roles WHERE rolname='mindtrace_local_app_test' AND rolcanlogin
  AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication);
 IF role_oid IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='APP_RESET_UNSAFE_ROLE'; END IF;
 SELECT array_agg(r.rolname::text ORDER BY r.rolname) INTO memberships FROM pg_auth_members m
  JOIN pg_roles r ON r.oid=m.roleid WHERE m.member=role_oid;
 IF memberships IS DISTINCT FROM ARRAY['mindtrace_app']::text[]
 OR EXISTS(SELECT FROM pg_stat_activity WHERE usename='mindtrace_local_app_test' AND datname<>'mindtrace_schema_test')
 OR EXISTS(SELECT FROM pg_shdepend WHERE refclassid='pg_authid'::regclass AND refobjid=role_oid
   AND dbid<>0 AND dbid<>(SELECT oid FROM pg_database WHERE datname='mindtrace_schema_test'))
 OR EXISTS(SELECT FROM pg_hba_file_rules WHERE error IS NOT NULL OR (type LIKE 'host%' AND auth_method NOT IN ('scram-sha-256','reject'))) THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='APP_RESET_SCOPE_OR_AUTH_POLICY_REJECTED'; END IF;
END;
$app$;
'@
    $result['PreparationStage']='reset_local_app_password'
    Write-Host 'Set ONLY mindtrace_local_app_test password using the hidden PostgreSQL prompts.'
    & "$bin\psql.exe" @a -c 'SET password_encryption = ''scram-sha-256''' -c '\password mindtrace_local_app_test'
    if ($LASTEXITCODE -ne 0) { throw 'APP_PASSWORD_RESET_FAILED' }
    $result['AppPasswordResetCompleted']=$true
    Write-Host 'Re-enter that NEW app password once for immediate verification and the subsequent test process.'
    Read-LoginPassword 'MINDTRACE_PG_APP_PASSWORD'
    $env:MINDTRACE_PG_APP_RESET_AUTHORIZATION='RESET_LOCAL_APP_ONLY'
    & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --app-only
    $result['AppPasswordVerificationExitCode']=$LASTEXITCODE
    if ($LASTEXITCODE -ne 0) { throw 'APP_PASSWORD_VERIFICATION_FAILED_STOP_NO_RETRY' }
  }
  foreach ($pair in $roles) {
    $name=$pair[0]; $group=$pair[1]
    if ($ResumeRun) { continue }
    $result['PreparationStage']='create_test_roles'
    # Identifiers are the fixed allowlist above. No password is placed in SQL.
    $sql="BEGIN; CREATE ROLE $name LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; GRANT CONNECT ON DATABASE mindtrace_schema_test TO $name;"
    if ($group) { $sql += " GRANT $group TO $name;" }
    Sql ($sql+' COMMIT;')
    $created.Add($name)
    Write-Host "Set a NEW local test password for $name (hidden psql prompts)."
    # psql encrypts the password client-side using the server's SCRAM setting.
    & "$bin\psql.exe" @a -c 'SET password_encryption = ''scram-sha-256''' -c "\password $name"
    if ($LASTEXITCODE -ne 0) { throw 'LOCAL_PASSWORD_SETUP_FAILED' }
  }
  Write-Host 'Enter the existing/new passwords for the test child process. Nothing will be printed or written to a password file.'
  foreach ($key in $passwords.Keys) {
    if ($ResetLocalAppPassword -and $key -eq 'MINDTRACE_PG_APP_PASSWORD') { continue }
    Read-LoginPassword $key
  }
  $env:MINDTRACE_PG_AUTH_TEST_AUTHORIZATION='LOCAL_AUTH_BEHAVIOR_ONLY'
  $env:MINDTRACE_PG_HOST='127.0.0.1'; $env:MINDTRACE_PG_PORT='55432'; $env:MINDTRACE_PG_DATABASE='mindtrace_schema_test'
  $cache=Join-Path $dir 'cache'; New-Item -ItemType Directory -Path $cache | Out-Null
  $env:TEMP=$cache; $env:TMP=$cache
  if ($ResolveRemainingPasswords) {
    $result['PreparationStage']='remaining_password_diagnosis'
    & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --diagnose-remaining
    $result['DiagnosisExitCode']=$LASTEXITCODE
    if ($LASTEXITCODE -notin @(0,2)) { throw 'NON_PASSWORD_DIAGNOSIS_FAILURE_OR_PROTECTED_LOGIN_FAILED' }
    $diagnosis=Get-Content -LiteralPath (Join-Path $dir 'login-diagnosis.json') -Raw | ConvertFrom-Json
    $allowed=@('mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')
    if (@($diagnosis.rows).Count -ne 6) { throw 'DIAGNOSIS_SHAPE_INVALID' }
    $resetRoles=[Collections.Generic.List[string]]::new()
    $result['RemainingPasswordsReset']=@()
    foreach ($row in $diagnosis.rows) {
      if ($row.status -eq 'passed') { continue }
      if ($row.status -ne 'failed' -or $row.sqlState -ne '28P01' -or $row.role -notin $allowed) { throw 'RESET_NOT_AUTHORIZED_BY_DIAGNOSIS' }
      $login=[string]$row.role
      $result['PreparationStage']='remaining_role_reset_safety'
      Sql (Get-MindTraceRemainingResetSql -Login $login)
      $confirm=Read-Host "Reset ONLY $login after its 28P01? Type RESET to proceed"
      if ($confirm -cne 'RESET') { throw 'REMAINING_RESET_DECLINED' }
      & "$bin\psql.exe" @a -c 'SET password_encryption = ''scram-sha-256''' -c "\password $login"
      if ($LASTEXITCODE -ne 0) { throw 'REMAINING_PASSWORD_RESET_FAILED' }
      $resetRoles.Add($login)
      $result.RemainingPasswordsReset=@($resetRoles)
      $key=@($passwords.Keys | Where-Object { $passwords[$_] -eq $login })
      if ($key.Count -ne 1) { throw 'PASSWORD_ROLE_MAPPING_INVALID' }
      Read-LoginPassword ([string]$key[0])
      $env:MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION='RESET_REMAINING_LOCAL_ONLY'
      $result['PreparationStage']='remaining_reset_verification'
      & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --check-remaining $login
      if ($LASTEXITCODE -ne 0) { throw 'REMAINING_RESET_VERIFICATION_FAILED_STOP_NO_RETRY' }
    }
  }
  $result['PreparationStage']='six_login_password_verification'
  & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run
  $result['LoginVerificationExitCode']=$LASTEXITCODE
  if ($LASTEXITCODE -ne 0) { throw 'LOGIN_VERIFICATION_FAILED_NO_BEHAVIOR_TEST' }
  $result.TestsExecuted=1
  $result['PreparationStage']='vitest'
  & pnpm exec vitest run --config vitest.postgres-auth.config.ts
  $result.TestExitCode=$LASTEXITCODE
  if ($LASTEXITCODE -ne 0) { throw 'AUTH_BEHAVIOR_FAILED_PRESERVE_FIXTURES' }
  # No automatic fixture cleanup on failure and no schema rollback. The test owns
  # successful fixture cleanup; this wrapper only removes roles it just created.
  foreach ($pair in $roles) {
    $name=$pair[0]; $group=$pair[1]
    if ($ResumeRun) { continue } # Preserve prior-run roles; cleanup needs explicit ownership review.
    $sql='BEGIN;'
    if ($group) { $sql += " REVOKE $group FROM $name;" }
    $sql += " REVOKE CONNECT ON DATABASE mindtrace_schema_test FROM $name; DROP ROLE $name; COMMIT;"
    Sql $sql
  }
} catch {
  $result.Failure='LOCAL_AUTH_BATCH_STOPPED_REVIEW_EVIDENCE'
  Write-Host $result.Failure
} finally {
  foreach ($key in $passwords.Keys) { [Environment]::SetEnvironmentVariable($key,$null,'Process') }
  [Environment]::SetEnvironmentVariable('MINDTRACE_PG_AUTH_TEST_AUTHORIZATION',$null,'Process')
  [Environment]::SetEnvironmentVariable('MINDTRACE_PG_APP_RESET_AUTHORIZATION',$null,'Process')
  [Environment]::SetEnvironmentVariable('MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION',$null,'Process')
  $result.CreatedRoles=@($created)
  if ($ResumeRun) { $result['ReusedRoles']=$resumedRoles }
  if ($started) {
    & "$bin\pg_ctl.exe" stop -D $data -m fast -w -t 20
    $result.Stopped=($LASTEXITCODE -eq 0 -and -not(Test-Path -LiteralPath "$data\postmaster.pid") -and @(Get-NetTCPConnection -LocalPort 55432 -State Listen -ErrorAction SilentlyContinue).Count -eq 0)
  }
  if (Test-Path -LiteralPath $dir) { $result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir 'lifecycle.json') -Encoding UTF8 }
  Write-Host "Safe evidence: $dir"
  Write-Host "Database stopped: $($result.Stopped)"
}
if ($result.Failure -or -not $result.Stopped) { exit 1 }
