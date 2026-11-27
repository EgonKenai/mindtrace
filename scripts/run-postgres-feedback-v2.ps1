param([switch]$AuthorizeLocalFeedbackV2,[switch]$Initialize,[switch]$Reuse,[switch]$Resume,[switch]$UpgradeTo0006,[switch]$UpgradeTo0007,[switch]$Verify0007,[switch]$UpgradeTo0008,[switch]$Verify0008,[switch]$UpgradeTo0009,[switch]$Verify0009,[switch]$IncludeDeletion,[switch]$IncludeExport,[string]$InspectionRun)
$ErrorActionPreference='Stop'
if(-not $AuthorizeLocalFeedbackV2 -or (([int][bool]$Initialize+[int][bool]$Reuse+[int][bool]$Resume+[int][bool]$UpgradeTo0006+[int][bool]$UpgradeTo0007+[int][bool]$Verify0007+[int][bool]$UpgradeTo0008+[int][bool]$Verify0008+[int][bool]$UpgradeTo0009+[int][bool]$Verify0009) -ne 1)){throw 'V2_EXPLICIT_SINGLE_MODE_REQUIRED'}
if(-not $Resume -and $InspectionRun){throw 'V2_RESUME_RECEIPT_SCOPE_REJECTED'}
if($PSVersionTable.PSEdition -cne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5){throw 'V2_WINDOWS_POWERSHELL51_REQUIRED'}
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'));if($root -cne 'D:\Projects\AI-Mood-Journal'){throw 'V2_REPOSITORY_REJECTED'}
. (Join-Path $PSScriptRoot 'postgres-v2-security.ps1')
. (Join-Path $PSScriptRoot 'postgres-v2-process.ps1')
. (Join-Path $PSScriptRoot 'postgres-v2-recovery.ps1')
$schemaOptions=Resolve-V2SchemaOptions ([bool]$Initialize) ([bool]$Reuse) ([bool]$Resume) ([bool]$UpgradeTo0006) ([bool]$IncludeDeletion) ([bool]$IncludeExport) ([bool]$UpgradeTo0007) ([bool]$Verify0007) ([bool]$UpgradeTo0008) ([bool]$Verify0008) ([bool]$UpgradeTo0009) ([bool]$Verify0009)
$isUpgrade=([bool]$UpgradeTo0006 -or [bool]$UpgradeTo0007 -or [bool]$UpgradeTo0008 -or [bool]$UpgradeTo0009)
$isExistingCluster=([bool]$Reuse -or [bool]$Resume -or $isUpgrade -or [bool]$Verify0007 -or [bool]$Verify0008 -or [bool]$Verify0009)
$base='D:\MindTraceLocal\postgres16-feedback-v2';$data=Join-Path $base 'data';$bin='D:\MindTraceLocal\postgres16-test\pgsql\bin';$vault=Join-Path $base 'secrets\credentials.dpapi'
$run=[Guid]::NewGuid().ToString('N');$dir=Join-Path $root ".tmp\postgres-v2-$run"
$result=[ordered]@{profile='feedback-v2';mode=$schemaOptions.mode;targetVersion=$schemaOptions.targetVersion;stage='preflight';passed=$false;suitePassed=$false;upgradePassed=$false;databaseCleanup=$false;httpsClosed=$false;started=$false;stopped=$false;failure=$null;nodePhases=@()}
$payload=$null;$started=$false;$startAttempted=$false;$pipe=$null;$resumeLock=$null
function Stage([string]$Name){$result.stage=$Name;if(Test-Path -LiteralPath $dir){Write-V2AtomicJson (Join-Path $dir 'result.json') $result;Write-V2AtomicJson (Join-Path $dir (([DateTime]::UtcNow.Ticks.ToString())+'-'+[Guid]::NewGuid().ToString('N')+'.event.json')) @{stage=$Name;started=$result.started;stopped=$result.stopped}}}
function Native([string]$File,[string]$Arguments){
 return Invoke-V2Bounded (New-V2ProcessInfo $File $Arguments $root) ''
}
function NodePhase([string]$Mode,[bool]$Fresh){
 $info=New-V2ProcessInfo (Get-Command node -ErrorAction Stop).Source ('"'+(Join-Path $PSScriptRoot 'postgres-v2-bootstrap.cjs')+'" --v2-authorized') $root
 $packet=@{mode=$Mode;fresh=$Fresh;resume=([bool]$Resume -and $Mode -ceq 'bootstrap');targetVersion=$schemaOptions.targetVersion;applyPending=([bool]$schemaOptions.applyPending -and $Mode -ceq 'upgrade');includeDeletion=[bool]$schemaOptions.includeDeletion;includeExport=[bool]$schemaOptions.includeExport;verify0007=([bool]$schemaOptions.verify0007 -and $Mode -ceq 'test');verify0008=([bool]$schemaOptions.verify0008 -and $Mode -ceq 'test');verify0009=([bool]$schemaOptions.verify0009 -and $Mode -ceq 'test');secrets=@($payload.passwords);clusterId=$payload.clusterId;evidenceDirectory=$dir}|ConvertTo-Json -Compress -Depth 4
 try{$execution=[MindTraceV2Process]::Run($info,$packet,$true,$true,720000,5000,3000,730000);$result['nodeExitCode']=$execution.ExitCode;$output=$execution.Output
  $records=@($output -split "`n"|Where-Object {$_}|ForEach-Object {try{$_|ConvertFrom-Json -ErrorAction Stop}catch{}})
  # Only the fixed stage/status view is copied to ordinary logs, not credential packets or IDs.
  $result['nodeStages']=@($records|ForEach-Object {@{stage=$_.stage;passed=$_.passed;failure=$_.failure;errorCategory=$(if($_.errorCategory -cin @('browser_failed','test_preflight_failed','test_login_failed','communication_failed','identity_mismatch','authentication_failed','connection_failed','sql_failed','tool_failed','module_load_failed','payload_invalid')){$_.errorCategory}else{$null});failureStage=$(if($_.failureStage -cmatch '^[a-z][a-z0-9_]{1,63}$'){$_.failureStage}else{$null})}})
  $result.nodePhases+=@{mode=$Mode;exitCode=$execution.ExitCode;processFailure=$execution.Failure;stages=$result['nodeStages']}
  $result['loginChecks']=@($records|Where-Object stage -eq 'six_logins'|ForEach-Object {$_.rows}|Where-Object {$_.role -cmatch '^(postgres|mindtrace_cn_feedback_(app|identity|gateway|worker|public)_test)$' -and $_.status -cin @('passed','failed','not_attempted')}|ForEach-Object {@{role=$_.role;status=$_.status;sqlState=$(if($_.sqlState -cin @('28P01','28000','42501','53300','57P03','57014','08001','08006','OTHER')){$_.sqlState}else{$null})}})
  $result['browserEvidence']=@($records|Where-Object {$_.evidence -match '^\.tmp/china-browser-[a-f0-9-]+\.json$'}|ForEach-Object {$_.evidence})
  $result['browserParentMatches']=@($records|Where-Object {$_.evidence -match '^\.tmp/china-browser-[a-f0-9-]+\.json$'}|ForEach-Object {$_.parentRun -ceq $run})
  $result['browserResults']=@($records|Where-Object {$_.evidence -match '^\.tmp/china-browser-[a-f0-9-]+\.json$'}|ForEach-Object {@{passed=($_.passed -eq $true);failureKind=$(if($_.failureKind -cin @('browser_start_failed','database_assertion_failed','cleanup_failed','e2e_case_failed','environment_failed')){$_.failureKind}else{$null});listenerClosed=($_.listenerClosed -eq $true);databaseCleanup=($_.databaseCleanup -eq $true);parentMatches=($_.parentRun -ceq $run)}})
  Stage 'node_exit_observed'
  if($execution.Failure){throw $execution.Failure}
  return $records
 }finally{$packet=$null}
}
try{
 $tmp=Join-Path $root '.tmp'
 if((Test-Path -LiteralPath $tmp) -and ((Get-Item -LiteralPath $tmp).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'V2_EVIDENCE_PARENT_LINK_REJECTED'}
 New-Item -ItemType Directory -Path $dir|Out-Null
 Stage 'preflight'
 if($Resume){
  if($InspectionRun -cnotmatch '^[a-f0-9]{32}$'){throw 'V2_RESUME_RECEIPT_REQUIRED'}
  $receiptPath=Join-Path $root ('.tmp\postgres-v2-recovery-'+$InspectionRun+'\result.json');$receiptPath=Get-V2SafeFileTarget $receiptPath
  Assert-V2ResumeReceipt (Get-Content -LiteralPath $receiptPath -Raw|ConvertFrom-Json)
  $lockPath=Get-V2SafeFileTarget (Join-Path $tmp 'postgres-v2-resume.lock');$resumeLock=[IO.FileStream]::new($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  if(@(Find-V2Controllers (Get-V2RecoveryProcesses)|Where-Object ProcessId -ne $PID).Count){throw 'V2_OTHER_CONTROLLER_PRESENT'}
  $result['inspectionRun']=$InspectionRun;Stage 'resume_receipt_verified'
 }
 foreach($path in @('D:\MindTraceLocal','D:\MindTraceLocal\postgres16-test',$bin)){if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_PARENT_LINK_REJECTED'}}
 $portOccupied=@([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()|Where-Object Port -eq 55433).Count -gt 0
 Assert-V2ModeState ([bool]$Initialize) $isExistingCluster (Test-Path -LiteralPath $base) $portOccupied (Test-Path -LiteralPath (Join-Path $data 'postmaster.pid'))
 if((Get-PSDrive D).Free -lt 4GB){throw 'V2_DISK_HEADROOM_REQUIRED'}
 $binaries=$(if($Resume -or $isUpgrade -or $Verify0007 -or $Verify0008 -or $Verify0009){@('postgres.exe','psql.exe','pg_ctl.exe')}else{@('postgres.exe','psql.exe','pg_ctl.exe','initdb.exe')})
 foreach($exe in $binaries){if((Native (Join-Path $bin $exe) '--version') -notmatch '16\.16\b'){throw 'V2_BINARY_VERSION_REJECTED'}}
 $sourceCheckArgs='"'+(Join-Path $PSScriptRoot 'postgres-v2-bootstrap.cjs')+'" --check-sources'
 if($schemaOptions.targetVersion -eq 9){$sourceCheckArgs+=' --target-version=9'}elseif($schemaOptions.targetVersion -eq 8){$sourceCheckArgs+=' --target-version=8'}elseif($schemaOptions.targetVersion -eq 7){$sourceCheckArgs+=' --target-version=7'}elseif($schemaOptions.targetVersion -eq 6){$sourceCheckArgs+=' --target-version=6'}
 [void](Native (Get-Command node -ErrorAction Stop).Source $sourceCheckArgs)
 if($Initialize -and (Test-Path -LiteralPath $base)){throw 'V2_TARGET_EXISTS_NO_OVERWRITE'}
 if($isExistingCluster -and (-not(Test-Path -LiteralPath (Join-Path $data 'PG_VERSION')))){throw 'V2_REUSE_CLUSTER_REQUIRED'}
 if($isExistingCluster){Assert-V2PrivateAcl $base;if((Get-Item -LiteralPath $data).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_DATA_LINK_REJECTED'};if(@(Get-ChildItem -LiteralPath (Join-Path $data 'pg_tblspc') -Force).Count){throw 'V2_TABLESPACES_REJECTED'};if((Get-Item -LiteralPath (Join-Path $data 'pg_wal')).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_WAL_LINK_REJECTED'}}
 if(($Reuse -or $isUpgrade -or $Verify0007 -or $Verify0008 -or $Verify0009) -and (Test-Path -LiteralPath (Join-Path $data 'postmaster.pid'))){throw 'V2_ALREADY_RUNNING'}
 $expectedConfirmation=$(if($Initialize){'INIT FEEDBACK V2'}elseif($Resume){'RESUME FEEDBACK V2'}elseif($UpgradeTo0006){'UPGRADE FEEDBACK V2 TO 0006'}elseif($UpgradeTo0007){'UPGRADE FEEDBACK V2 TO 0007'}elseif($Verify0007){'VERIFY FEEDBACK V2 0007'}elseif($UpgradeTo0008){'UPGRADE FEEDBACK V2 TO 0008'}elseif($Verify0008){'VERIFY FEEDBACK V2 0008'}elseif($UpgradeTo0009){'UPGRADE FEEDBACK V2 TO 0009'}elseif($Verify0009){'VERIFY FEEDBACK V2 0009'}else{'REUSE FEEDBACK V2'})
 if((Read-Host 'Type INIT FEEDBACK V2, REUSE FEEDBACK V2, RESUME FEEDBACK V2, UPGRADE FEEDBACK V2 TO 0006, UPGRADE FEEDBACK V2 TO 0007, VERIFY FEEDBACK V2 0007, UPGRADE FEEDBACK V2 TO 0008, VERIFY FEEDBACK V2 0008, UPGRADE FEEDBACK V2 TO 0009 or VERIFY FEEDBACK V2 0009 for the selected mode') -cne $expectedConfirmation){throw 'V2_DECLINED'}
 Stage 'authorization_confirmed'
 if($Initialize){
  Stage 'generate_credentials';New-Item -ItemType Directory -Path $base|Out-Null;Set-V2PrivateAcl $base $true
  New-Item -ItemType Directory -Path (Join-Path $base 'secrets')|Out-Null;Set-V2PrivateAcl (Join-Path $base 'secrets') $true
  $payload=[pscustomobject]@{profile='feedback-v2';sid=(Get-V2Sid).Value;dataDirectory='D:/MindTraceLocal/postgres16-feedback-v2/data';status='prepared';clusterId=$null;passwords=@(New-V2Passwords)}
  Write-V2Vault $vault $payload -Initial
  Stage 'credentials_prepared'
  Stage 'initdb';$pipe=New-V2PasswordPipe;$pending=$pipe.Stream.WaitForConnectionAsync()
  $p=[Diagnostics.Process]::new();$p.StartInfo.FileName=Join-Path $bin 'initdb.exe';$p.StartInfo.Arguments='-D "'+$data+'" -U postgres --encoding=UTF8 --locale=C --auth=scram-sha-256 --no-clean --pwfile="'+$pipe.Path+'"';$p.StartInfo.UseShellExecute=$false;$p.StartInfo.CreateNoWindow=$true;$p.StartInfo.RedirectStandardOutput=$true;$p.StartInfo.RedirectStandardError=$true
  foreach($key in @($p.StartInfo.EnvironmentVariables.Keys)){if([string]$key -notin @('PATH','Path','SystemRoot','WINDIR','COMSPEC','ComSpec','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','PATHEXT')){$p.StartInfo.EnvironmentVariables.Remove($key)}}
  $initClock=[Diagnostics.Stopwatch]::StartNew();[void]$p.Start();$out=$p.StandardOutput.ReadToEndAsync();$err=$p.StandardError.ReadToEndAsync()
  try{if(-not [MindTraceV2Process]::Wait($pending,(Get-V2RemainingMs $initClock 130000 15000))){throw 'V2_PASSWORD_PIPE_TIMEOUT'};Write-V2PasswordPipe $pipe.Stream $payload.passwords[0] (Get-V2RemainingMs $initClock 130000 5000);$pipe.Stream.Dispose();$pipe=$null;if(-not $p.WaitForExit((Get-V2RemainingMs $initClock 130000 120000))){throw 'V2_INITDB_TIMEOUT'};if($p.ExitCode -ne 0){throw 'V2_INITDB_FAILED'};if(-not [MindTraceV2Process]::Wait($out,(Get-V2RemainingMs $initClock 130000 3000)) -or -not [MindTraceV2Process]::Wait($err,(Get-V2RemainingMs $initClock 130000 3000))){throw 'V2_OUTPUT_TIMEOUT_OR_FAILURE'}}finally{if(-not $p.HasExited){$p.Kill();[void]$p.WaitForExit(3000)};if($pipe){$pipe.Stream.Dispose();$pipe=$null};$p.Dispose()}
  Stage 'initdb_completed'
  [IO.File]::WriteAllText((Join-Path $data 'pg_hba.conf'),"host all all 127.0.0.1/32 scram-sha-256`nhost all all 0.0.0.0/0 reject`nhost all all ::0/0 reject`n",[Text.UTF8Encoding]::new($false))
  [IO.File]::AppendAllText((Join-Path $data 'postgresql.conf'),"`nlisten_addresses='127.0.0.1'`nport=55433`nlog_statement='none'`nlog_min_error_statement='panic'`nlog_parameter_max_length=0`nlog_parameter_max_length_on_error=0`n",[Text.UTF8Encoding]::new($false))
 }else{Assert-V2PrivateAcl $base;if($Resume){$payload=Read-V2Vault $vault -AllowPreparedForInspection;if($payload.status -cne 'prepared'){throw 'V2_RESUME_PREPARED_REQUIRED'}}else{$payload=Read-V2Vault $vault}}
 Assert-V2PrivateAcl $base
 if((Get-Content -LiteralPath (Join-Path $data 'PG_VERSION') -Raw).Trim() -cne '16'){throw 'V2_CLUSTER_VERSION_REJECTED'}
 if((Get-Item -LiteralPath $data).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_DATA_LINK_REJECTED'}
 Stage 'pg_ctl_dispatched';$startAttempted=$true
 try{Invoke-V2PgCtl 'start'}finally{$result['pidObserved']=Test-Path -LiteralPath (Join-Path $data 'postmaster.pid');Stage 'start_observed'}
 Invoke-V2PgCtl 'status';[void](Get-V2RecoveryIdentity (Get-V2RecoveryProcesses));$started=$true;$result.started=$true;Stage 'postgres_ready_observed'
 if($isUpgrade){
  Stage 'upgrade_dispatched';$upgradeRecords=NodePhase 'upgrade' $false
  $upgraded=@($upgradeRecords|Where-Object {$_.stage -ceq 'bootstrap_verified' -and $_.schemaVersion -eq $schemaOptions.targetVersion})
  if($upgraded.Count -ne 1){throw 'V2_UPGRADE_VERIFICATION_MISSING'}
  $result.upgradePassed=$true;Stage 'upgrade_verified'
 }elseif($Verify0007){
  Stage 'verify_0007_dispatched';$verifyRecords=NodePhase 'test' $false
  $verified=@($verifyRecords|Where-Object {$_.stage -ceq 'verify_0007_passed' -and $_.passed -eq $true -and $_.schemaVersion -eq 7 -and $_.databaseCleanup -eq $true})
  if($verified.Count -ne 1){throw 'V2_VERIFY_0007_FAILED'}
  $result.suitePassed=$true;$result.databaseCleanup=$true;$result.httpsClosed=$true;Stage 'verify_0007_verified'
 }elseif($Verify0008){
  Stage 'verify_0008_dispatched';$verifyRecords=NodePhase 'test' $false
  $verified=@($verifyRecords|Where-Object {$_.stage -ceq 'verify_0008_passed' -and $_.passed -eq $true -and $_.schemaVersion -eq 8 -and $_.databaseCleanup -eq $true})
  if($verified.Count -ne 1){throw 'V2_VERIFY_0008_FAILED'}
  $result.suitePassed=$true;$result.databaseCleanup=$true;$result.httpsClosed=$true;Stage 'verify_0008_verified'
 }elseif($Verify0009){
  Stage 'verify_0009_dispatched';$verifyRecords=NodePhase 'test' $false
  $verified=@($verifyRecords|Where-Object {$_.stage -ceq 'verify_0009_passed' -and $_.passed -eq $true -and $_.schemaVersion -eq 9 -and $_.databaseCleanup -eq $true})
  if($verified.Count -ne 1){throw 'V2_VERIFY_0009_FAILED'}
  $result.suitePassed=$true;$result.databaseCleanup=$true;$result.httpsClosed=$true;Stage 'verify_0009_verified'
 }else{
  Stage 'bootstrap_dispatched';$records=NodePhase 'bootstrap' ([bool]($Initialize -or $Resume))
  if($Initialize -or $Resume){$bound=@($records|Where-Object stage -eq 'bootstrap_verified');if($bound.Count -ne 1 -or $bound[0].clusterId -cnotmatch '^[0-9]+$'){throw 'V2_CLUSTER_BINDING_MISSING'};Stage 'credential_binding_dispatched';$payload.clusterId=$bound[0].clusterId;$payload.status='ready';Write-V2Vault $vault $payload;Stage 'credentials_ready_bound'}
  Stage 'browser_dispatched';$browserRecords=NodePhase 'test' $false
  $paths=@($browserRecords|Where-Object {$_.evidence -match '^\.tmp/china-browser-[a-f0-9-]+\.json$'}|ForEach-Object {$_.evidence})
  if($paths.Count -ne 1){throw 'V2_BROWSER_EVIDENCE_MISSING'}
  $browserFile=Join-Path $root $paths[0]
  if((Get-Item -LiteralPath $browserFile).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_BROWSER_EVIDENCE_LINKED'}
  $browserProof=Get-Content -LiteralPath $browserFile -Raw|ConvertFrom-Json
  if($browserProof.parentRun -cne $run -or $browserProof.passed -ne $true -or $browserProof.probe -ne $false -or $browserProof.businessTestsStarted -ne $true -or $browserProof.retries -ne 0 -or $browserProof.realCloudBaseCalls -ne 0){throw 'V2_BROWSER_EVIDENCE_REJECTED'}
  $result.suitePassed=$true;$result.databaseCleanup=($browserProof.databaseCleanup -eq $true);$result.httpsClosed=($browserProof.listenerClosed -eq $true)
 }
}catch{
 $result.failure='V2_STOP_REVIEW_EVIDENCE';$result.passed=$false
 $allowed=@('V2_PARENT_LINK_REJECTED','V2_PORT_OCCUPIED','V2_DISK_HEADROOM_REQUIRED','V2_BINARY_VERSION_REJECTED','V2_TARGET_EXISTS_NO_OVERWRITE','V2_REUSE_CLUSTER_REQUIRED','V2_ALREADY_RUNNING','V2_DECLINED','V2_PASSWORD_PIPE_TIMEOUT','V2_INITDB_TIMEOUT','V2_INITDB_FAILED','V2_CLUSTER_BINDING_MISSING','V2_DPAPI_PROTECT_FAILED','V2_DPAPI_UNPROTECT_FAILED','V2_ACL_REJECTED','V2_ACL_OWNER_REJECTED','V2_VAULT_BINDING_REJECTED','V2_VAULT_EXISTS','V2_NATIVE_TIMEOUT','V2_NATIVE_FAILED','V2_NODE_TIMEOUT','V2_NODE_FAILED','V2_DATA_LINK_REJECTED','V2_WAL_LINK_REJECTED','V2_TABLESPACES_REJECTED','V2_CLUSTER_VERSION_REJECTED','V2_CHILD_STOP_UNCONFIRMED','V2_BROWSER_EVIDENCE_MISSING','V2_BROWSER_EVIDENCE_LINKED','V2_BROWSER_EVIDENCE_REJECTED','V2_UPGRADE_VERIFICATION_MISSING','V2_EXPORT_REQUIRES_DELETION','V2_UPGRADE_ONLY_NO_BROWSER_FLAGS','V2_VERIFY_0007_NO_BROWSER_FLAGS','V2_VERIFY_0007_FAILED','V2_VERIFY_0008_NO_BROWSER_FLAGS','V2_VERIFY_0008_FAILED','V2_VERIFY_0009_NO_BROWSER_FLAGS','V2_VERIFY_0009_FAILED','V2_ACCOUNT_E2E_REQUIRES_REUSE')
 $allowed+=@('V2_PROCESS_START_FAILED','V2_STDIN_TIMEOUT_OR_FAILURE','V2_PROCESS_EXIT_TIMEOUT','V2_OUTPUT_TIMEOUT_OR_FAILURE','V2_PROCESS_NONZERO','V2_PROCESS_IO_FAILED','V2_PASSWORD_PIPE_WRITE_TIMEOUT_OR_FAILURE')
 $allowed+=@('V2_RESUME_RECEIPT_REJECTED','V2_RESUME_RECEIPT_REQUIRED','V2_RESUME_PREPARED_REQUIRED','V2_OTHER_CONTROLLER_PRESENT')
 $result['errorCategory']=$(if($_.Exception.Message -cin $allowed){$_.Exception.Message}else{'V2_TOOL_EXCEPTION'})
}
finally{
 if($pipe){$pipe.Stream.Dispose()}
 if($startAttempted){try{Stage 'shutdown_dispatched';if(Test-Path -LiteralPath (Join-Path $data 'postmaster.pid')){[void](Get-V2RecoveryIdentity (Get-V2RecoveryProcesses));Invoke-V2PgCtl 'stop'};$result.stopped=(-not(Test-Path -LiteralPath (Join-Path $data 'postmaster.pid')) -and -not @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()|Where-Object Port -eq 55433).Count)}catch{$result.stopped=$false};Stage 'shutdown_observed'}
 if($isUpgrade){$result.passed=($result.upgradePassed -eq $true -and $result.stopped)}else{$result.passed=Test-V2Acceptance $result.suitePassed $result.databaseCleanup $result.httpsClosed $result.stopped}
 if(($result.suitePassed -or $result.upgradePassed) -and -not $result.passed){$result.failure='V2_FINAL_CLEANUP_OR_SHUTDOWN_FAILED'}
 $payload=$null
 if($resumeLock){$resumeLock.Dispose()}
 foreach($key in @([Environment]::GetEnvironmentVariables('Process').Keys)){if([string]$key -like 'MINDTRACE_PG*PASSWORD' -or [string]$key -like 'PG*'){[Environment]::SetEnvironmentVariable([string]$key,$null,'Process')}}
 if(Test-Path -LiteralPath $dir){Write-V2AtomicJson (Join-Path $dir 'result.json') $result}
 Write-Host ('V2 passed: '+$result.passed+'; stopped: '+$result.stopped);Write-Host ('Safe evidence: '+$dir)
}
if(-not $result.passed -or -not $result.stopped){exit 1}
