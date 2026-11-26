param([switch]$PlanOnly)
$ErrorActionPreference='Stop'
if(-not $PlanOnly){throw 'PLAN_ONLY_NO_LIVE_ADAPTER'}
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if($root -cne 'D:\Projects\AI-Mood-Journal'){throw 'FIXED_REPOSITORY_REQUIRED'}
$bin='D:\MindTraceLocal\postgres16-test\pgsql\bin'
$newRoot='D:\MindTraceLocal\postgres16-feedback-v2'
foreach($name in @('postgres.exe','psql.exe','pg_ctl.exe','initdb.exe')){
  $path=Join-Path $bin $name
  if(-not(Test-Path -LiteralPath $path -PathType Leaf) -or ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'EXISTING_BINARY_MISSING_OR_LINKED'}
}
foreach($directory in @('D:\MindTraceLocal','D:\MindTraceLocal\postgres16-test',$bin)){
  if((Get-Item -LiteralPath $directory).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'BINARY_PARENT_LINK_REJECTED'}
}
if(Test-Path -LiteralPath $newRoot){throw 'NEW_TARGET_ALREADY_EXISTS_STOP_NO_OVERWRITE'}
try{$listeners=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()}catch{throw 'LOCAL_PORT_INSPECTION_UNAVAILABLE_STOP'}
if(@($listeners | Where-Object Port -eq 55433).Count){throw 'NEW_TARGET_PORT_IN_USE'}
$hashes=[ordered]@{
 '0001_accounts_identity_journal.up.sql'='18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d'
 '0002_auth_storage.up.sql'='16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693'
 '0003_session_repository.up.sql'='05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa'
 '0004_entry_feedback.up.sql'='f7c24deba075a1051554493f59e75c967e01da9cf60d33173d281329b58f2300'
}
foreach($file in $hashes.Keys){if((Get-FileHash -LiteralPath (Join-Path $root "db\postgres\migrations\$file") -Algorithm SHA256).Hash.ToLowerInvariant() -cne $hashes[$file]){throw 'HISTORICAL_MIGRATION_HASH_MISMATCH'}}
if((Get-PSDrive D).Free -lt 4GB){throw 'INSUFFICIENT_D_DRIVE_HEADROOM'}
& node -e "process.stdout.write(JSON.stringify(require(process.argv[1]).plan(),null,2)+'\n')" (Join-Path $PSScriptRoot 'postgres-test-targets.cjs')
if($LASTEXITCODE -ne 0){throw 'OFFLINE_CLUSTER_PLAN_FAILED'}
