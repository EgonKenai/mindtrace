# Windows PowerShell 5.1 helpers. No effects when dot-sourced.
. (Join-Path $PSScriptRoot 'postgres-v2-files.ps1')
function Get-V2Sid { return [Security.Principal.WindowsIdentity]::GetCurrent().User }
function Assert-V2ModeState([bool]$Initialize,[bool]$Reuse,[bool]$RootExists,[bool]$PortOccupied,[bool]$PidPresent) {
 if($Initialize -eq $Reuse){throw 'V2_EXPLICIT_SINGLE_MODE_REQUIRED'}
 if($PortOccupied){throw 'V2_PORT_OCCUPIED'}
 if($Initialize -and $RootExists){throw 'V2_TARGET_EXISTS_NO_OVERWRITE'}
 if($Reuse -and -not $RootExists){throw 'V2_REUSE_CLUSTER_REQUIRED'}
 if($PidPresent){throw 'V2_ALREADY_RUNNING'}
}
function Test-V2Acceptance([bool]$SuitePassed,[bool]$DatabaseCleanup,[bool]$HttpsClosed,[bool]$DatabaseStopped){return ($SuitePassed -and $DatabaseCleanup -and $HttpsClosed -and $DatabaseStopped)}
function Resolve-V2SchemaOptions([bool]$Initialize,[bool]$Reuse,[bool]$Resume,[bool]$UpgradeTo0006,[bool]$IncludeDeletion,[bool]$IncludeExport,[bool]$UpgradeTo0007=$false,[bool]$Verify0007=$false,[bool]$UpgradeTo0008=$false,[bool]$Verify0008=$false,[bool]$UpgradeTo0009=$false,[bool]$Verify0009=$false) {
 if(([int]$Initialize+[int]$Reuse+[int]$Resume+[int]$UpgradeTo0006+[int]$UpgradeTo0007+[int]$Verify0007+[int]$UpgradeTo0008+[int]$Verify0008+[int]$UpgradeTo0009+[int]$Verify0009) -ne 1){throw 'V2_EXPLICIT_SINGLE_MODE_REQUIRED'}
 if($IncludeExport -and -not $IncludeDeletion){throw 'V2_EXPORT_REQUIRES_DELETION'}
 if(($UpgradeTo0006 -or $UpgradeTo0007 -or $UpgradeTo0008 -or $UpgradeTo0009) -and ($IncludeDeletion -or $IncludeExport)){throw 'V2_UPGRADE_ONLY_NO_BROWSER_FLAGS'}
 if($Verify0007 -and ($IncludeDeletion -or $IncludeExport)){throw 'V2_VERIFY_0007_NO_BROWSER_FLAGS'}
 if($Verify0008 -and ($IncludeDeletion -or $IncludeExport)){throw 'V2_VERIFY_0008_NO_BROWSER_FLAGS'}
 if($Verify0009 -and ($IncludeDeletion -or $IncludeExport)){throw 'V2_VERIFY_0009_NO_BROWSER_FLAGS'}
 if(($IncludeDeletion -or $IncludeExport) -and -not $Reuse){throw 'V2_ACCOUNT_E2E_REQUIRES_REUSE'}
 $targetVersion=$(if($UpgradeTo0009 -or $Verify0009){9}elseif($UpgradeTo0008 -or $Verify0008){8}elseif($UpgradeTo0007 -or $Verify0007){7}elseif($UpgradeTo0006 -or $IncludeDeletion -or $IncludeExport){6}else{4})
 $mode=$(if($UpgradeTo0006 -or $UpgradeTo0007 -or $UpgradeTo0008 -or $UpgradeTo0009){'upgrade'}elseif($Verify0009){'verify0009'}elseif($Verify0008){'verify0008'}elseif($Verify0007){'verify0007'}elseif($Initialize){'initialize'}elseif($Resume){'resume'}else{'reuse'})
 return [ordered]@{mode=$mode;targetVersion=$targetVersion;applyPending=($UpgradeTo0006 -or $UpgradeTo0007 -or $UpgradeTo0008 -or $UpgradeTo0009);includeDeletion=$IncludeDeletion;includeExport=$IncludeExport;verify0007=$Verify0007;verify0008=$Verify0008;verify0009=$Verify0009}
}
function Assert-V2ResumeReceipt($Receipt) {
 $p=$Receipt.databaseInspection;$c=$Receipt.childResult
 if($null -eq $p.counts -or $null -eq $p.registrations){throw 'V2_RESUME_RECEIPT_REJECTED'}
 foreach($value in @($Receipt.passed,$Receipt.stopped,$p.databaseExists,$c.systemIdentifierChecked)){if($value -isnot [bool]){throw 'V2_RESUME_RECEIPT_REJECTED'}}
 if($Receipt.stage -cne 'completed' -or $Receipt.passed -ne $true -or $Receipt.stopped -ne $true -or $null -ne $Receipt.failure -or $Receipt.credentialState -cne 'prepared' -or $p.stage -cne 'readonly_inspection' -or $p.databaseExists -ne $false -or @($p.registrations).Count -ne 0 -or @($p.counts.PSObject.Properties).Count -ne 0 -or $p.migrationAction -cne 'none' -or $p.clusterBinding -cne 'prepared_not_bound' -or $c.exitCode -ne 0 -or $null -ne $c.processFailure -or $null -ne $c.errorCategory -or $c.systemIdentifierChecked -ne $false){throw 'V2_RESUME_RECEIPT_REJECTED'}
 foreach($key in @('hostMatch','portMatch','databaseMatch','dataDirectoryMatch','versionMatch','encodingMatch')){if($c.$key -isnot [bool] -or $c.$key -ne $true){throw 'V2_RESUME_RECEIPT_REJECTED'}}
}
function Stop-V2ChildTree([Diagnostics.Process]$Child) {
 if($Child.HasExited){return}
 $kill=[Diagnostics.Process]::new();$kill.StartInfo.FileName=Join-Path $env:SystemRoot 'System32\taskkill.exe';$kill.StartInfo.Arguments='/PID '+$Child.Id+' /T /F';$kill.StartInfo.UseShellExecute=$false;$kill.StartInfo.CreateNoWindow=$true;$kill.StartInfo.RedirectStandardOutput=$true;$kill.StartInfo.RedirectStandardError=$true
 [void]$kill.Start();$out=$kill.StandardOutput.ReadToEndAsync();$err=$kill.StandardError.ReadToEndAsync()
 if(-not $kill.WaitForExit(10000) -or -not $Child.WaitForExit(10000)){throw 'V2_CHILD_STOP_UNCONFIRMED'}
}
function Assert-V2VaultPayload($Value,[bool]$AllowPreparedForInspection=$false) {
 $stateOk=($Value.status -ceq 'ready' -and $Value.clusterId -match '^[0-9]+$') -or ($AllowPreparedForInspection -and $Value.status -ceq 'prepared' -and $null -eq $Value.clusterId)
 if($Value.profile -cne 'feedback-v2' -or $Value.sid -cne (Get-V2Sid).Value -or $Value.dataDirectory -cne 'D:/MindTraceLocal/postgres16-feedback-v2/data' -or -not $stateOk -or @($Value.passwords).Count -ne 6 -or @($Value.passwords|Where-Object {$_ -isnot [string] -or $_ -cnotmatch '^[A-Za-z0-9_-]{43}$'}).Count){throw 'V2_VAULT_BINDING_REJECTED'}
}
function Set-V2PrivateAcl([string]$Path,[bool]$Directory) {
  $sid=Get-V2Sid
  if($Directory){$acl=[IO.Directory]::GetAccessControl($Path);$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')}
  else{$acl=[IO.File]::GetAccessControl($Path);$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow')}
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'V2_ACL_OWNER_REJECTED'}
  $acl.SetAccessRuleProtection($true,$false)
  foreach($existing in @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))){$acl.RemoveAccessRuleSpecific($existing)}
  $acl.AddAccessRule($rule)
  if($Directory){[IO.Directory]::SetAccessControl($Path,$acl)}else{[IO.File]::SetAccessControl($Path,$acl)}
  Assert-V2PrivateAcl $Path
}
function Assert-V2PrivateAcl([string]$Path) {
  if((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_LINK_REJECTED'}
  $acl=$(if([IO.Directory]::Exists($Path)){[IO.Directory]::GetAccessControl($Path)}else{[IO.File]::GetAccessControl($Path)})
  $sid=Get-V2Sid;$rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if(-not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -cne $sid.Value -or $rules[0].IsInherited -or $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl'){throw 'V2_ACL_REJECTED'}
}
function Protect-V2Bytes([byte[]]$Bytes) {
  try { Add-Type -AssemblyName System.Security; return ,[Security.Cryptography.ProtectedData]::Protect($Bytes,[Text.Encoding]::UTF8.GetBytes('mindtrace-feedback-v2-only'),[Security.Cryptography.DataProtectionScope]::CurrentUser) }catch{throw 'V2_DPAPI_PROTECT_FAILED'}
}
function Unprotect-V2Bytes([byte[]]$Bytes) {
  try { Add-Type -AssemblyName System.Security; return ,[Security.Cryptography.ProtectedData]::Unprotect($Bytes,[Text.Encoding]::UTF8.GetBytes('mindtrace-feedback-v2-only'),[Security.Cryptography.DataProtectionScope]::CurrentUser) }catch{throw 'V2_DPAPI_UNPROTECT_FAILED'}
}
function New-V2Passwords {
  $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
  try { for($i=0;$i -lt 6;$i++){ $bytes=New-Object byte[] 32;try{$rng.GetBytes($bytes);[Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')}finally{[Array]::Clear($bytes,0,$bytes.Length)} } }finally{$rng.Dispose()}
}
function Write-V2Vault([string]$Path,$Payload,[switch]$Initial) {
  if($Path -cne 'D:\MindTraceLocal\postgres16-feedback-v2\secrets\credentials.dpapi'){throw 'V2_VAULT_PATH_REJECTED'}
  $Path=Get-V2SafeFileTarget $Path
  Assert-V2PrivateAcl (Split-Path -Parent $Path)
  if($Initial -and (Test-Path -LiteralPath $Path)){throw 'V2_VAULT_EXISTS'}
  if(-not $Initial){Assert-V2PrivateAcl $Path}
  $raw=[Text.Encoding]::UTF8.GetBytes(($Payload|ConvertTo-Json -Depth 5 -Compress))
  $pending=$Path+'.'+[Guid]::NewGuid().ToString('N')+'.pending';$check=$null;$encrypted=$null;$stream=$null;$created=$false
  try{
    $encrypted=Protect-V2Bytes $raw;$check=Unprotect-V2Bytes $encrypted
    if([Convert]::ToBase64String($check) -cne [Convert]::ToBase64String($raw)){throw 'V2_VAULT_ROUNDTRIP_FAILED'}
    $stream=[IO.FileStream]::new($pending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);$created=$true;$stream.Write($encrypted,0,$encrypted.Length);$stream.Flush($true);$stream.Dispose();$stream=$null;Set-V2PrivateAcl $pending $false
    Complete-V2AtomicFile $pending $Path (-not [bool]$Initial)
    Assert-V2PrivateAcl $Path
  }finally{if($stream){$stream.Dispose()};[Array]::Clear($raw,0,$raw.Length);if($encrypted){[Array]::Clear($encrypted,0,$encrypted.Length)};if($check){[Array]::Clear($check,0,$check.Length)};if($created -and [IO.File]::Exists($pending)){[IO.File]::Delete($pending)}}
}
function Read-V2Vault([string]$Path,[switch]$AllowPreparedForInspection) {
  if($Path -cne 'D:\MindTraceLocal\postgres16-feedback-v2\secrets\credentials.dpapi'){throw 'V2_VAULT_PATH_REJECTED'}
  Assert-V2PrivateAcl (Split-Path -Parent $Path);Assert-V2PrivateAcl $Path
  $bytes=[IO.File]::ReadAllBytes($Path);$raw=$null
  try{$raw=Unprotect-V2Bytes $bytes;$value=[Text.Encoding]::UTF8.GetString($raw)|ConvertFrom-Json
    Assert-V2VaultPayload $value ([bool]$AllowPreparedForInspection)
    return $value
  }finally{[Array]::Clear($bytes,0,$bytes.Length);if($raw){[Array]::Clear($raw,0,$raw.Length)}}
}
function New-V2PasswordPipe {
  $security=[IO.Pipes.PipeSecurity]::new();$sid=Get-V2Sid
  $security.SetOwner($sid);$security.SetAccessRuleProtection($true,$false)
  $security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($sid,[IO.Pipes.PipeAccessRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))
  $name='mindtrace-v2-'+[Guid]::NewGuid().ToString('N')
  $pipe=[IO.Pipes.NamedPipeServerStream]::new($name,[IO.Pipes.PipeDirection]::Out,1,[IO.Pipes.PipeTransmissionMode]::Byte,[IO.Pipes.PipeOptions]::Asynchronous,4096,4096,$security)
  return @{Stream=$pipe;Path=('\\.\pipe\'+$name)}
}
function Write-V2PasswordPipe($Stream,[string]$Password,[int]$TimeoutMs=5000) {
 if($TimeoutMs -lt 1 -or $TimeoutMs -gt 5000){throw 'V2_PIPE_DEADLINE_REJECTED'}
 $bytes=[Text.Encoding]::UTF8.GetBytes($Password+"`n")
 try{if(-not [MindTraceV2Process]::Wait($Stream.WriteAsync($bytes,0,$bytes.Length),$TimeoutMs)){throw 'V2_PASSWORD_PIPE_WRITE_TIMEOUT_OR_FAILURE'}}finally{[Array]::Clear($bytes,0,$bytes.Length)}
}
