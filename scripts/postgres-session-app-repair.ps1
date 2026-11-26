param([switch]$TestConfirmationOnly)

# Local test helper only. Dot-sourcing does not connect or read credentials.
function Confirm-MindTraceSessionAppRepair {
  Write-Host 'Only the local mindtrace_local_app_test password may change. postgres and the other four logins will NOT be reset.'
  try {
    $confirmation=Read-Host 'Type RESET to approve this app-only repair; anything else stops'
  } catch [System.Management.Automation.PipelineStoppedException] {
    throw 'LOCAL_APP_REPAIR_CANCELLED'
  } catch [System.OperationCanceledException] {
    throw 'LOCAL_APP_REPAIR_CANCELLED'
  }
  if ($confirmation -cne 'RESET') { throw 'LOCAL_APP_REPAIR_DECLINED' }
}

function Test-MindTraceSessionAppRepairEvidence($Report) {
  $expected=@('postgres','mindtrace_local_app_test','mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')
  if (-not $Report -or $Report.passed -isnot [bool] -or $Report.passed -ne $false -or @($Report.rows).Count -ne 6 -or $Report.failure) { return $false }
  for ($i=0;$i -lt 6;$i++) {
    if ($Report.rows[$i].role -cne $expected[$i]) { return $false }
  }
  if ($Report.rows[0].status -cne 'passed' -or $null -ne $Report.rows[0].sqlState -or $Report.rows[1].status -cne 'failed' -or $Report.rows[1].sqlState -cne '28P01') { return $false }
  for ($i=2;$i -lt 6;$i++) {
    if ($Report.rows[$i].status -cne 'not_attempted' -or $null -ne $Report.rows[$i].sqlState) { return $false }
  }
  return $true
}

function Get-MindTraceSessionAppRepairGuardSql {
  return @'
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='10s';
SET LOCAL idle_in_transaction_session_timeout='5min';
SET LOCAL search_path=pg_catalog;
DO $guard$
DECLARE role_oid oid; group_oid oid; memberships text[];
BEGIN
 IF current_user<>'postgres' OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR current_database()<>'mindtrace_schema_test' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
 OR inet_server_port()<>55432 OR current_setting('server_version_num')::int<>160016
 OR current_setting('data_directory')<>'D:/MindTraceLocal/postgres16-test/data'
 OR current_setting('listen_addresses')<>'127.0.0.1'
 OR NOT pg_try_advisory_xact_lock(682104004) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='LOCAL_APP_REPAIR_TARGET_REJECTED';
 END IF;
 IF (SELECT count(*) FROM mindtrace_meta.schema_migrations)<>3
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=1 AND checksum='18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d')
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=2 AND checksum='16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693')
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=3 AND checksum='05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa')
 OR EXISTS(SELECT FROM mindtrace.accounts) OR EXISTS(SELECT FROM mindtrace.auth_identities)
 OR EXISTS(SELECT FROM mindtrace.product_consents) OR EXISTS(SELECT FROM mindtrace.ai_processing_consents)
 OR EXISTS(SELECT FROM mindtrace.journal_entries) OR EXISTS(SELECT FROM mindtrace_auth.sessions)
 OR EXISTS(SELECT FROM mindtrace_auth.session_credentials) OR EXISTS(SELECT FROM mindtrace_auth.verification_challenges)
 OR EXISTS(SELECT FROM mindtrace_auth.rate_limit_buckets) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='LOCAL_APP_REPAIR_NOT_EMPTY_OR_VERSION_MISMATCH';
 END IF;
 SELECT oid INTO role_oid FROM pg_roles WHERE rolname='mindtrace_local_app_test' AND rolcanlogin
   AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication);
 SELECT oid INTO group_oid FROM pg_roles WHERE rolname='mindtrace_app' AND NOT rolcanlogin
   AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication);
 IF role_oid IS NULL OR group_oid IS NULL THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='LOCAL_APP_REPAIR_ROLE_REJECTED';
 END IF;
 SELECT coalesce(array_agg(r.rolname::text ORDER BY r.rolname),ARRAY[]::text[]) INTO memberships
 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE m.member=role_oid;
 IF memberships IS DISTINCT FROM ARRAY['mindtrace_app']::text[]
 OR EXISTS(SELECT FROM pg_auth_members WHERE member=group_oid)
 OR EXISTS(SELECT FROM pg_class WHERE relowner=role_oid)
 OR EXISTS(SELECT FROM pg_namespace WHERE nspowner=role_oid)
 OR EXISTS(SELECT FROM pg_proc WHERE proowner=role_oid)
 OR EXISTS(SELECT FROM pg_database WHERE datdba=role_oid)
 OR EXISTS(SELECT FROM pg_stat_activity WHERE usename='mindtrace_local_app_test' AND datname IS DISTINCT FROM 'mindtrace_schema_test')
 OR EXISTS(SELECT FROM pg_shdepend WHERE refclassid='pg_authid'::regclass AND refobjid IN (role_oid,group_oid)
   AND dbid<>0 AND dbid<>(SELECT oid FROM pg_database WHERE datname='mindtrace_schema_test'))
 OR NOT EXISTS(SELECT FROM pg_hba_file_rules WHERE type LIKE 'host%')
 OR EXISTS(SELECT FROM pg_hba_file_rules WHERE error IS NOT NULL OR (type LIKE 'host%' AND auth_method NOT IN ('scram-sha-256','reject'))) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='LOCAL_APP_REPAIR_SCOPE_OR_POLICY_REJECTED';
 END IF;
END;
$guard$;
'@
}

function Invoke-MindTraceSessionAppResetCommand([string]$Bin) {
  if ($Bin -cne 'D:\MindTraceLocal\postgres16-test\pgsql\bin') { throw 'FIXED_REPAIR_BINARY_REQUIRED' }
  $arguments=@('-X','-w','-h','127.0.0.1','-p','55432','-U','postgres','-d','mindtrace_schema_test','-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate','--single-transaction')
  # The same transaction performs safety checks before psql's hidden password prompts.
  # No password or verifier is constructed by PowerShell or passed as an argument.
  & "$Bin\psql.exe" @arguments -c (Get-MindTraceSessionAppRepairGuardSql) -c "SET LOCAL password_encryption='scram-sha-256'" -c '\password mindtrace_local_app_test' | Out-Host
  return [int]$LASTEXITCODE
}

function Invoke-MindTraceSessionAppRepair($Report, $Result, [string]$Bin) {
  if (-not (Test-MindTraceSessionAppRepairEvidence $Report) -or
    $env:MINDTRACE_PG_AUTH_TEST_AUTHORIZATION -cne 'LOCAL_AUTH_BEHAVIOR_ONLY' -or
    $env:MINDTRACE_PG_HOST -cne '127.0.0.1' -or $env:MINDTRACE_PG_PORT -cne '55432' -or
    $env:MINDTRACE_PG_DATABASE -cne 'mindtrace_schema_test' -or
    -not $env:MINDTRACE_PG_TEST_ADMIN_PASSWORD) { throw 'FRESH_APP_28P01_AND_LOCAL_GATES_REQUIRED' }
  if (@([Environment]::GetEnvironmentVariables('Process').Keys | Where-Object { [string]$_ -like 'PG*' }).Count) { throw 'PG_OVERRIDES_REJECTED_BEFORE_REPAIR' }
  $Result['PreparationStage']='confirm_app_password_repair'
  Confirm-MindTraceSessionAppRepair
  $Result['AppResetConfirmed']=$true
  try {
    [Environment]::SetEnvironmentVariable('PGPASSWORD',$env:MINDTRACE_PG_TEST_ADMIN_PASSWORD,'Process')
    [Environment]::SetEnvironmentVariable('PGCONNECT_TIMEOUT','3','Process')
    $Result['PreparationStage']='guarded_app_password_reset'
    $resetCode=Invoke-MindTraceSessionAppResetCommand $Bin
    $Result['AppPasswordResetExitCode']=$resetCode
    if ($resetCode -isnot [int] -or $resetCode -ne 0) { throw 'LOCAL_APP_PASSWORD_RESET_FAILED' }
    $Result['AppPasswordResetCompleted']=$true
  } finally {
    [Environment]::SetEnvironmentVariable('PGPASSWORD',$null,'Process')
    [Environment]::SetEnvironmentVariable('PGCONNECT_TIMEOUT',$null,'Process')
  }
  Write-Host 'Re-enter the NEW app password for immediate login verification. This value remains only in this process.'
  $Result['PreparationStage']='new_app_password_input'
  $secure=Read-Host 'NEW password for mindtrace_local_app_test' -AsSecureString
  $ptr=[IntPtr]::Zero
  try {
    $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $value=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if (-not $value) { throw 'EMPTY_PASSWORD_REJECTED' }
    [Environment]::SetEnvironmentVariable('MINDTRACE_PG_APP_PASSWORD',$value,'Process')
  } finally {
    $value=$null
    if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    $secure.Dispose()
  }
}

if ($TestConfirmationOnly) {
  Write-Host 'OFFLINE confirmation test: no database, password input or reset will be performed.'
  try {
    Confirm-MindTraceSessionAppRepair
    Write-Host 'APP_REPAIR_CONFIRMATION_PASSED_NO_DATABASE'
  } catch {
    if ($_.Exception.Message -cnotin @('LOCAL_APP_REPAIR_DECLINED','LOCAL_APP_REPAIR_CANCELLED')) { throw }
    Write-Host $_.Exception.Message
    exit 1
  }
}
