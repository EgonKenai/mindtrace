param([switch]$AuthorizeLocalExportTest)
$ErrorActionPreference = 'Stop'
if (-not $AuthorizeLocalExportTest) { throw 'LOCAL_EXPORT_TEST_AUTHORIZATION_REQUIRED' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($root -cne 'D:\Projects\AI-Mood-Journal') { throw 'FIXED_ROOT_REQUIRED' }
$bin = 'D:\MindTraceLocal\postgres16-test\pgsql\bin'
foreach ($exe in @('initdb.exe', 'pg_ctl.exe', 'psql.exe')) {
  if (-not (Test-Path -LiteralPath (Join-Path $bin $exe) -PathType Leaf)) { throw 'LOCAL_PG16_BINARIES_REQUIRED' }
}
if (@(Get-NetTCPConnection -LocalPort 55435 -State Listen -ErrorAction SilentlyContinue).Count -gt 0) {
  throw 'EXPORT_TEST_PORT_55435_OCCUPIED'
}

$run = [Guid]::NewGuid().ToString('N')
$clusterDir = "D:\MindTraceLocal\postgres16-export-test-$run"
$dataDir = Join-Path $clusterDir 'data'
$privateDir = Join-Path $clusterDir 'private'
$passfile = Join-Path $privateDir 'pgpass.conf'
$pwfile = Join-Path $privateDir 'initdb.pw'
$pgLog = Join-Path $clusterDir 'postgres.log'
$evidenceDir = Join-Path $root ".tmp\postgres-export-$run"
New-Item -ItemType Directory -Path $evidenceDir | Out-Null
$eventsFile = Join-Path $evidenceDir 'events.jsonl'

$passed = [Collections.Generic.List[string]]::new()
$started = $false
$result = [ordered]@{
  Run = $run
  Port = 55435
  Database = 'mindtrace_export_test'
  Passed = $false
  Stopped = $false
  ClusterCleaned = $false
  Cases = @()
  Error = $null
}

function Event([string]$kind, [string]$label, $detail = $null) {
  [ordered]@{ event = $kind; label = $label; detail = $detail } | ConvertTo-Json -Compress | Add-Content -LiteralPath $eventsFile -Encoding UTF8
}
function Set-PrivateAcl([string]$path, [bool]$isDir) {
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  if ($isDir) {
    $acl = [IO.Directory]::GetAccessControl($path)
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  } else {
    $acl = [IO.File]::GetAccessControl($path)
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow')
  }
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($existing in @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))) {
    $acl.RemoveAccessRuleSpecific($existing)
  }
  $acl.AddAccessRule($rule)
  if ($isDir) { [IO.Directory]::SetAccessControl($path, $acl) } else { [IO.File]::SetAccessControl($path, $acl) }
}
function New-EphemeralPassword {
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $bytes = New-Object byte[] 24
  try {
    $rng.GetBytes($bytes)
    return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', 'A').Replace('/', 'B')
  } finally {
    [Array]::Clear($bytes, 0, $bytes.Length)
    $rng.Dispose()
  }
}
function Run-PsqlFile([string]$database, [string]$file, [string[]]$extraArgs = @()) {
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.FileName = Join-Path $bin 'psql.exe'
  $argsList = @('-X', '-w', '-h', '127.0.0.1', '-p', '55435', '-U', 'postgres', '-d', $database, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate') + $extraArgs + @('-f', $file)
  $info.Arguments = ($argsList | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  foreach ($key in @($info.EnvironmentVariables.Keys)) { if ($key -like 'PG*') { $info.EnvironmentVariables.Remove($key) } }
  $info.EnvironmentVariables['PGPASSFILE'] = $passfile
  $info.EnvironmentVariables['PGCONNECT_TIMEOUT'] = '5'
  $proc = [Diagnostics.Process]::Start($info)
  $outTask = $proc.StandardOutput.ReadToEndAsync()
  $errTask = $proc.StandardError.ReadToEndAsync()
  if (-not $proc.WaitForExit(30000)) { $proc.Kill(); throw 'PSQL_FILE_TIMEOUT' }
  return [PSCustomObject]@{ ExitCode = $proc.ExitCode; Stdout = $outTask.Result; Stderr = $errTask.Result }
}
function Run-PsqlCommand([string]$database, [string]$sql) {
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.FileName = Join-Path $bin 'psql.exe'
  $info.Arguments = "-X -w -h 127.0.0.1 -p 55435 -U postgres -d $database -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -c `"$sql`""
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  foreach ($key in @($info.EnvironmentVariables.Keys)) { if ($key -like 'PG*') { $info.EnvironmentVariables.Remove($key) } }
  $info.EnvironmentVariables['PGPASSFILE'] = $passfile
  $info.EnvironmentVariables['PGCONNECT_TIMEOUT'] = '5'
  $proc = [Diagnostics.Process]::Start($info)
  $outTask = $proc.StandardOutput.ReadToEndAsync()
  $errTask = $proc.StandardError.ReadToEndAsync()
  if (-not $proc.WaitForExit(15000)) { $proc.Kill(); throw 'PSQL_COMMAND_TIMEOUT' }
  return [PSCustomObject]@{ ExitCode = $proc.ExitCode; Stdout = $outTask.Result; Stderr = $errTask.Result }
}

try {
  New-Item -ItemType Directory -Path $clusterDir | Out-Null
  New-Item -ItemType Directory -Path $privateDir | Out-Null
  Set-PrivateAcl $privateDir $true

  $pwAdmin = New-EphemeralPassword
  $pwApp = New-EphemeralPassword

  [IO.File]::WriteAllText($pwfile, $pwAdmin, [Text.UTF8Encoding]::new($false))
  Set-PrivateAcl $pwfile $false

  & (Join-Path $bin 'initdb.exe') -D $dataDir -U postgres -E UTF8 --locale=C -A scram-sha-256 --pwfile=$pwfile 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'EPHEMERAL_INITDB_FAILED' }
  [IO.File]::Delete($pwfile)

  $pgpassLines = @(
    "127.0.0.1:55435:*:postgres:$pwAdmin",
    "127.0.0.1:55435:mindtrace_export_test:mindtrace_exp_app_test:$pwApp"
  )
  [IO.File]::WriteAllLines($passfile, $pgpassLines, [Text.UTF8Encoding]::new($false))
  Set-PrivateAcl $passfile $false
  Event 'stage' 'ephemeral_cluster_initialized'

  $pgStartInfo = [Diagnostics.ProcessStartInfo]::new()
  $pgStartInfo.FileName = Join-Path $bin 'pg_ctl.exe'
  $pgStartInfo.Arguments = "start -D `"$dataDir`" -l `"$pgLog`" -o `"-h 127.0.0.1 -p 55435 -c listen_addresses=127.0.0.1 -c log_statement=none -c log_min_error_statement=panic`" -w -t 20"
  $pgStartInfo.UseShellExecute = $false
  $pgStartInfo.CreateNoWindow = $true
  $pgStartProc = [Diagnostics.Process]::Start($pgStartInfo)
  if (-not $pgStartProc.WaitForExit(25000)) { throw 'EPHEMERAL_START_TIMEOUT' }
  $started = Test-Path -LiteralPath (Join-Path $dataDir 'postmaster.pid')
  if ($pgStartProc.ExitCode -ne 0 -or -not $started) { throw 'EPHEMERAL_START_FAILED' }
  Event 'stage' 'ephemeral_cluster_started'

  # Create test database
  $dbRes = Run-PsqlCommand 'postgres' "CREATE DATABASE mindtrace_export_test ENCODING 'UTF8'"
  if ($dbRes.ExitCode -ne 0) { throw 'CREATE_TEST_DATABASE_FAILED' }

  # Apply roles.sql + 0001..0006 in strict order
  $r0 = Run-PsqlFile 'mindtrace_export_test' (Join-Path $root 'db\postgres\bootstrap\roles.sql')
  if ($r0.ExitCode -ne 0) { throw 'BOOTSTRAP_ROLES_FAILED' }

  $h1 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0001_accounts_identity_journal.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h2 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0002_auth_storage.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h3 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0003_session_repository.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h4 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0004_entry_feedback.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h5 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0005_account_deletion.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h6 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0006_account_export_readonly.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()

  foreach ($step in @(
    @{ File = '0001_accounts_identity_journal.up.sql'; Args = @('-v', "migration_sha256=$h1") },
    @{ File = '0002_auth_storage.up.sql'; Args = @('-v', "core_sha256=$h1", '-v', "migration_sha256=$h2") },
    @{ File = '0003_session_repository.up.sql'; Args = @('-v', "migration_sha256=$h3") },
    @{ File = '0004_entry_feedback.up.sql'; Args = @('-v', "migration_sha256=$h4") },
    @{ File = '0005_account_deletion.up.sql'; Args = @('-v', "migration_sha256=$h5") },
    @{ File = '0006_account_export_readonly.up.sql'; Args = @('-v', "migration_sha256=$h6") }
  )) {
    $res = Run-PsqlFile 'mindtrace_export_test' (Join-Path $root "db\postgres\migrations\$($step.File)") $step.Args
    if ($res.ExitCode -ne 0) {
      $errLines = ($res.Stderr -split "`r?`n" | Where-Object { $_ -match 'ERROR:|CONTEXT:|LINE ' } | Select-Object -First 4) -join ' | '
      if ($errLines) { Event 'sql_error' $step.File $errLines }
      throw 'MIGRATION_APPLY_FAILED'
    }
    Event 'migration_applied' $step.File
  }
  $passed.Add('migrations_0001_to_0006_applied')

  # 1. Run SQL least-privilege column + RLS isolation suite
  $sqlRes = Run-PsqlFile 'mindtrace_export_test' (Join-Path $root 'tests\postgres\export.test.sql') @('-v', 'VERBOSITY=default', '-c', "SET mindtrace.allow_export_sql_test = 'yes'", '-c', "SET mindtrace.export_test_checksum = '$h6'")
  if ($sqlRes.ExitCode -ne 0 -or $sqlRes.Stdout -notmatch 'EXPORT_SQL_TESTS_PASSED') {
    $errLines = ($sqlRes.Stderr -split "`r?`n" | Where-Object { $_ -match 'ERROR:|CONTEXT:|LINE ' } | Select-Object -First 4) -join ' | '
    if ($errLines) { Event 'sql_error' 'EXPORT_SQL_SUITE_FAILED' $errLines }
    throw 'EXPORT_SQL_SUITE_FAILED'
  }
  $passed.Add('export_sql_suite_column_privileges_and_rls')

  # 2. Verify 0006 down.sql rollback target pin gate rejects non-pinned target with 42501 EXPORT_ROLLBACK_REJECTED
  $downRes = Run-PsqlFile 'mindtrace_export_test' (Join-Path $root 'db\postgres\migrations\0006_account_export_readonly.down.sql') @('-v', 'VERBOSITY=verbose', '-c', "SET mindtrace.allow_export_rollback = 'yes'", '-c', "SET mindtrace.export_rollback_checksum = '$h6'")
  if ($downRes.ExitCode -eq 0 -or $downRes.Stderr -notmatch '\b42501\b' -or $downRes.Stderr -notmatch 'EXPORT_ROLLBACK_REJECTED') {
    throw 'DOWN_MIGRATION_GATE_NOT_ENFORCED'
  }
  $passed.Add('down_migration_0006_target_pin_gate_enforced')

  # 3. Create non-privileged application login role for TypeScript E2E integration tests
  $roleSql = "BEGIN; CREATE ROLE mindtrace_exp_app_test LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$pwApp'; GRANT CONNECT ON DATABASE mindtrace_export_test TO mindtrace_exp_app_test; GRANT mindtrace_app TO mindtrace_exp_app_test; COMMIT;"
  $roleRes = Run-PsqlCommand 'mindtrace_export_test' $roleSql
  if ($roleRes.ExitCode -ne 0) { throw 'CREATE_APP_LOGIN_ROLE_FAILED' }
  $passed.Add('non_privileged_app_login_role_ready')

  # 4. Run TypeScript end-to-end integration tests (PostgresExportRepository + ChinaExportService + HTTP handler)
  $vitestInfo = [Diagnostics.ProcessStartInfo]::new()
  $vitestInfo.FileName = Join-Path $root 'node_modules\.bin\vitest.cmd'
  $vitestInfo.Arguments = 'run --config vitest.postgres-export.config.ts'
  $vitestInfo.WorkingDirectory = $root
  $vitestInfo.UseShellExecute = $false
  $vitestInfo.CreateNoWindow = $true
  $vitestInfo.RedirectStandardOutput = $true
  $vitestInfo.RedirectStandardError = $true
  $vitestInfo.EnvironmentVariables['MINDTRACE_EXPORT_TEST_AUTHORIZED'] = '1'
  $vitestInfo.EnvironmentVariables['MINDTRACE_EXPORT_TEST_PG_PORT'] = '55435'
  $vitestInfo.EnvironmentVariables['MINDTRACE_EXPORT_TEST_PG_DB'] = 'mindtrace_export_test'
  $vitestInfo.EnvironmentVariables['MINDTRACE_EXPORT_TEST_ADMIN_PW'] = $pwAdmin
  $vitestInfo.EnvironmentVariables['MINDTRACE_EXPORT_TEST_APP_PW'] = $pwApp
  $vitestProc = [Diagnostics.Process]::Start($vitestInfo)
  $vitestOutTask = $vitestProc.StandardOutput.ReadToEndAsync()
  $vitestErrTask = $vitestProc.StandardError.ReadToEndAsync()
  if (-not $vitestProc.WaitForExit(60000)) { $vitestProc.Kill(); throw 'TS_EXPORT_E2E_TIMEOUT' }
  if ($vitestProc.ExitCode -ne 0) {
    $errPreview = (($vitestOutTask.Result + "`n" + $vitestErrTask.Result) -split "`r?`n" | Where-Object { $_ -match 'Error:|AssertionError|error:|Expected|Received|violates|25006' } | Select-Object -First 8) -join ' | '
    if ($errPreview) { Event 'ts_error' 'TS_EXPORT_E2E_FAILED' $errPreview }
    throw 'TS_EXPORT_E2E_FAILED'
  }
  Event 'observed' 'TS_EXPORT_E2E_PASSED'
  $passed.Add('ts_export_repository_service_http_e2e')

  $result.Passed = $true
} catch {
  $result.Error = 'EXPORT_TEST_FAILED'
  if ($_.Exception.Message -match '^[A-Z0-9_]+$') { $result.Error = $_.Exception.Message }
  Event 'failure' $result.Error
} finally {
  if ($started) {
    $pgStopInfo = [Diagnostics.ProcessStartInfo]::new()
    $pgStopInfo.FileName = Join-Path $bin 'pg_ctl.exe'
    $pgStopInfo.Arguments = "stop -D `"$dataDir`" -m fast -w -t 20"
    $pgStopInfo.UseShellExecute = $false
    $pgStopInfo.CreateNoWindow = $true
    $pgStopProc = [Diagnostics.Process]::Start($pgStopInfo)
    $pgStopExited = $pgStopProc.WaitForExit(25000)
    $result.Stopped = ($pgStopExited -and $pgStopProc.ExitCode -eq 0 -and -not (Test-Path -LiteralPath (Join-Path $dataDir 'postmaster.pid')) -and @(Get-NetTCPConnection -LocalPort 55435 -State Listen -ErrorAction SilentlyContinue).Count -eq 0)
  } else {
    $result.Stopped = $true
  }
  if ([IO.File]::Exists($pwfile)) { try { [IO.File]::Delete($pwfile) } catch {} }
  if ([IO.File]::Exists($passfile)) { try { [IO.File]::Delete($passfile) } catch {} }
  if ($result.Passed -and $result.Stopped -and (Test-Path -LiteralPath $clusterDir)) {
    Remove-Item -LiteralPath $clusterDir -Recurse -Force
    $result.ClusterCleaned = -not (Test-Path -LiteralPath $clusterDir)
  }
  $result.Cases = @($passed.ToArray())
  $result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $evidenceDir 'result.json') -Encoding UTF8
  Write-Output "Evidence: $evidenceDir"
}
if (-not $result.Passed -or -not $result.Stopped) { throw 'LOCAL_EXPORT_SUITE_FAILED_RETAIN_EVIDENCE' }
Write-Output 'POSTGRES_EXPORT_INTEGRATION_TESTS_PASSED'
