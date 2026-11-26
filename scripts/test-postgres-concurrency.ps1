param(
  [switch]$AuthorizeLocalDatabase,
  [string]$Passfile = 'D:\MindTraceLocal\postgres16-test\private\pgpass.conf'
)
$ErrorActionPreference = 'Stop'
if (-not $AuthorizeLocalDatabase) { throw 'LOCAL_TEST_AUTHORIZATION_REQUIRED_NO_CONNECTION' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$private = 'D:\MindTraceLocal\postgres16-test\private\'
$Passfile = [IO.Path]::GetFullPath($Passfile)
if (-not $Passfile.StartsWith($private, [StringComparison]::OrdinalIgnoreCase)) { throw 'PRIVATE_PASSFILE_LOCATION_REQUIRED' }
if (-not (Test-Path -LiteralPath $Passfile -PathType Leaf)) { throw 'PROTECTED_PASSFILE_REQUIRED' }
foreach ($item in @($private, $Passfile)) {
  if ((Get-Item -LiteralPath $item -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'PASSFILE_LINK_REJECTED' }
}
$acl = Get-Acl -LiteralPath $Passfile
foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -in @('S-1-1-0','S-1-5-11','S-1-5-32-545') -and
      ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData)) { throw 'PASSFILE_TOO_BROAD' }
}
$psql = 'D:\MindTraceLocal\postgres16-test\pgsql\bin\psql.exe'
if (-not (Test-Path -LiteralPath $psql -PathType Leaf)) { throw 'PSQL_NOT_FOUND' }
$run = [Guid]::NewGuid().ToString('N')
$a = "fictional-$run-a"
$b = "fictional-$run-b"
$raceA = "fictional-$run-race-a"
$raceB = "fictional-$run-race-b"
$directory = Join-Path $root ".tmp/postgres-concurrency-$run"
New-Item -ItemType Directory -Path $directory | Out-Null
$evidence = Join-Path $directory 'events.jsonl'
$sessions = [Collections.Generic.List[object]]::new()
$passed = [Collections.Generic.List[string]]::new()
$result = [ordered]@{ Passed=$false; Cases=@(); RealDriverPoolTested=$false; ServerManagedByTool=$false; Error=$null }
$overall=[Diagnostics.Stopwatch]::StartNew()

function Event($kind, $label, $extra = $null) {
  [ordered]@{event=$kind;label=$label;detail=$extra} | ConvertTo-Json -Compress | Add-Content -LiteralPath $evidence -Encoding UTF8
}
function Open-Session([ValidateSet('postgres','mindtrace_local_app_test','mindtrace_local_identity_test')][string]$user) {
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.FileName=$psql
  $info.Arguments="-X -qAt -w -h 127.0.0.1 -p 55432 -U $user -d mindtrace_schema_test -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate"
  $info.UseShellExecute=$false
  $info.CreateNoWindow=$true
  $info.RedirectStandardInput=$true
  $info.RedirectStandardOutput=$true
  $info.RedirectStandardError=$true
  foreach ($key in @($info.EnvironmentVariables.Keys)) {
    if ($key -like 'PG*') { $info.EnvironmentVariables.Remove($key) }
  }
  $info.EnvironmentVariables['PGPASSFILE']=$Passfile
  $info.EnvironmentVariables['PGCONNECT_TIMEOUT']='5'
  $p=[Diagnostics.Process]::Start($info)
  $session=[PSCustomObject]@{Process=$p;ErrorTask=$p.StandardError.ReadToEndAsync();Backend=0;Label=$user}
  $sessions.Add($session)
  Send $session "SET statement_timeout='12s'; SET lock_timeout='10s'; SELECT 'BACKEND:'||pg_backend_pid();"
  $line=Read-Line $session
  if ($line -notmatch '^BACKEND:([0-9]+)$') { throw 'BACKEND_HANDSHAKE_FAILED' }
  $session.Backend=[int]$Matches[1]
  return $session
}
function Send($session, [string]$sql) {
  if ($overall.ElapsedMilliseconds -gt 180000) { throw 'SUITE_DEADLINE_EXCEEDED' }
  if ($session.Process.HasExited) { throw 'PSQL_EXITED_EARLY' }
  $session.Process.StandardInput.WriteLine($sql)
  $session.Process.StandardInput.Flush()
}
function Read-Line($session) {
  $watch=[Diagnostics.Stopwatch]::StartNew()
  do {
    $task=$session.Process.StandardOutput.ReadLineAsync()
    if (-not $task.Wait([int][math]::Max(1,15000-$watch.ElapsedMilliseconds))) { throw 'CLIENT_RESPONSE_TIMEOUT' }
    $line=$task.Result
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
function Context($session, [string]$id) {
  Send $session "BEGIN; SELECT mindtrace.set_local_user('$id'); SELECT 'CONTEXT_READY';"
  Expect $session 'CONTEXT_READY'
}
function Finish($session, [ValidateSet('COMMIT','ROLLBACK')][string]$mode) {
  Send $session "$mode; SELECT 'TRANSACTION_FINISHED';"
  Expect $session 'TRANSACTION_FINISHED'
}
function Denied($session, [string]$command, [string]$marker) {
  $quoted=$command.Replace("'","''")
  $sql='DO $check$ BEGIN BEGIN EXECUTE '''+$quoted+'''; EXCEPTION WHEN insufficient_privilege THEN RETURN; END; RAISE EXCEPTION ''EXPECTED_PERMISSION_DENIAL''; END; $check$; SELECT '''+$marker+''';'
  Send $session $sql
  Expect $session $marker
}
function Wait-Blocked($monitor, $holder, $waiter) {
  $watch=[Diagnostics.Stopwatch]::StartNew()
  do {
    Send $monitor "SELECT CASE WHEN $($holder.Backend)=ANY(pg_blocking_pids($($waiter.Backend))) THEN 'BLOCKED' ELSE 'NOT_BLOCKED' END;"
    $state=Read-Line $monitor
    if ($state -eq 'BLOCKED') { Event 'observed' 'REAL_DATABASE_LOCK_WAIT'; return }
    if ($state -ne 'NOT_BLOCKED') { throw 'LOCK_MONITOR_FAILED' }
    Start-Sleep -Milliseconds 25
  } while ($watch.ElapsedMilliseconds -lt 5000)
  throw 'EXPECTED_LOCK_WAIT_NOT_OBSERVED'
}
function Insert-Entry($session, [string]$owner) {
  Send $session "INSERT INTO mindtrace.journal_entries(app_user_id,entry_id,mood,stress,energy,sleep_hours,sleep_quality,event_tags,note,occurred_at_seconds,occurred_at_nanoseconds,local_date,time_zone) VALUES ('$owner','same-entry',5,5,5,6.5,5,ARRAY['study'],'Synthetic concurrency fixture.',1782259200,1,'2026-06-24','UTC'); SELECT 'ENTRY_INSERTED';"
  Expect $session 'ENTRY_INSERTED'
}

try {
  $admin=Open-Session 'postgres'
  Check $admin "current_database()='mindtrace_schema_test' AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=55432 AND current_setting('server_version_num')::int>=160000 AND current_setting('server_encoding')='UTF8'" 'LOCAL_TARGET_CONFIRMED'
  Check $admin '(SELECT rolsuper FROM pg_roles WHERE rolname=current_user)' 'LOCAL_ADMIN_CONFIRMED'
  Check $admin "(SELECT checksum FROM mindtrace_meta.schema_migrations WHERE version=1)='$((Get-FileHash (Join-Path $root 'db/postgres/migrations/0001_accounts_identity_journal.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant())'" 'SCHEMA_CHECKSUM_CONFIRMED'
  foreach ($table in @('accounts','auth_identities','product_consents','ai_processing_consents','journal_entries')) {
    Check $admin "NOT EXISTS(SELECT FROM mindtrace.$table)" 'EMPTY_FIXTURE_DATABASE'
  }
  Check $admin "(SELECT count(*)=5 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='mindtrace' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relowner=(SELECT oid FROM pg_roles WHERE rolname='mindtrace_owner'))" 'TABLE_OWNER_AND_RLS_CONFIRMED'
  Check $admin "NOT EXISTS(SELECT FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='mindtrace_local_app_test') AND roleid<>(SELECT oid FROM pg_roles WHERE rolname='mindtrace_app')) AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='mindtrace_local_identity_test') AND roleid<>(SELECT oid FROM pg_roles WHERE rolname='mindtrace_identity')) AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member IN(SELECT oid FROM pg_roles WHERE rolname IN('mindtrace_app','mindtrace_identity')))" 'NO_UNREVIEWED_ROLE_MEMBERSHIPS'
  Check $admin "(SELECT count(*)=2 FROM pg_roles WHERE rolname IN ('mindtrace_local_app_test','mindtrace_local_identity_test') AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication) AND pg_has_role('mindtrace_local_app_test','mindtrace_app','USAGE') AND NOT pg_has_role('mindtrace_local_app_test','mindtrace_identity','MEMBER') AND NOT pg_has_role('mindtrace_local_app_test','mindtrace_owner','MEMBER') AND pg_has_role('mindtrace_local_identity_test','mindtrace_identity','USAGE') AND NOT pg_has_role('mindtrace_local_identity_test','mindtrace_app','MEMBER') AND NOT pg_has_role('mindtrace_local_identity_test','mindtrace_owner','MEMBER')" 'LOGIN_ROLE_BOUNDARIES_CONFIRMED'
  $identity=Open-Session 'mindtrace_local_identity_test'
  Send $identity "BEGIN; INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ('$a','en','UTC'),('$b','en','UTC'); INSERT INTO mindtrace.auth_identities(app_user_id,provider,issuer,subject) VALUES ('$a','cloudbase','fictional-$run','a'),('$b','cloudbase','fictional-$run','b'); COMMIT; SELECT 'FIXTURES_CREATED';"
  Expect $identity 'FIXTURES_CREATED'
  $one=Open-Session 'mindtrace_local_app_test'
  $two=Open-Session 'mindtrace_local_app_test'
  Check $one "current_user='mindtrace_local_app_test' AND current_user=session_user" 'ACTUAL_APP_LOGIN'
  Check $one 'mindtrace.current_app_user_id() IS NULL AND NOT EXISTS(SELECT FROM mindtrace.accounts)' 'NO_CONTEXT_DEFAULT_DENY'
  Denied $one "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ('fictional-$run-no-context','en','UTC')" 'NO_CONTEXT_WRITE_DENIED'
  Context $one $a
  Insert-Entry $one $a
  Finish $one 'COMMIT'
  Context $two $b
  Insert-Entry $two $b
  Check $two "NOT EXISTS(SELECT FROM mindtrace.journal_entries WHERE app_user_id='$a') AND NOT EXISTS(SELECT FROM mindtrace.auth_identities WHERE app_user_id='$a')" 'OTHER_OWNER_HIDDEN'
  Send $two "WITH changed AS(UPDATE mindtrace.journal_entries SET mood=9 WHERE app_user_id='$a' RETURNING 1) SELECT CASE WHEN count(*)=0 THEN 'OTHER_OWNER_UPDATE_DENIED' ELSE 'ASSERT_FAILED' END FROM changed;"
  Expect $two 'OTHER_OWNER_UPDATE_DENIED'
  Send $two "WITH removed AS(DELETE FROM mindtrace.journal_entries WHERE app_user_id='$a' RETURNING 1) SELECT CASE WHEN count(*)=0 THEN 'OTHER_OWNER_DELETE_DENIED' ELSE 'ASSERT_FAILED' END FROM removed;"
  Expect $two 'OTHER_OWNER_DELETE_DENIED'
  Check $two "(SELECT count(*)=1 FROM mindtrace.auth_identities)" 'OWN_IDENTITY_READ_ALLOWED_BY_EXISTING_POLICY'
  Denied $two "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ('$raceA','en','UTC')" 'OTHER_OWNER_INSERT_DENIED'
  Denied $two "INSERT INTO mindtrace.auth_identities(app_user_id,provider,issuer,subject) VALUES ('$b','cloudbase','x','x')" 'IDENTITY_INSERT_DENIED'
  Denied $two "UPDATE mindtrace.auth_identities SET app_user_id='$a'" 'IDENTITY_REBIND_DENIED'
  Denied $two 'SET ROLE mindtrace_owner' 'OWNER_ROLE_DENIED'
  Denied $two 'SET ROLE mindtrace_identity' 'IDENTITY_ROLE_DENIED'
  Denied $two 'SET LOCAL row_security=off; SELECT count(*) FROM mindtrace.journal_entries' 'RLS_DISABLE_DOES_NOT_BYPASS'
  Finish $two 'COMMIT'
  $passed.Add('rls_and_real_login_privileges')

  # Reuse the exact same backend across owners and successful/aborted transactions.
  Check $one 'mindtrace.current_app_user_id() IS NULL AND NOT EXISTS(SELECT FROM mindtrace.journal_entries)' 'COMMIT_CONTEXT_CLEARED'
  Context $one $b
  Check $one "(SELECT count(*)=1 AND bool_and(app_user_id='$b') FROM mindtrace.journal_entries)" 'REUSED_CONNECTION_IS_B'
  Finish $one 'ROLLBACK'
  Check $one 'mindtrace.current_app_user_id() IS NULL AND NOT EXISTS(SELECT FROM mindtrace.journal_entries)' 'ROLLBACK_CONTEXT_CLEARED'
  Send $one "BEGIN; SELECT set_config('mindtrace.app_user_id','$a',false); SELECT set_config('mindtrace.context_txid',pg_current_xact_id()::text,false); COMMIT; SELECT 'STALE_CONTEXT_INSTALLED';"
  # set_config returns synthetic IDs; discard exactly those two output lines, never log them.
  $null=Read-Line $one
  $null=Read-Line $one
  Expect $one 'STALE_CONTEXT_INSTALLED'
  Check $one 'mindtrace.current_app_user_id() IS NULL AND NOT EXISTS(SELECT FROM mindtrace.journal_entries)' 'STALE_SESSION_CONTEXT_REJECTED'
  $passed.Add('same_backend_reuse_not_driver_pool')

  Context $one $a
  Send $one "UPDATE mindtrace.journal_entries SET mood=6 WHERE entry_id='same-entry'; SELECT 'A_ROW_LOCKED';"
  Expect $one 'A_ROW_LOCKED'
  Context $two $a
  Send $two "UPDATE mindtrace.journal_entries SET stress=7 WHERE entry_id='same-entry'; SELECT 'B_UPDATED';"
  Wait-Blocked $admin $one $two
  Finish $one 'COMMIT'
  Expect $two 'B_UPDATED'
  Check $two "(SELECT revision=3 AND mood=6 AND stress=7 FROM mindtrace.journal_entries WHERE entry_id='same-entry')" 'REVISION_AND_BOTH_EDITS_PRESERVED'
  Finish $two 'COMMIT'
  $passed.Add('two_connection_revision_race')

  $idOne=Open-Session 'mindtrace_local_identity_test'
  $idTwo=Open-Session 'mindtrace_local_identity_test'
  Send $idOne "BEGIN; INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ('$raceA','en','UTC'); INSERT INTO mindtrace.auth_identities(app_user_id,provider,issuer,subject) VALUES ('$raceA','cloudbase','fictional-$run','race'); SELECT 'IDENTITY_A_LOCKED';"
  Expect $idOne 'IDENTITY_A_LOCKED'
  Send $idTwo "BEGIN; INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ('$raceB','en','UTC'); INSERT INTO mindtrace.auth_identities(app_user_id,provider,issuer,subject) VALUES ('$raceB','cloudbase','fictional-$run','race');"
  Wait-Blocked $admin $idOne $idTwo
  Finish $idOne 'COMMIT'
  if (-not $idTwo.Process.WaitForExit(15000)) { throw 'IDENTITY_CONFLICT_TIMEOUT' }
  if ($idTwo.Process.ExitCode -ne 3 -or $idTwo.ErrorTask.Result -notmatch '\b23505\b') { throw 'EXPECTED_UNIQUE_CONFLICT_NOT_OBSERVED' }
  Event 'observed' 'IDENTITY_CONFLICT' '23505'
  Check $admin "(SELECT count(*)=1 FROM mindtrace.auth_identities WHERE issuer='fictional-$run' AND subject='race') AND NOT EXISTS(SELECT FROM mindtrace.accounts WHERE app_user_id='$raceB')" 'NO_ORPHAN_LOSING_ACCOUNT'
  $passed.Add('two_connection_identity_uniqueness')

  Send $admin "DELETE FROM mindtrace.accounts WHERE app_user_id IN ('$a','$b','$raceA'); SELECT 'FIXTURES_REMOVED';"
  Expect $admin 'FIXTURES_REMOVED'
  foreach ($table in @('accounts','auth_identities','product_consents','ai_processing_consents','journal_entries')) {
    Check $admin "NOT EXISTS(SELECT FROM mindtrace.$table)" 'CLEANUP_CONFIRMED'
  }
  $result.Passed=$true
} catch {
  $result.Error='CONCURRENCY_TEST_FAILED'
  if ($_.Exception.Message -match '^[A-Z_]+$') { $result.Error=$_.Exception.Message }
  Event 'failure' $result.Error
} finally {
  foreach ($session in $sessions) {
    try {
    if (-not $session.Process.HasExited) {
      if ($result.Passed) {
        $session.Process.StandardInput.WriteLine('\q')
        $session.Process.StandardInput.Flush()
      }
      if (-not $result.Passed -or -not $session.Process.WaitForExit(3000)) { $session.Process.Kill(); $session.Process.WaitForExit() }
    }
    $stderr=$session.ErrorTask.Result
    $states=@([regex]::Matches($stderr,'\b(?:23505|23503|23514|42501|55P03|57014|28P01)\b') | ForEach-Object {$_.Value} | Select-Object -Unique)
    Event 'client_exit' $session.Label @{exitCode=$session.Process.ExitCode;sqlStates=$states}
    if ($result.Passed -and $session.Process.ExitCode -ne 0 -and $session -ne $idTwo) { $result.Passed=$false; $result.Error='UNEXPECTED_CLIENT_EXIT' }
    $session.Process.Dispose()
    } catch {
      $result.Passed=$false
      $result.Error='CLIENT_CLEANUP_UNCONFIRMED'
      Event 'failure' 'CLIENT_CLEANUP_UNCONFIRMED'
    }
  }
  $result.Cases=@($passed.ToArray())
  $result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $directory 'result.json') -Encoding UTF8
  Write-Output "Evidence: $directory"
}
if (-not $result.Passed) { throw 'LOCAL_CONCURRENCY_SUITE_FAILED_RETAIN_EVIDENCE' }
