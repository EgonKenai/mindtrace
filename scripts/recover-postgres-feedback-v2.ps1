param([switch]$AuthorizeLocalFeedbackV2,[switch]$StopAfterReview,[switch]$InspectState,[switch]$AuthorizeCredentialInspection,[string]$StoppedRun)
$ErrorActionPreference='Stop'
if($PSVersionTable.PSEdition -cne 'Desktop'){throw 'V2_WINDOWS_POWERSHELL51_REQUIRED'}
if($StopAfterReview -and $InspectState){throw 'V2_RECOVERY_SINGLE_MODE_REQUIRED'}
if(($StopAfterReview -or $InspectState) -and -not $AuthorizeLocalFeedbackV2){throw 'V2_RECOVERY_AUTHORIZATION_REQUIRED'}
if($InspectState -and -not $AuthorizeCredentialInspection){throw 'V2_CREDENTIAL_INSPECTION_AUTHORIZATION_REQUIRED'}
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'));if($root -cne 'D:\Projects\AI-Mood-Journal'){throw 'V2_REPOSITORY_REJECTED'}
. (Join-Path $PSScriptRoot 'postgres-v2-process.ps1')
. (Join-Path $PSScriptRoot 'postgres-v2-security.ps1')
. (Join-Path $PSScriptRoot 'postgres-v2-recovery.ps1')
$dir=Join-Path $root ('.tmp\postgres-v2-recovery-'+[Guid]::NewGuid().ToString('N'))
if((Get-Item -LiteralPath (Join-Path $root '.tmp')).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_EVIDENCE_LINK_REJECTED'}
New-Item -ItemType Directory -Path $dir|Out-Null
$result=[ordered]@{stage='process_inspection';passed=$false;failure=$null;stopped=$false;controllerExitConfirmed=$false;credentialState='not_read';databaseInspection=$null}
$startAttempted=$false;$payload=$null
function Save([string]$Stage){$result.stage=$Stage;Write-V2AtomicJson (Join-Path $dir 'result.json') $result}
try{
 Save 'process_inspection';$processes=Get-V2RecoveryProcesses;$controllers=@(Find-V2Controllers $processes)
 $result['controllers']=@($controllers|ForEach-Object {@{pid=[int]$_.ProcessId;kind=$(if($_.Name -eq 'node.exe'){'node'}else{'launcher'})}})
 if(-not $StopAfterReview -and -not $InspectState){$result.passed=$true;Save 'inspection_only_no_action';return}
 if($StopAfterReview){
  $identity=Get-V2RecoveryIdentity $processes;$result['serverPid']=$identity.serverPid;Save 'identity_verified'
  if($controllers.Count -eq 0){throw 'V2_ORIGINAL_LAUNCHER_NOT_IDENTIFIABLE_MANUAL_REVIEW'}
  if($controllers.Count){
   if($controllers.Count -ne 1 -or $controllers[0].Name -cne 'powershell.exe'){throw 'V2_CONTROLLER_STATE_UNPROVEN_MANUAL_REVIEW'}
   $launcher=$controllers[0];$owner=Invoke-CimMethod -InputObject $launcher -MethodName GetOwnerSid -OperationTimeoutSec 5
   $launchCommand=$launcher.CommandLine -replace '\\','/'
   if($owner.ReturnValue -ne 0 -or $owner.Sid -cne (Get-V2Sid).Value -or ($launcher.ExecutablePath -replace '\\','/') -ine ($PSHOME.Replace('\','/')+'/powershell.exe') -or $launchCommand -notmatch '(?i)-File\s+\x22?D:/Projects/AI-Mood-Journal/scripts/run-postgres-feedback-v2\.ps1(?:\x22|\s|$)' -or $launchCommand -notmatch '(?i)-Initialize(?:\s|$)'){throw 'V2_LAUNCHER_IDENTITY_UNPROVEN'}
   if((Read-Host ('Type STOP LAUNCHER '+$launcher.ProcessId+' to prevent bootstrap dispatch')) -cne ('STOP LAUNCHER '+$launcher.ProcessId)){throw 'V2_RECOVERY_DECLINED'}
   $handle=[Diagnostics.Process]::GetProcessById([int]$launcher.ProcessId)
   if([Math]::Abs(($handle.StartTime.ToUniversalTime()-$launcher.CreationDate.ToUniversalTime()).TotalSeconds) -gt 1){throw 'V2_LAUNCHER_IDENTITY_CHANGED'}
   Save 'launcher_stop_dispatched';$handle.Kill();if(-not $handle.WaitForExit(10000)){throw 'V2_LAUNCHER_STOP_UNCONFIRMED'};$result.controllerExitConfirmed=$true
  }
  # Do not stop PostgreSQL while any initializer/bootstrap could resume or dispatch work.
  Assert-V2NoController;Save 'controller_absence_verified'
  if((Read-Host 'Type STOP V2 DATABASE to perform normal pg_ctl fast shutdown') -cne 'STOP V2 DATABASE'){throw 'V2_RECOVERY_DECLINED'}
  Assert-V2NoController;[void](Get-V2RecoveryIdentity (Get-V2RecoveryProcesses));Save 'shutdown_dispatched';Invoke-V2PgCtl 'stop'
 }else{
  Assert-V2NoController
  if($StoppedRun -cnotmatch '^[a-f0-9]{32}$'){throw 'V2_STOP_RECEIPT_REQUIRED'}
  $receiptPath=Join-Path $root ('.tmp\postgres-v2-recovery-'+$StoppedRun+'\result.json')
  foreach($path in @((Split-Path -Parent $receiptPath),$receiptPath)){if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_EVIDENCE_LINK_REJECTED'}}
  $receipt=Get-Content -LiteralPath $receiptPath -Raw|ConvertFrom-Json
  if($receipt.passed -ne $true -or $receipt.stopped -ne $true -or $receipt.controllerExitConfirmed -ne $true){throw 'V2_STOP_RECEIPT_REJECTED'}
  $data='D:\MindTraceLocal\postgres16-feedback-v2\data'
  if((Test-Path -LiteralPath (Join-Path $data 'postmaster.pid')) -or @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()|Where-Object Port -eq 55433).Count){throw 'V2_INSPECT_REQUIRES_STOPPED_INSTANCE'}
  foreach($path in @('D:\MindTraceLocal','D:\MindTraceLocal\postgres16-feedback-v2',$data)){if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_RECOVERY_LINK_REJECTED'}}
  Assert-V2PrivateAcl 'D:\MindTraceLocal\postgres16-feedback-v2'
  if(@(Get-ChildItem -LiteralPath (Join-Path $data 'pg_tblspc') -Force).Count -or ((Get-Item -LiteralPath (Join-Path $data 'pg_wal')).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'V2_RECOVERY_LINK_REJECTED'}
  if((Read-Host 'Type INSPECT V2 ONLY to decrypt existing credentials and run read-only queries') -cne 'INSPECT V2 ONLY'){throw 'V2_RECOVERY_DECLINED'}
  $payload=Read-V2Vault 'D:\MindTraceLocal\postgres16-feedback-v2\secrets\credentials.dpapi' -AllowPreparedForInspection;$result.credentialState=$payload.status
  Assert-V2NoController;Save 'inspection_start_dispatched';$startAttempted=$true;Invoke-V2PgCtl 'start';[void](Get-V2RecoveryIdentity (Get-V2RecoveryProcesses));Save 'readonly_dispatched'
  $packet=@{mode='inspect';fresh=$false;secrets=@($payload.passwords);clusterId=$payload.clusterId;evidenceDirectory=$dir}|ConvertTo-Json -Compress -Depth 4
  try{$output=Invoke-V2Bounded (New-V2ProcessInfo (Get-Command node -ErrorAction Stop).Source ('"'+(Join-Path $PSScriptRoot 'postgres-v2-bootstrap.cjs')+'" --v2-authorized') $root) $packet $true $true 90000 100000 -OnResult {param($child);$result['childResult']=$child;Save 'readonly_child_completed'}}finally{$packet=$null}
  $records=@($output -split "`n"|Where-Object {$_}|ForEach-Object {$_|ConvertFrom-Json});$proof=@($records|Where-Object stage -eq 'readonly_inspection');if($proof.Count -ne 1){throw 'V2_READONLY_PROOF_MISSING'};$result.databaseInspection=$proof[0]
 }
 $result.passed=$true
}catch{$result['failureStage']=$result.stage;$result.failure='V2_RECOVERY_STOP_REVIEW_EVIDENCE';$result.passed=$false;$categories=@('V2_ORIGINAL_LAUNCHER_NOT_IDENTIFIABLE_MANUAL_REVIEW','V2_CONTROLLER_STATE_UNPROVEN_MANUAL_REVIEW','V2_LAUNCHER_IDENTITY_UNPROVEN','V2_LAUNCHER_IDENTITY_CHANGED','V2_LAUNCHER_STOP_UNCONFIRMED','V2_CONTROLLER_STILL_PRESENT_MANUAL_REVIEW','V2_RECOVERY_IDENTITY_UNPROVEN','V2_RECOVERY_PID_FILE_REJECTED','V2_RECOVERY_SERVER_UNPROVEN','V2_RECOVERY_DECLINED','V2_INSPECT_REQUIRES_STOPPED_INSTANCE','V2_STOP_RECEIPT_REQUIRED','V2_STOP_RECEIPT_REJECTED','V2_PROCESS_EXIT_TIMEOUT','V2_OUTPUT_TIMEOUT_OR_FAILURE','V2_PROCESS_NONZERO','V2_DPAPI_UNPROTECT_FAILED','V2_ACL_REJECTED','V2_VAULT_BINDING_REJECTED');$result['errorCategory']=$(if($_.Exception.Message -cin $categories){$_.Exception.Message}else{'V2_RECOVERY_TOOL_OR_SYSTEM_FAILURE'})}
finally{
 if($result.Contains('childResult') -and $result.childResult.errorCategory){$result['errorCategory']=$result.childResult.errorCategory}
 if($startAttempted){try{Assert-V2NoController;[void](Get-V2RecoveryIdentity (Get-V2RecoveryProcesses));Save 'inspection_shutdown_dispatched';Invoke-V2PgCtl 'stop'}catch{$result.passed=$false;$result.failure='V2_INSPECTION_SHUTDOWN_UNCONFIRMED'}}
 $payload=$null
 $result.stopped=(-not(Test-Path -LiteralPath 'D:\MindTraceLocal\postgres16-feedback-v2\data\postmaster.pid') -and -not @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()|Where-Object Port -eq 55433).Count)
 if(($StopAfterReview -or $InspectState) -and -not $result.stopped){$result.passed=$false}
 Save 'completed';Write-Host ('Safe evidence: '+$dir);Write-Host ('Passed: '+$result.passed+'; stopped: '+$result.stopped)
}
if(-not $result.passed){exit 1}
