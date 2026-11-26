param([switch]$AuthorizeLocalDeletionTest)
$ErrorActionPreference = 'Stop'
if (-not $AuthorizeLocalDeletionTest) { throw 'LOCAL_DELETION_TEST_AUTHORIZATION_REQUIRED' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($root -cne 'D:\Projects\AI-Mood-Journal') { throw 'FIXED_ROOT_REQUIRED' }
$bin = 'D:\MindTraceLocal\postgres16-test\pgsql\bin'
foreach ($exe in @('initdb.exe', 'pg_ctl.exe', 'psql.exe')) {
  if (-not (Test-Path -LiteralPath (Join-Path $bin $exe) -PathType Leaf)) { throw 'LOCAL_PG16_BINARIES_REQUIRED' }
}
if (@(Get-NetTCPConnection -LocalPort 55434 -State Listen -ErrorAction SilentlyContinue).Count -gt 0) {
  throw 'DELETION_TEST_PORT_55434_OCCUPIED'
}

$run = [Guid]::NewGuid().ToString('N')
$clusterDir = "D:\MindTraceLocal\postgres16-deletion-test-$run"
$dataDir = Join-Path $clusterDir 'data'
$privateDir = Join-Path $clusterDir 'private'
$passfile = Join-Path $privateDir 'pgpass.conf'
$pwfile = Join-Path $privateDir 'initdb.pw'
$pgLog = Join-Path $clusterDir 'postgres.log'
$evidenceDir = Join-Path $root ".tmp\postgres-deletion-$run"
New-Item -ItemType Directory -Path $evidenceDir | Out-Null
$eventsFile = Join-Path $evidenceDir 'events.jsonl'

$sessions = [Collections.Generic.List[object]]::new()
$passed = [Collections.Generic.List[string]]::new()
$started = $false
$result = [ordered]@{
  Run = $run
  Port = 55434
  Database = 'mindtrace_deletion_test'
  Passed = $false
  Stopped = $false
  ClusterCleaned = $false
  Cases = @()
  Error = $null
}
$overall = [Diagnostics.Stopwatch]::StartNew()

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
  $argsList = @('-X', '-w', '-h', '127.0.0.1', '-p', '55434', '-U', 'postgres', '-d', $database, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate') + $extraArgs + @('-f', $file)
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
function Open-Session([ValidateSet('postgres', 'mindtrace_del_app_test', 'mindtrace_del_gateway_test', 'mindtrace_del_worker_test')][string]$user) {
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.FileName = Join-Path $bin 'psql.exe'
  $info.Arguments = "-X -qAt -w -h 127.0.0.1 -p 55434 -U $user -d mindtrace_deletion_test -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate"
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  foreach ($key in @($info.EnvironmentVariables.Keys)) { if ($key -like 'PG*') { $info.EnvironmentVariables.Remove($key) } }
  $info.EnvironmentVariables['PGPASSFILE'] = $passfile
  $info.EnvironmentVariables['PGCONNECT_TIMEOUT'] = '5'
  $p = [Diagnostics.Process]::Start($info)
  $session = [PSCustomObject]@{ Process = $p; ErrorTask = $p.StandardError.ReadToEndAsync(); Backend = 0; Label = $user }
  $sessions.Add($session)
  Send $session "SET statement_timeout='12s'; SET lock_timeout='10s'; SELECT 'BACKEND:'||pg_backend_pid();"
  $line = Read-Line $session
  if ($line -notmatch '^BACKEND:([0-9]+)$') { throw 'BACKEND_HANDSHAKE_FAILED' }
  $session.Backend = [int]$Matches[1]
  return $session
}
function Send($session, [string]$sql) {
  if ($overall.ElapsedMilliseconds -gt 180000) { throw 'SUITE_DEADLINE_EXCEEDED' }
  if ($session.Process.HasExited) { throw 'PSQL_EXITED_EARLY' }
  $session.Process.StandardInput.WriteLine($sql)
  $session.Process.StandardInput.Flush()
}
function Read-Line($session) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  do {
    $task = $session.Process.StandardOutput.ReadLineAsync()
    if (-not $task.Wait([int][math]::Max(1, 15000 - $watch.ElapsedMilliseconds))) { throw 'CLIENT_RESPONSE_TIMEOUT' }
    $line = $task.Result
    if ($null -eq $line) { throw 'PSQL_OUTPUT_ENDED' }
  } while ($line -eq '')
  return $line
}
function Expect($session, [string]$marker) {
  if ((Read-Line $session) -cne $marker) { throw 'ASSERTION_MARKER_MISMATCH' }
  Event 'observed' $marker
}
function Check($session, [string]$condition, [string]$marker) {
  Send $session "SELECT CASE WHEN ($condition) THEN '$marker' ELSE 'ASSERT_FAILED' END;"
  Expect $session $marker
}
function Wait-Blocked($monitor, $holder, $waiter, [string]$label) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  do {
    Send $monitor "SELECT CASE WHEN $($holder.Backend)=ANY(pg_blocking_pids($($waiter.Backend))) THEN 'BLOCKED' ELSE 'NOT_BLOCKED' END;"
    $state = Read-Line $monitor
    if ($state -eq 'BLOCKED') { Event 'observed' "LOCK_WAIT_$label"; return }
    if ($state -ne 'NOT_BLOCKED') { throw 'LOCK_MONITOR_FAILED' }
    Start-Sleep -Milliseconds 25
  } while ($watch.ElapsedMilliseconds -lt 5000)
  throw 'EXPECTED_LOCK_WAIT_NOT_OBSERVED'
}

try {
  New-Item -ItemType Directory -Path $clusterDir | Out-Null
  New-Item -ItemType Directory -Path $privateDir | Out-Null
  Set-PrivateAcl $privateDir $true

  $pwAdmin = New-EphemeralPassword
  $pwApp = New-EphemeralPassword
  $pwGateway = New-EphemeralPassword
  $pwWorker = New-EphemeralPassword

  [IO.File]::WriteAllText($pwfile, $pwAdmin, [Text.UTF8Encoding]::new($false))
  Set-PrivateAcl $pwfile $false

  & (Join-Path $bin 'initdb.exe') -D $dataDir -U postgres -E UTF8 --locale=C -A scram-sha-256 --pwfile=$pwfile 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'EPHEMERAL_INITDB_FAILED' }
  [IO.File]::Delete($pwfile)

  $pgpassLines = @(
    "127.0.0.1:55434:*:postgres:$pwAdmin",
    "127.0.0.1:55434:mindtrace_deletion_test:mindtrace_del_app_test:$pwApp",
    "127.0.0.1:55434:mindtrace_deletion_test:mindtrace_del_gateway_test:$pwGateway",
    "127.0.0.1:55434:mindtrace_deletion_test:mindtrace_del_worker_test:$pwWorker"
  )
  [IO.File]::WriteAllLines($passfile, $pgpassLines, [Text.UTF8Encoding]::new($false))
  Set-PrivateAcl $passfile $false
  Event 'stage' 'ephemeral_cluster_initialized'

  $pgStartInfo = [Diagnostics.ProcessStartInfo]::new()
  $pgStartInfo.FileName = Join-Path $bin 'pg_ctl.exe'
  $pgStartInfo.Arguments = "start -D `"$dataDir`" -l `"$pgLog`" -o `"-h 127.0.0.1 -p 55434 -c listen_addresses=127.0.0.1 -c log_statement=none -c log_min_error_statement=panic`" -w -t 20"
  $pgStartInfo.UseShellExecute = $false
  $pgStartInfo.CreateNoWindow = $true
  $pgStartProc = [Diagnostics.Process]::Start($pgStartInfo)
  if (-not $pgStartProc.WaitForExit(25000)) { throw 'EPHEMERAL_START_TIMEOUT' }
  $started = Test-Path -LiteralPath (Join-Path $dataDir 'postmaster.pid')
  if ($pgStartProc.ExitCode -ne 0 -or -not $started) { throw 'EPHEMERAL_START_FAILED' }
  Event 'stage' 'ephemeral_cluster_started'

  # Create test database
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.FileName = Join-Path $bin 'psql.exe'
  $info.Arguments = '-X -w -h 127.0.0.1 -p 55434 -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE mindtrace_deletion_test ENCODING ''UTF8''"'
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true
  foreach ($key in @($info.EnvironmentVariables.Keys)) { if ($key -like 'PG*') { $info.EnvironmentVariables.Remove($key) } }
  $info.EnvironmentVariables['PGPASSFILE'] = $passfile
  $pDb = [Diagnostics.Process]::Start($info); $pDb.WaitForExit(15000) | Out-Null
  if ($pDb.ExitCode -ne 0) { throw 'CREATE_TEST_DATABASE_FAILED' }

  # Apply roles.sql + 0001..0005 in strict order
  $r0 = Run-PsqlFile 'mindtrace_deletion_test' (Join-Path $root 'db\postgres\bootstrap\roles.sql')
  if ($r0.ExitCode -ne 0) { throw 'BOOTSTRAP_ROLES_FAILED' }

  $h1 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0001_accounts_identity_journal.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h2 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0002_auth_storage.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h3 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0003_session_repository.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h4 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0004_entry_feedback.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
  $h5 = (Get-FileHash (Join-Path $root 'db\postgres\migrations\0005_account_deletion.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()

  foreach ($step in @(
    @{ File = '0001_accounts_identity_journal.up.sql'; Args = @('-v', "migration_sha256=$h1") },
    @{ File = '0002_auth_storage.up.sql'; Args = @('-v', "core_sha256=$h1", '-v', "migration_sha256=$h2") },
    @{ File = '0003_session_repository.up.sql'; Args = @('-v', "migration_sha256=$h3") },
    @{ File = '0004_entry_feedback.up.sql'; Args = @('-v', "migration_sha256=$h4") },
    @{ File = '0005_account_deletion.up.sql'; Args = @('-v', "migration_sha256=$h5") }
  )) {
    $res = Run-PsqlFile 'mindtrace_deletion_test' (Join-Path $root "db\postgres\migrations\$($step.File)") $step.Args
    if ($res.ExitCode -ne 0) { throw 'MIGRATION_APPLY_FAILED' }
    Event 'migration_applied' $step.File
  }
  $passed.Add('migrations_0001_to_0005_applied')

  # 1. Run comprehensive single-connection SQL suite (catalog, roles, FORCE RLS 8-table cascade, trigger, state machine)
  $sqlRes = Run-PsqlFile 'mindtrace_deletion_test' (Join-Path $root 'tests\postgres\deletion.test.sql') @('-v', 'VERBOSITY=default', '-c', "SET mindtrace.allow_deletion_sql_test = 'yes'", '-c', "SET mindtrace.deletion_test_checksum = '$h5'")
  if ($sqlRes.ExitCode -ne 0 -or $sqlRes.Stdout -notmatch 'DELETION_SQL_TESTS_PASSED') {
    $errLines = ($sqlRes.Stderr -split "`r?`n" | Where-Object { $_ -match 'ERROR:|CONTEXT:|LINE ' } | Select-Object -First 4) -join ' | '
    if ($errLines) { Event 'sql_error' 'DELETION_SQL_SUITE_FAILED' $errLines }
    throw 'DELETION_SQL_SUITE_FAILED'
  }
  $passed.Add('deletion_sql_suite_and_8_table_force_rls_cascade')

  # 2. Verify down.sql rollback gate rejects non-pinned target with 42501 DELETION_ROLLBACK_REJECTED
  $downRes = Run-PsqlFile 'mindtrace_deletion_test' (Join-Path $root 'db\postgres\migrations\0005_account_deletion.down.sql') @('-v', 'VERBOSITY=verbose', '-c', "SET mindtrace.allow_deletion_rollback = 'yes'", '-c', "SET mindtrace.deletion_rollback_checksum = '$h5'")
  if ($downRes.ExitCode -eq 0 -or $downRes.Stderr -notmatch '\b42501\b' -or $downRes.Stderr -notmatch 'DELETION_ROLLBACK_REJECTED') {
    throw 'DOWN_MIGRATION_GATE_NOT_ENFORCED'
  }
  $passed.Add('down_migration_target_pin_gate_enforced')

  # 3. Create real non-privileged login roles for two-connection concurrency tests
  $admin = Open-Session 'postgres'
  Send $admin "BEGIN; CREATE ROLE mindtrace_del_app_test LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$pwApp'; GRANT CONNECT ON DATABASE mindtrace_deletion_test TO mindtrace_del_app_test; GRANT mindtrace_app TO mindtrace_del_app_test; CREATE ROLE mindtrace_del_gateway_test LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$pwGateway'; GRANT CONNECT ON DATABASE mindtrace_deletion_test TO mindtrace_del_gateway_test; GRANT mindtrace_auth_gateway TO mindtrace_del_gateway_test; CREATE ROLE mindtrace_del_worker_test LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$pwWorker'; GRANT CONNECT ON DATABASE mindtrace_deletion_test TO mindtrace_del_worker_test; GRANT mindtrace_deletion_worker TO mindtrace_del_worker_test; COMMIT; SELECT 'LOGIN_ROLES_READY';"
  Expect $admin 'LOGIN_ROLES_READY'

  $appConn = Open-Session 'mindtrace_del_app_test'
  $gwConn = Open-Session 'mindtrace_del_gateway_test'
  $w1Conn = Open-Session 'mindtrace_del_worker_test'
  $w2Conn = Open-Session 'mindtrace_del_worker_test'
  Check $appConn "current_user='mindtrace_del_app_test' AND NOT pg_has_role(current_user,'mindtrace_deletion_owner','MEMBER')" 'REAL_APP_LOGIN_VERIFIED'
  Check $gwConn "current_user='mindtrace_del_gateway_test' AND NOT pg_has_role(current_user,'mindtrace_deletion_owner','MEMBER')" 'REAL_GW_LOGIN_VERIFIED'
  Check $w1Conn "current_user='mindtrace_del_worker_test' AND NOT pg_has_role(current_user,'mindtrace_deletion_owner','MEMBER')" 'REAL_WORKER_LOGIN_VERIFIED'

  # Concurrency Case A: runActive() FOR UPDATE freeze barrier vs request_deletion()
  $uFreeze = "fictional-$run-freeze"
  Send $admin "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ('$uFreeze','zh-CN','Asia/Shanghai'); SELECT 'FREEZE_USER_READY';"
  Expect $admin 'FREEZE_USER_READY'

  Send $appConn "BEGIN; SELECT mindtrace.set_local_user('$uFreeze'); SELECT app_user_id FROM mindtrace.accounts WHERE app_user_id='$uFreeze' AND status='active' FOR UPDATE; SELECT 'APP_ACTIVE_LOCK_HELD';"
  $null = Read-Line $appConn
  Expect $appConn 'APP_ACTIVE_LOCK_HELD'

  Send $gwConn "BEGIN; SELECT mindtrace_deletion.request_deletion('$uFreeze')->>'state'; COMMIT; SELECT 'GW_REQUEST_COMMITTED';"
  Wait-Blocked $admin $appConn $gwConn 'FREEZE_BARRIER'

  Send $appConn "COMMIT; SELECT 'APP_COMMITTED';"
  Expect $appConn 'APP_COMMITTED'
  $reqState = Read-Line $gwConn
  if ($reqState -cne 'requested') { throw 'FREEZE_REQUEST_STATE_MISMATCH' }
  Expect $gwConn 'GW_REQUEST_COMMITTED'

  # Subsequent runActive() lock attempt must return 0 rows (account is now frozen)
  Send $appConn "BEGIN; SELECT mindtrace.set_local_user('$uFreeze'); SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM mindtrace.accounts WHERE app_user_id='$uFreeze' AND status='active' FOR UPDATE) THEN 'FROZEN_BARRIER_DENIED' ELSE 'ASSERT_FAILED' END; ROLLBACK;"
  Expect $appConn 'FROZEN_BARRIER_DENIED'
  $passed.Add('two_connection_freeze_barrier_lock_wait')

  # Concurrency Case B: cancel_deletion vs worker claim_task serialized by accounts FOR UPDATE
  $uRace = "fictional-$run-race"
  Send $admin "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ('$uRace','zh-CN','Asia/Shanghai'); SELECT 'RACE_USER_READY';"
  Expect $admin 'RACE_USER_READY'
  Send $gwConn "SELECT mindtrace_deletion.request_deletion('$uRace')->>'deletionId';"
  $raceDelId = Read-Line $gwConn
  if ($raceDelId -notmatch '^[0-9a-f-]{36}$') { throw 'RACE_DELETION_ID_INVALID' }
  Send $admin "UPDATE mindtrace_deletion.tasks SET requested_at=now()-interval '31 days', scheduled_at=now()-interval '1 day', retry_deadline=now()+interval '13 days', next_attempt_at=now()-interval '1 day' WHERE deletion_id='$raceDelId'; SELECT 'RACE_TASK_DUE';"
  Expect $admin 'RACE_TASK_DUE'

  # Worker holds accounts FOR UPDATE inside claim_task transaction while gateway attempts cancel_deletion
  Send $w1Conn "BEGIN; SELECT mindtrace_deletion.claim_task('$raceDelId','00000000-0000-4000-8000-000000000201',120)->>'state'; SELECT 'W1_CLAIM_LOCKED';"
  $w1ClaimState = Read-Line $w1Conn
  if ($w1ClaimState -cne 'processing') { throw 'W1_CLAIM_FAILED' }
  Expect $w1Conn 'W1_CLAIM_LOCKED'

  Send $gwConn "DO `$try`$ BEGIN PERFORM mindtrace_deletion.cancel_deletion('$uRace','$raceDelId'); RAISE EXCEPTION 'UNEXPECTED_CANCEL_SUCCESS'; EXCEPTION WHEN serialization_failure THEN NULL; END `$try`$; SELECT 'GW_CANCEL_REJECTED_40001';"
  Wait-Blocked $admin $w1Conn $gwConn 'CANCEL_VS_CLAIM'

  Send $w1Conn "COMMIT; SELECT 'W1_CLAIM_COMMITTED';"
  Expect $w1Conn 'W1_CLAIM_COMMITTED'
  Expect $gwConn 'GW_CANCEL_REJECTED_40001'
  $passed.Add('two_connection_cancel_vs_claim_serialization')

  # Concurrency Case C: Lease expiry + new worker claim fences stale worker out via CAS
  Send $admin "UPDATE mindtrace_deletion.tasks SET lease_until=clock_timestamp()-interval '1 second' WHERE deletion_id='$raceDelId'; SELECT 'LEASE_EXPIRED';"
  Expect $admin 'LEASE_EXPIRED'

  Send $w2Conn "SELECT mindtrace_deletion.claim_task('$raceDelId','00000000-0000-4000-8000-000000000202',120)->>'leaseEpoch';"
  $w2Epoch = Read-Line $w2Conn
  if ($w2Epoch -cne '2') { throw 'W2_RECLAIM_EPOCH_MISMATCH' }

  # Stale worker 1 tries mark_upstream_dispatched with old epoch=1/version=2/op1 -> rejected with 40001
  Send $w1Conn "DO `$stale`$ BEGIN PERFORM mindtrace_deletion.mark_upstream_dispatched('$raceDelId',2,1,'00000000-0000-4000-8000-000000000201'); RAISE EXCEPTION 'STALE_WORKER_NOT_FENCED'; EXCEPTION WHEN serialization_failure THEN NULL; END `$stale`$; SELECT 'STALE_WORKER_FENCED_40001';"
  Expect $w1Conn 'STALE_WORKER_FENCED_40001'

  # Worker 2 dispatches and finalizes cleanly
  Send $w2Conn "SELECT mindtrace_deletion.mark_upstream_dispatched('$raceDelId',3,2,'00000000-0000-4000-8000-000000000202')->>'taskVersion';"
  if ((Read-Line $w2Conn) -cne '4') { throw 'W2_DISPATCH_FAILED' }
  Send $w2Conn "SELECT mindtrace_deletion.finalize_local_deletion('$raceDelId',4,2,'00000000-0000-4000-8000-000000000202')->>'state';"
  if ((Read-Line $w2Conn) -cne 'completed') { throw 'W2_FINALIZE_FAILED' }
  $passed.Add('stale_worker_cas_fencing_and_reclaim_finalize')

  # 4. Run TypeScript end-to-end integration tests (Gateway HTTP + Worker + Repo + Mock CAM V3 against real PG 16)
  $vitestInfo = [Diagnostics.ProcessStartInfo]::new()
  $vitestInfo.FileName = Join-Path $root 'node_modules\.bin\vitest.cmd'
  $vitestInfo.Arguments = 'run --config vitest.postgres-deletion.config.ts'
  $vitestInfo.WorkingDirectory = $root
  $vitestInfo.UseShellExecute = $false
  $vitestInfo.CreateNoWindow = $true
  $vitestInfo.RedirectStandardOutput = $true
  $vitestInfo.RedirectStandardError = $true
  $vitestInfo.EnvironmentVariables['MINDTRACE_DEL_TEST_AUTHORIZED'] = '1'
  $vitestInfo.EnvironmentVariables['MINDTRACE_DEL_TEST_PG_PORT'] = '55434'
  $vitestInfo.EnvironmentVariables['MINDTRACE_DEL_TEST_PG_DB'] = 'mindtrace_deletion_test'
  $vitestInfo.EnvironmentVariables['MINDTRACE_DEL_TEST_ADMIN_PW'] = $pwAdmin
  $vitestInfo.EnvironmentVariables['MINDTRACE_DEL_TEST_GW_PW'] = $pwGateway
  $vitestInfo.EnvironmentVariables['MINDTRACE_DEL_TEST_WORKER_PW'] = $pwWorker
  $vitestProc = [Diagnostics.Process]::Start($vitestInfo)
  $vitestOutTask = $vitestProc.StandardOutput.ReadToEndAsync()
  $vitestErrTask = $vitestProc.StandardError.ReadToEndAsync()
  if (-not $vitestProc.WaitForExit(60000)) { $vitestProc.Kill(); throw 'TS_DELETION_E2E_TIMEOUT' }
  if ($vitestProc.ExitCode -ne 0) {
    $errPreview = (($vitestOutTask.Result + "`n" + $vitestErrTask.Result) -split "`r?`n" | Where-Object { $_ -match 'Error:|AssertionError|error:|Expected|Received|violates' } | Select-Object -First 8) -join ' | '
    if ($errPreview) { Event 'ts_error' 'TS_DELETION_E2E_FAILED' $errPreview }
    throw 'TS_DELETION_E2E_FAILED'
  }
  Event 'observed' 'TS_DELETION_E2E_PASSED'
  $passed.Add('ts_gateway_worker_repo_mock_cam_e2e')

  $result.Passed = $true
} catch {
  $result.Error = 'DELETION_TEST_FAILED'
  if ($_.Exception.Message -match '^[A-Z0-9_]+$') { $result.Error = $_.Exception.Message }
  Event 'failure' $result.Error
} finally {
  foreach ($session in $sessions) {
    try {
      if (-not $session.Process.HasExited) {
        if ($result.Passed) {
          $session.Process.StandardInput.WriteLine('\q')
          $session.Process.StandardInput.Flush()
        }
        if (-not $result.Passed -or -not $session.Process.WaitForExit(3000)) {
          $session.Process.Kill()
          $session.Process.WaitForExit()
        }
      }
      $session.Process.Dispose()
    } catch {}
  }
  if ($started) {
    $pgStopInfo = [Diagnostics.ProcessStartInfo]::new()
    $pgStopInfo.FileName = Join-Path $bin 'pg_ctl.exe'
    $pgStopInfo.Arguments = "stop -D `"$dataDir`" -m fast -w -t 20"
    $pgStopInfo.UseShellExecute = $false
    $pgStopInfo.CreateNoWindow = $true
    $pgStopProc = [Diagnostics.Process]::Start($pgStopInfo)
    $pgStopExited = $pgStopProc.WaitForExit(25000)
    $result.Stopped = ($pgStopExited -and $pgStopProc.ExitCode -eq 0 -and -not (Test-Path -LiteralPath (Join-Path $dataDir 'postmaster.pid')) -and @(Get-NetTCPConnection -LocalPort 55434 -State Listen -ErrorAction SilentlyContinue).Count -eq 0)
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
if (-not $result.Passed -or -not $result.Stopped) { throw 'LOCAL_DELETION_SUITE_FAILED_RETAIN_EVIDENCE' }
Write-Output 'POSTGRES_DELETION_INTEGRATION_TESTS_PASSED'
