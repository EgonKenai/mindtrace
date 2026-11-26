param([switch]$AuthorizeLocalDatabase, [switch]$InspectFeedbackStorage, [switch]$InspectFeedbackState, [switch]$InspectFeedbackKeys, [switch]$ChinaEmailFlow, [switch]$ChinaBrowser, [switch]$FeedbackBrowser, [switch]$ApplyFeedbackMigration, [switch]$RepairFailedAppPassword, [switch]$RepairFailedRemainingPasswords, [switch]$InitializeTestPasswords, [switch]$VerifyCredentialsOnly, [ValidatePattern('^[a-f0-9]{32}$')][string]$CredentialReviewRun, [ValidatePattern('^[a-f0-9]{32}$')][string]$FeedbackInspectionRun, [ValidatePattern('^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$')][string]$FeedbackFixtureRun)
$ErrorActionPreference='Stop'
[Environment]::SetEnvironmentVariable('MINDTRACE_PG_FEEDBACK_AUTHORIZATION',$null,'Process')
if (-not $AuthorizeLocalDatabase) { throw 'LOCAL_SESSION_AUTHORIZATION_REQUIRED' }
if($InspectFeedbackKeys){$InspectFeedbackState=$true}
if($InspectFeedbackState){
  if(-not $FeedbackFixtureRun){throw 'FEEDBACK_FIXTURE_EVIDENCE_REQUIRED'}
  $InspectFeedbackStorage=$true
}
if ($InspectFeedbackStorage) {
  if ($ChinaBrowser -or $ChinaEmailFlow -or $FeedbackBrowser -or $ApplyFeedbackMigration -or $InitializeTestPasswords -or $RepairFailedAppPassword -or $RepairFailedRemainingPasswords -or $CredentialReviewRun) { throw 'READ_ONLY_INSPECTION_MUST_BE_EXCLUSIVE' }
  $VerifyCredentialsOnly=$true
}
if ($ApplyFeedbackMigration -and -not $FeedbackBrowser) { throw 'FEEDBACK_MODE_REQUIRED' }
if ($ApplyFeedbackMigration -and -not $FeedbackInspectionRun) { throw 'SUCCESSFUL_READONLY_INSPECTION_REQUIRED_FIRST' }
if ($FeedbackBrowser) {
  if ($InitializeTestPasswords -or $RepairFailedAppPassword -or $RepairFailedRemainingPasswords -or $VerifyCredentialsOnly -or $ChinaEmailFlow) { throw 'FEEDBACK_NO_PASSWORD_MUTATION_OR_OTHER_MODE' }
  $ChinaBrowser=$true
}
if ($VerifyCredentialsOnly -and ($ChinaBrowser -or $ChinaEmailFlow -or $InitializeTestPasswords -or $RepairFailedAppPassword -or $RepairFailedRemainingPasswords)) { throw 'READ_ONLY_MODE_MUST_BE_EXCLUSIVE' }
if ($InitializeTestPasswords -and -not $CredentialReviewRun) { throw 'VERIFY_UNKNOWN_CREDENTIAL_STATE_FIRST' }
if ($ChinaBrowser -and $ChinaEmailFlow) { throw 'SELECT_ONE_LOCAL_SUITE' }
if ($RepairFailedAppPassword -and $RepairFailedRemainingPasswords) { throw 'SELECT_ONE_PASSWORD_REPAIR_SCOPE' }
if ($InitializeTestPasswords -and ($RepairFailedAppPassword -or $RepairFailedRemainingPasswords)) { throw 'SELECT_ONE_PASSWORD_INITIALIZATION_MODE' }
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($root -ne 'D:\Projects\AI-Mood-Journal') { throw 'FIXED_REPOSITORY_REQUIRED' }
Set-Location -LiteralPath $root
. (Join-Path $PSScriptRoot 'postgres-auth-launch-config.ps1')
. (Join-Path $PSScriptRoot 'postgres-session-app-repair.ps1')
. (Join-Path $PSScriptRoot 'postgres-session-remaining-repair.ps1')
. (Join-Path $PSScriptRoot 'postgres-shared-test-password.ps1')
$base='D:\MindTraceLocal\postgres16-test'
$data=Join-Path $base 'data'
$bin=Join-Path $base 'pgsql\bin'
$run=[Guid]::NewGuid().ToString('N')
# Reuse the existing login-only verifier's evidence directory convention.
$dir=Join-Path $root ".tmp\postgres-auth-launch-$run"
$result=[ordered]@{Phase='session_repository';Started=$false;TestsExecuted=0;TestExitCode=$null;Stopped=$false;Failure=$null}
if ($ChinaEmailFlow) { $result.Phase='china_email_auth' }
if ($ChinaBrowser) { $result.Phase='china_https_browser' }
$started=$false
$passwords=Get-MindTraceAuthPasswordRoles
function Save-LocalStage([string]$Stage) {
  $result['PreparationStage']=$Stage
  if(Test-Path -LiteralPath $dir -PathType Container){
    $result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dir 'lifecycle.json') -Encoding UTF8
    [ordered]@{stage=$Stage;phase=$result['AcceptancePhase']} | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $dir 'events.jsonl') -Encoding UTF8
  }
}
try {
  foreach ($name in @([Environment]::GetEnvironmentVariables('Process').Keys)) {
    if ([string]$name -like 'PG*') { [Environment]::SetEnvironmentVariable([string]$name,$null,'Process') }
  }
  foreach ($path in @($base,$data,$bin)) {
    if (-not(Test-Path -LiteralPath $path -PathType Container) -or ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'FIXED_PATH_MISSING_OR_LINKED' }
  }
  if ((Get-Content -LiteralPath (Join-Path $data 'PG_VERSION') -Raw).Trim() -ne '16') { throw 'PG16_CLUSTER_REQUIRED' }
  if ((Test-Path -LiteralPath (Join-Path $data 'postmaster.pid')) -or @(Get-NetTCPConnection -LocalPort 55432 -State Listen -ErrorAction SilentlyContinue).Count) { throw 'INSTANCE_OR_PORT_CONFLICT' }
  $hashes=@{
    '0001_accounts_identity_journal.up.sql'='18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d'
    '0002_auth_storage.up.sql'='16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693'
    '0003_session_repository.up.sql'='05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa'
  }
  foreach ($file in $hashes.Keys) {
    if ((Get-FileHash -LiteralPath (Join-Path $root "db\postgres\migrations\$file") -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hashes[$file]) { throw 'REVIEWED_MIGRATION_HASH_MISMATCH' }
  }
  $original=Join-Path $root '.tmp\postgres-auth-launch-cb4af76bd2824feb8d9e495e5d2f6d65\lifecycle.json'
  if (-not(Test-Path -LiteralPath $original -PathType Leaf) -or ((Get-Item -LiteralPath $original).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'ORIGINAL_ROLE_PROVENANCE_REQUIRED' }
  $manifest=Get-Content -LiteralPath $original -Raw | ConvertFrom-Json
  $expected=@('mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')
  if ($manifest.Stopped -ne $true -or @($manifest.CreatedRoles).Count -ne 3 -or @(Compare-Object @($manifest.CreatedRoles | Sort-Object) @($expected | Sort-Object)).Count) { throw 'ROLE_PROVENANCE_NOT_PROVEN' }
  if (-not(Get-Command pnpm -ErrorAction SilentlyContinue) -or -not(Get-Command node -ErrorAction SilentlyContinue)) { throw 'EXISTING_NODE_AND_PNPM_REQUIRED' }
  if (Test-Path -LiteralPath (Join-Path $root '.tmp')) {
    if ((Get-Item -LiteralPath (Join-Path $root '.tmp')).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'EVIDENCE_DIRECTORY_LINKED' }
  }
  New-Item -ItemType Directory -Path $dir | Out-Null
  $result['AcceptancePhase']='A_credentials'
  $result['CredentialsOnly']=[bool]$VerifyCredentialsOnly
  if($InspectFeedbackStorage){$result['ReadOnlyInspection']=$true;$result['CredentialScope']='postgres_only'}
  Save-LocalStage 'local_environment_precheck_complete'
  if ($ApplyFeedbackMigration) {
    $review=Join-Path $root ".tmp\postgres-auth-launch-$FeedbackInspectionRun"
    foreach($path in @($review,(Join-Path $review 'feedback-inspection.json'),(Join-Path $review 'lifecycle.json'))){
      if(-not(Test-Path -LiteralPath $path) -or ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'FEEDBACK_INSPECTION_MISSING_OR_LINKED'}
    }
    $inspection=Get-Content -LiteralPath (Join-Path $review 'feedback-inspection.json') -Raw | ConvertFrom-Json
    $inspectionLifecycle=Get-Content -LiteralPath (Join-Path $review 'lifecycle.json') -Raw | ConvertFrom-Json
    $currentHash=(Get-FileHash -LiteralPath (Join-Path $root 'db/postgres/migrations/0004_entry_feedback.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
    if($inspection.mode -cne 'readonly' -or $inspection.passed -ne $true -or $inspection.status -cne 'complete_rollback_confirmed' -or $inspection.reviewedUpHash -cne $currentHash){throw 'SUCCESSFUL_READONLY_INSPECTION_REQUIRED_FIRST'}
    if($inspectionLifecycle.Stopped -ne $true -or $inspectionLifecycle.ReadOnlyInspection -ne $true -or $inspectionLifecycle.ReadOnlyInspectionExitCode -ne 0 -or $inspectionLifecycle.TestsExecuted -ne 0 -or $inspectionLifecycle.Failure){throw 'SUCCESSFUL_READONLY_INSPECTION_REQUIRED_FIRST'}
  }
  if ($InitializeTestPasswords) {
    $review=Join-Path $root ".tmp\postgres-auth-launch-$CredentialReviewRun"
    foreach($path in @($review,(Join-Path $review 'lifecycle.json'),(Join-Path $review 'login-verification.json'))){
      if(-not(Test-Path -LiteralPath $path) -or ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'CREDENTIAL_REVIEW_MISSING_OR_LINKED'}
    }
    $reviewState=Get-Content -LiteralPath (Join-Path $review 'lifecycle.json') -Raw | ConvertFrom-Json
    $reviewLogins=Get-Content -LiteralPath (Join-Path $review 'login-verification.json') -Raw | ConvertFrom-Json
    if($reviewState.CredentialsOnly -ne $true -or $reviewState.Stopped -ne $true -or $reviewLogins.rows.Count -ne 6){throw 'READ_ONLY_CREDENTIAL_REVIEW_REQUIRED'}
    $i=0;foreach($role in $passwords.Values){
      $r=$reviewLogins.rows[$i]
      if($r.role -cne $role -or ($i -eq 0 -and ($r.status -cne 'passed' -or $null -ne $r.sqlState)) -or ($i -gt 0 -and ($r.status -cne 'failed' -or $r.sqlState -cne '28P01'))){throw 'INITIALIZE_ONLY_FIVE_CONFIRMED_FAILURES'}
      $i++
    }
  }
  if ($ChinaBrowser) {
    Write-Host 'Verifying isolated compiled page/API and loopback HTTPS BEFORE database startup.'
    & node (Join-Path $root 'scripts\run-china-browser.cjs') --probe
    if ($LASTEXITCODE -ne 0) { throw 'COMPILED_HTTPS_RUNTIME_PROBE_FAILED' }
  }
  if ($InspectFeedbackStorage) {
    Write-Host 'Read-only inspection: enter ONLY the existing postgres password. No migration, password reset or browser tests.'
  } elseif ($InitializeTestPasswords) {
    Write-Host 'Enter ONLY the existing postgres password. Then approve a shared NEW password for the five test logins. postgres will not be reset.'
  } elseif ($RepairFailedRemainingPasswords) {
    Write-Host 'Enter existing passwords. postgres and app will NEVER be reset in this mode. Only remaining roles with fresh 28P01 can request individual confirmation.'
  } elseif ($RepairFailedAppPassword) {
    Write-Host 'Enter six existing passwords. Only a freshly failed app login (28P01) can offer a separately confirmed reset.'
  } else {
    Write-Host 'Enter the six EXISTING local test passwords. No password will be changed, logged or saved.'
  }
  foreach ($key in $passwords.Keys) {
    if ($InspectFeedbackStorage -and $key -ne 'MINDTRACE_PG_TEST_ADMIN_PASSWORD') { continue }
    if ($InitializeTestPasswords -and $key -ne 'MINDTRACE_PG_TEST_ADMIN_PASSWORD') { continue }
    $secure=Read-Host ("Password for " + $passwords[$key]) -AsSecureString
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
  & "$bin\pg_ctl.exe" start -D $data -l (Join-Path $base "session-local-$run.log") -o '-h 127.0.0.1 -p 55432 -c log_statement=none -c log_min_error_statement=panic -c log_parameter_max_length=0 -c log_parameter_max_length_on_error=0' -w -t 20
  $startCode=$LASTEXITCODE
  $started=Test-Path -LiteralPath (Join-Path $data 'postmaster.pid')
  $result.Started=$started
  if ($startCode -ne 0 -or -not $started) { throw 'LOCAL_START_FAILED' }
  $env:MINDTRACE_PG_AUTH_TEST_AUTHORIZATION='LOCAL_AUTH_BEHAVIOR_ONLY'
  $env:MINDTRACE_PG_HOST='127.0.0.1'
  $env:MINDTRACE_PG_PORT='55432'
  $env:MINDTRACE_PG_DATABASE='mindtrace_schema_test'
  if ($InitializeTestPasswords) {
    Save-LocalStage 'shared_password_begin'
    Read-MindTraceSharedTestPassword -Checkpoint { param($s) Save-LocalStage $s }
    try {
      $env:MINDTRACE_PG_INITIALIZE_AUTHORIZATION='INITIALIZE_FIVE_LOCAL_TESTS'
      Save-LocalStage 'initialization_subprocess_dispatch'
      [ordered]@{passed=$false;state='dispatch_pending';rolesChanged=$null} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir 'initialization-dispatch.json') -Encoding UTF8
      & node (Join-Path $root 'scripts\initialize-postgres-test-passwords.mjs') $run
      $result['CredentialInitializationExitCode']=$LASTEXITCODE
      Save-LocalStage 'initialization_subprocess_returned'
      $initFile=Join-Path $dir 'credential-initialization.json'
      $init=$null
      if(Test-Path -LiteralPath $initFile -PathType Leaf){$init=Get-Content -LiteralPath $initFile -Raw | ConvertFrom-Json}
      $outcome=Get-MindTraceInitializationOutcome $result['CredentialInitializationExitCode'] $init
      if(-not $outcome.passed){throw $outcome.category}
      $result['InitializationState']=$init.state
      if($init.passed -ne $true -or $init.state -cne 'committed'){throw 'INITIALIZATION_NOT_CONFIRMED_VERIFY_ONLY_NEXT'}
      if ($LASTEXITCODE -ne 0) { throw 'CREDENTIAL_INITIALIZATION_FAILED_STOP_NO_RETRY' }
    } finally { [Environment]::SetEnvironmentVariable('MINDTRACE_PG_INITIALIZE_AUTHORIZATION',$null,'Process') }
  }
  Save-LocalStage 'individual_login_verification'
  if ($InspectFeedbackStorage) {
    Save-LocalStage 'feedback_readonly_inspection'
    $env:MINDTRACE_PG_FEEDBACK_AUTHORIZATION='LOCAL_FEEDBACK_ONLY'
    if($InspectFeedbackKeys){
      & node (Join-Path $root 'scripts\postgres-feedback-migration.cjs') $run inspect-keys $FeedbackFixtureRun
    }elseif($InspectFeedbackState){
      & node (Join-Path $root 'scripts\postgres-feedback-migration.cjs') $run inspect-state $FeedbackFixtureRun
    }else{
      & node (Join-Path $root 'scripts\postgres-feedback-migration.cjs') $run inspect
    }
    $loginCode=$LASTEXITCODE
    $result['ReadOnlyInspectionExitCode']=$loginCode
    if($loginCode -ne 0){throw 'FEEDBACK_INSPECTION_REVIEW_REQUIRED'}
  } elseif ($VerifyCredentialsOnly) {
    & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --diagnose-all-tests
    $loginCode=$LASTEXITCODE
  } elseif ($RepairFailedAppPassword -or $RepairFailedRemainingPasswords) {
    & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --diagnose-remaining
    $initialCode=$LASTEXITCODE
    $result['InitialLoginExitCode']=$initialCode
    $diagnosis=Join-Path $dir 'login-diagnosis.json'
    $report=Get-Content -LiteralPath $diagnosis -Raw | ConvertFrom-Json
    if ($RepairFailedRemainingPasswords) {
      $failedRoles=@(Get-MindTraceFailedRemainingRoles $report)
      $result['RemainingPasswordsReset']=@()
      $result['RemainingPasswordsVerified']=@()
      if ($failedRoles.Count) {
        Copy-Item -LiteralPath $diagnosis -Destination (Join-Path $dir 'login-before-remaining-repair.json') -ErrorAction Stop
        try {
          $env:MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION='RESET_REMAINING_LOCAL_ONLY'
          foreach ($role in $failedRoles) {
            Invoke-MindTraceRemainingPasswordRepair -Report $report -Result $result -Bin $bin -Login $role
            $result['PreparationStage']='immediate_remaining_login_verification'
            & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --check-remaining $role
            if ($LASTEXITCODE -ne 0) { throw 'REMAINING_PASSWORD_VERIFICATION_FAILED_STOP_NO_RETRY' }
            $result['RemainingPasswordsVerified'] += $role
          }
        } finally { [Environment]::SetEnvironmentVariable('MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION',$null,'Process') }
        & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --diagnose-remaining
        $initialCode=$LASTEXITCODE
      }
    }
    if ($RepairFailedAppPassword -and $initialCode -ne 0 -and (Test-MindTraceSessionAppRepairEvidence $report)) {
      Copy-Item -LiteralPath $diagnosis -Destination (Join-Path $dir 'login-before-app-repair.json') -ErrorAction Stop
      Invoke-MindTraceSessionAppRepair -Report $report -Result $result -Bin $bin
      try {
        $result['PreparationStage']='immediate_app_login_verification'
        $env:MINDTRACE_PG_APP_RESET_AUTHORIZATION='RESET_LOCAL_APP_ONLY'
        & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --app-only
        $result['AppPasswordVerificationExitCode']=$LASTEXITCODE
        if ($LASTEXITCODE -ne 0) { throw 'APP_PASSWORD_VERIFICATION_FAILED_STOP_NO_RETRY' }
      } finally { [Environment]::SetEnvironmentVariable('MINDTRACE_PG_APP_RESET_AUTHORIZATION',$null,'Process') }
      & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run --diagnose-remaining
      $initialCode=$LASTEXITCODE
    }
    Copy-Item -LiteralPath $diagnosis -Destination (Join-Path $dir 'login-verification.json') -ErrorAction Stop
    $loginCode=$initialCode
  } else {
    & node (Join-Path $root 'scripts\postgres-auth-login-check.mjs') $run
    $loginCode=$LASTEXITCODE
  }
  $result['LoginExitCode']=$loginCode
  if ($loginCode -ne 0) { throw 'LOGIN_VERIFICATION_FAILED_NO_RETRY_OR_RESET' }
  $result['CredentialsVerified']=$true
  if ($FeedbackBrowser) {
    Save-LocalStage 'feedback_migration_preflight'
    if ($ApplyFeedbackMigration) {
      $confirmation=Read-Host 'Type APPLY 0004 to authorize at most one local migration; anything else stops'
      if ($confirmation -cne 'APPLY 0004') { throw 'FEEDBACK_MIGRATION_DECLINED' }
    }
    $env:MINDTRACE_PG_FEEDBACK_AUTHORIZATION='LOCAL_FEEDBACK_ONLY'
    & node (Join-Path $root 'scripts\postgres-feedback-migration.cjs') $run $(if($ApplyFeedbackMigration){'apply'}else{'verify'})
    $result['FeedbackMigrationExitCode']=$LASTEXITCODE
    if ($LASTEXITCODE -ne 0) { throw 'FEEDBACK_MIGRATION_STOP_REVIEW_EVIDENCE' }
  }
  if (-not $VerifyCredentialsOnly) {
  $result['AcceptancePhase']='B_preflight_then_C_browser'
  Save-LocalStage 'guarded_database_preflight_required_before_browser_cases'
  $env:MINDTRACE_PG_SESSION_AUTHORIZATION='LOCAL_SESSION_ONLY'
  $result['PreparationStage']='all_logins_passed_start_suite'
  $result.TestsExecuted=1
  if ($ChinaBrowser) {
    $env:MINDTRACE_PG_CHINA_BROWSER_AUTHORIZATION='LOCAL_BROWSER_ONLY'
    & node (Join-Path $root 'scripts\run-china-browser.cjs')
  } elseif ($ChinaEmailFlow) {
    $env:MINDTRACE_PG_CHINA_AUTH_AUTHORIZATION='LOCAL_CHINA_AUTH_ONLY'
    & pnpm exec vitest run --config vitest.postgres-china-auth.config.ts
  } else {
    & pnpm exec vitest run --config vitest.postgres-session.config.ts
  }
  $result.TestExitCode=$LASTEXITCODE
  if ($LASTEXITCODE -ne 0) { throw 'SESSION_SUITE_FAILED_REVIEW_EVIDENCE' }
  }
} catch {
  # Only fixed labels emitted here, not native exception/SQL/credential text.
  $result.Failure='LOCAL_SESSION_BATCH_STOPPED_REVIEW_EVIDENCE'
  $result['FailureStage']=$result['PreparationStage']
  $allowed=@('LOCAL_APP_REPAIR_DECLINED','LOCAL_APP_REPAIR_CANCELLED','LOCAL_APP_PASSWORD_RESET_FAILED','SHARED_PASSWORD_INITIALIZATION_DECLINED','SHARED_PASSWORD_MISMATCH','SHARED_PASSWORD_FORMAT_REJECTED','ADMIN_PASSWORD_REUSE_REJECTED','INITIALIZATION_RESULT_MISSING_UNKNOWN_STATE','INITIALIZATION_NOT_CONFIRMED_VERIFY_ONLY_NEXT','CREDENTIAL_INITIALIZATION_FAILED_STOP_NO_RETRY','LOGIN_VERIFICATION_FAILED_NO_RETRY_OR_RESET','INITIALIZE_ONLY_FIVE_CONFIRMED_FAILURES')
  $result['ErrorCategory']=$(if($_.Exception.Message -cin $allowed){$_.Exception.Message}else{'LOCAL_TOOL_EXCEPTION'})
  if ($_.Exception.Message -cin @('FEEDBACK_MIGRATION_DECLINED','FEEDBACK_MIGRATION_STOP_REVIEW_EVIDENCE')) { $result['ErrorCategory']=$_.Exception.Message }
  if ($_.Exception.Message -cin @('FEEDBACK_INSPECTION_REVIEW_REQUIRED','SUCCESSFUL_READONLY_INSPECTION_REQUIRED_FIRST','FEEDBACK_INSPECTION_MISSING_OR_LINKED')) { $result['ErrorCategory']=$_.Exception.Message }
  if ($_.Exception.Message -ceq 'SESSION_SUITE_FAILED_REVIEW_EVIDENCE') { $result['ErrorCategory']='SESSION_SUITE_FAILED_REVIEW_EVIDENCE' }
  Write-Host ("Safe failure stage: " + $result['FailureStage'] + "; category: " + $result['ErrorCategory'])
  Write-Host $result.Failure
} finally {
  if ($started) {
    & "$bin\pg_ctl.exe" stop -D $data -m fast -w -t 20
    $stopCode=$LASTEXITCODE
    $result.Stopped=($stopCode -eq 0 -and -not(Test-Path -LiteralPath (Join-Path $data 'postmaster.pid')) -and -not @(Get-NetTCPConnection -LocalPort 55432 -State Listen -ErrorAction SilentlyContinue).Count)
  }
  foreach ($key in $passwords.Keys) { [Environment]::SetEnvironmentVariable($key,$null,'Process') }
  [Environment]::SetEnvironmentVariable('MINDTRACE_PG_INITIALIZE_AUTHORIZATION',$null,'Process')
  foreach ($key in @('MINDTRACE_PG_FEEDBACK_AUTHORIZATION','MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION','MINDTRACE_PG_APP_RESET_AUTHORIZATION','PGPASSWORD','PGCONNECT_TIMEOUT','MINDTRACE_PG_AUTH_TEST_AUTHORIZATION','MINDTRACE_PG_SESSION_AUTHORIZATION','MINDTRACE_PG_CHINA_AUTH_AUTHORIZATION','MINDTRACE_PG_CHINA_BROWSER_AUTHORIZATION','MINDTRACE_PG_HOST','MINDTRACE_PG_PORT','MINDTRACE_PG_DATABASE')) { [Environment]::SetEnvironmentVariable($key,$null,'Process') }
  if (Test-Path -LiteralPath $dir -PathType Container) { $result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dir 'lifecycle.json') -Encoding UTF8 }
  Write-Host "Database stopped: $($result.Stopped)"
  Write-Host "Safe evidence: $dir"
}
if ($result.Failure -or -not $result.Stopped) { exit 1 }
exit 0
