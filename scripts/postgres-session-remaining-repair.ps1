# Closed local test workflow. Importing this file performs no native/database operation.
function Get-MindTraceFailedRemainingRoles($Report) {
  $roles=@('postgres','mindtrace_local_app_test','mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')
  if (-not $Report -or $Report.passed -isnot [bool] -or @($Report.rows).Count -ne 6 -or $Report.failure) { throw 'REMAINING_REPAIR_REPORT_REJECTED' }
  $failed=[Collections.Generic.List[string]]::new()
  for($i=0;$i -lt 6;$i++) {
    $row=$Report.rows[$i]
    if ($row.role -cne $roles[$i]) { throw 'REMAINING_REPAIR_ROLE_ORDER_REJECTED' }
    if ($row.status -ceq 'passed' -and $null -eq $row.sqlState) { continue }
    if ($i -lt 2 -or $row.status -cne 'failed' -or $row.sqlState -cne '28P01') { throw 'REMAINING_REPAIR_NON_PASSWORD_OR_PROTECTED_FAILURE' }
    $failed.Add($roles[$i])
  }
  if ($Report.passed -ne ($failed.Count -eq 0)) { throw 'REMAINING_REPAIR_RESULT_INCONSISTENT' }
  return $failed.ToArray()
}

function Invoke-MindTraceRemainingResetCommand([string]$Bin,
  [ValidateSet('mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')][string]$Login) {
  if ($Bin -cne 'D:\MindTraceLocal\postgres16-test\pgsql\bin') { throw 'FIXED_REPAIR_BINARY_REQUIRED' }
  $arguments=@('-X','-w','-h','127.0.0.1','-p','55432','-U','postgres','-d','mindtrace_schema_test','-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate','--single-transaction')
  # Reuse the reviewed three-migration/empty-nine-table/instance guard and the
  # exact four-role safety SQL. The identifiers below are only from ValidateSet.
  & "$Bin\psql.exe" @arguments -c (Get-MindTraceSessionAppRepairGuardSql) -c (Get-MindTraceRemainingResetSql $Login) -c "SET LOCAL password_encryption='scram-sha-256'" -c "\password $Login" | Out-Host
  return [int]$LASTEXITCODE
}

function Invoke-MindTraceRemainingPasswordRepair($Report, $Result, [string]$Bin,
  [ValidateSet('mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')][string]$Login) {
  if ($Login -cnotin @(Get-MindTraceFailedRemainingRoles $Report) -or
    $env:MINDTRACE_PG_AUTH_TEST_AUTHORIZATION -cne 'LOCAL_AUTH_BEHAVIOR_ONLY' -or
    $env:MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION -cne 'RESET_REMAINING_LOCAL_ONLY' -or
    $env:MINDTRACE_PG_HOST -cne '127.0.0.1' -or $env:MINDTRACE_PG_PORT -cne '55432' -or
    $env:MINDTRACE_PG_DATABASE -cne 'mindtrace_schema_test' -or -not $env:MINDTRACE_PG_TEST_ADMIN_PASSWORD) { throw 'FRESH_REMAINING_28P01_AND_LOCAL_GATES_REQUIRED' }
  if (@([Environment]::GetEnvironmentVariables('Process').Keys | Where-Object { [string]$_ -like 'PG*' }).Count) { throw 'PG_OVERRIDES_REJECTED_BEFORE_REPAIR' }
  $Result['PreparationStage']='confirm_remaining_password_repair'
  $Result['RepairRole']=$Login
  $confirmation=Read-Host ("Type RESET $Login to approve ONLY this failed local role; anything else stops")
  if ($confirmation -cne "RESET $Login") { throw 'REMAINING_REPAIR_DECLINED' }
  try {
    [Environment]::SetEnvironmentVariable('PGPASSWORD',$env:MINDTRACE_PG_TEST_ADMIN_PASSWORD,'Process')
    [Environment]::SetEnvironmentVariable('PGCONNECT_TIMEOUT','3','Process')
    $Result['PreparationStage']='guarded_remaining_password_reset'
    $exitCode=Invoke-MindTraceRemainingResetCommand -Bin $Bin -Login $Login
    if ($exitCode -isnot [int] -or $exitCode -ne 0) { throw 'REMAINING_PASSWORD_RESET_FAILED' }
    $Result['RemainingPasswordsReset']=@($Result['RemainingPasswordsReset']) + $Login
  } finally {
    [Environment]::SetEnvironmentVariable('PGPASSWORD',$null,'Process')
    [Environment]::SetEnvironmentVariable('PGCONNECT_TIMEOUT',$null,'Process')
  }
  $mapping=Get-MindTraceAuthPasswordRoles
  $keys=@($mapping.Keys | Where-Object { $mapping[$_] -ceq $Login })
  if ($keys.Count -ne 1) { throw 'REMAINING_PASSWORD_MAPPING_REJECTED' }
  Write-Host 'Re-enter the NEW password for immediate verification. Reusing a password is allowed ONLY for these isolated local test roles.'
  $secure=Read-Host ("NEW password for $Login") -AsSecureString
  $ptr=[IntPtr]::Zero
  try {
    $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $value=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if (-not $value) { throw 'EMPTY_PASSWORD_REJECTED' }
    [Environment]::SetEnvironmentVariable($keys[0],$value,'Process')
  } finally {
    $value=$null
    if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    $secure.Dispose()
  }
}
