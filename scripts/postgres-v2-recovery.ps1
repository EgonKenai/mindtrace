# Dot-source helpers only; live inspection is performed by the separate explicit entry.
function Assert-V2RecoveryIdentity($Snapshot) {
 if($Snapshot.directory -cne 'D:/MindTraceLocal/postgres16-feedback-v2/data' -or $Snapshot.port -ne 55433 -or $Snapshot.host -cne '127.0.0.1' -or $Snapshot.version -cne '16' -or -not $Snapshot.processMatches -or -not $Snapshot.ownerMatches -or -not $Snapshot.portMatches){throw 'V2_RECOVERY_IDENTITY_UNPROVEN'}
}
function Get-V2RecoveryProcesses {
 return @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe' OR Name='node.exe' OR Name='pg_ctl.exe' OR Name='postgres.exe'" -OperationTimeoutSec 5)
}
function Find-V2Controllers($Processes) {
 # Conservative candidates: an unprovable invocation must block, not look absent.
 return @($Processes|Where-Object {$_.CommandLine -match '(?i)run-postgres-feedback-v2\.ps1|postgres-v2-bootstrap\.cjs|run-china-browser\.cjs' -or ($_.Name -eq 'pg_ctl.exe' -and ($_.CommandLine -replace '\\','/') -match '(?i)postgres16-feedback-v2')})
}
function Get-V2RecoveryIdentity($Processes) {
 $data='D:\MindTraceLocal\postgres16-feedback-v2\data'
 foreach($path in @('D:\MindTraceLocal','D:\MindTraceLocal\postgres16-feedback-v2',$data)){if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_RECOVERY_LINK_REJECTED'}}
 $lines=[IO.File]::ReadAllLines((Join-Path $data 'postmaster.pid'))
 if($lines.Count -lt 6 -or $lines[0] -notmatch '^[1-9][0-9]*$' -or ($lines[1] -replace '\\','/') -cne 'D:/MindTraceLocal/postgres16-feedback-v2/data' -or $lines[3] -cne '55433'){throw 'V2_RECOVERY_PID_FILE_REJECTED'}
 $server=@($Processes|Where-Object ProcessId -eq ([int]$lines[0]))
 if($server.Count -ne 1){throw 'V2_RECOVERY_SERVER_UNPROVEN'}
 $s=$server[0];$command=$s.CommandLine -replace '\\','/'
 $owner=Invoke-CimMethod -InputObject $s -MethodName GetOwnerSid -OperationTimeoutSec 5
 $listeners=@(Get-NetTCPConnection -State Listen -LocalPort 55433 -ErrorAction Stop)
 $snapshot=@{directory=$lines[1] -replace '\\','/';host='127.0.0.1';port=[int]$lines[3];version=([IO.File]::ReadAllText((Join-Path $data 'PG_VERSION'))).Trim();serverPid=[int]$lines[0];processMatches=(($s.ExecutablePath -replace '\\','/') -ieq 'D:/MindTraceLocal/postgres16-test/pgsql/bin/postgres.exe' -and $command -match '(?i)(?:^|\s)-D\s+\x22?D:/MindTraceLocal/postgres16-feedback-v2/data(?:\x22|\s|$)');ownerMatches=($owner.ReturnValue -eq 0 -and $owner.Sid -ceq (Get-V2Sid).Value);portMatches=($listeners.Count -eq 1 -and $listeners[0].LocalAddress -ceq '127.0.0.1' -and $listeners[0].OwningProcess -eq [int]$lines[0])}
 Assert-V2RecoveryIdentity $snapshot
 $version=Invoke-V2Bounded (New-V2ProcessInfo 'D:\MindTraceLocal\postgres16-test\pgsql\bin\postgres.exe' '--version' 'D:\Projects\AI-Mood-Journal') ''
 if($version -notmatch '16\.16\b'){throw 'V2_BINARY_VERSION_REJECTED'}
 return $snapshot
}
function Assert-V2NoController {
 if(@(Find-V2Controllers (Get-V2RecoveryProcesses)).Count){throw 'V2_CONTROLLER_STILL_PRESENT_MANUAL_REVIEW'}
}
