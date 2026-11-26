# No child processes or credentials are accessed when dot-sourced.
. (Join-Path $PSScriptRoot 'postgres-v2-files.ps1')
if(-not ('MindTraceV2Process' -as [type])){Add-Type -Path (Join-Path $PSScriptRoot 'postgres-v2-process.cs')}
function New-V2ProcessInfo([string]$File,[string]$Arguments,[string]$Root) {
 $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$File;$info.Arguments=$Arguments;$info.WorkingDirectory=$Root
 foreach($key in @($info.EnvironmentVariables.Keys)){if([string]$key -notin @('PATH','Path','SystemRoot','WINDIR','COMSPEC','ComSpec','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','PATHEXT','ProgramFiles','ProgramFiles(x86)','ProgramW6432')){$info.EnvironmentVariables.Remove($key)}}
 return $info
}
function Invoke-V2Bounded([Diagnostics.ProcessStartInfo]$Info,[string]$InputText,[bool]$Capture=$true,[bool]$KillTree=$false,[int]$ExitMs=120000,[int]$TotalMs=130000,[scriptblock]$OnResult=$null) {
 $r=[MindTraceV2Process]::Run($Info,$InputText,$Capture,$KillTree,$ExitMs,5000,3000,$TotalMs)
 if($OnResult){
  $safe=@{exitCode=$r.ExitCode;processFailure=$r.Failure;errorCategory=$(if($r.Failure){'communication_failed'}else{$null})}
  foreach($line in @($r.Output -split "`n")){try{$record=$line|ConvertFrom-Json -ErrorAction Stop}catch{continue}
   if($record.stage -ceq 'instance_identity'){foreach($key in @('hostMatch','portMatch','databaseMatch','dataDirectoryMatch','versionMatch','encodingMatch','systemIdentifierChecked','systemIdentifierMatch')){if($record.status -ceq 'start'){$safe.Remove($key)}elseif($record.$key -is [bool]){$safe[$key]=$record.$key}}}
   if($record.status -ceq 'failed' -and $record.errorCategory -cin @('module_load_failed','payload_invalid','authentication_failed','connection_failed','sql_failed','identity_mismatch','communication_failed','tool_failed')){
    $safe.errorCategory=$record.errorCategory
    foreach($key in @('failureStage','lastSuccessfulStage')){if($record.$key -cin @('module_load','payload_validation','connection_open','readonly_transaction_start','instance_identity','target_database_check','migration_registry_check','table_count_check','connection_close')){$safe[$key]=$record.$key}}
    if($record.sqlState -cin @('28P01','28000','08000','08001','08003','08006','08004','08007','08P01','3D000','42501','42601','42703','42P01','57014','53300','57P03','25006','25P02')){$safe['sqlState']=$record.sqlState}
    if($record.identityPassed -is [bool]){$safe['identityPassed']=$record.identityPassed}
    foreach($key in @('hostMatch','portMatch','databaseMatch','dataDirectoryMatch','versionMatch','encodingMatch','systemIdentifierChecked','systemIdentifierMatch')){if($record.$key -is [bool]){$safe[$key]=$record.$key}}
    break
   }
  }
  & $OnResult $safe |Out-Null
 }
 if($r.Failure){throw $r.Failure};return $r.Output
}
function Get-V2RemainingMs($Clock,[int]$Total,[int]$Phase){return [Math]::Max(0,[Math]::Min($Phase,$Total-[int]$Clock.ElapsedMilliseconds))}
function Write-V2AtomicJson([string]$Path,$Value) {
 $Path=Get-V2SafeFileTarget $Path
 if($Path -cnotmatch '^D:\\Projects\\AI-Mood-Journal\\\.tmp\\postgres-v2-(?:recovery-)?[a-f0-9]{32}\\(?:result\.json|[0-9]+-[a-f0-9]{32}\.event\.json)$'){throw 'V2_EVIDENCE_SCOPE_REJECTED'}
 $parent=[IO.Path]::GetDirectoryName($Path);$replaceExisting=[IO.File]::Exists($Path)
 $pending=Join-Path $parent ([Guid]::NewGuid().ToString('N')+'.pending')
 $created=$false;$stream=$null;$bytes=[Text.Encoding]::UTF8.GetBytes(($Value|ConvertTo-Json -Depth 9))
 try{$stream=[IO.FileStream]::new($pending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);$created=$true;$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true);$stream.Dispose();$stream=$null;Complete-V2AtomicFile $pending $Path $replaceExisting}finally{if($stream){$stream.Dispose()};[Array]::Clear($bytes,0,$bytes.Length);if($created -and [IO.File]::Exists($pending)){[IO.File]::Delete($pending)}}
}
function Invoke-V2PgCtl([string]$Action) {
 if($Action -cnotin @('start','stop','status')){throw 'V2_PGCTL_ACTION_REJECTED'}
 $data='D:\MindTraceLocal\postgres16-feedback-v2\data';$root='D:\Projects\AI-Mood-Journal'
 $args=$Action+' -D "'+$data+'"'
 if($Action -ceq 'start'){$args+=' -s -l "D:\MindTraceLocal\postgres16-feedback-v2\server.log" -o "-h 127.0.0.1 -p 55433 -c data_directory=D:/MindTraceLocal/postgres16-feedback-v2/data -c hba_file=D:/MindTraceLocal/postgres16-feedback-v2/data/pg_hba.conf -c ident_file=D:/MindTraceLocal/postgres16-feedback-v2/data/pg_ident.conf -c log_statement=none -c log_min_error_statement=panic -c log_parameter_max_length=0 -c log_parameter_max_length_on_error=0" -w -t 20'}
 if($Action -ceq 'stop'){$args+=' -s -m fast -w -t 20'}
 # No captured stdout/stderr: no EOF wait can depend on postgres staying alive.
 [void](Invoke-V2Bounded (New-V2ProcessInfo 'D:\MindTraceLocal\postgres16-test\pgsql\bin\pg_ctl.exe' $args $root) '' $false $false 30000 35000)
}
