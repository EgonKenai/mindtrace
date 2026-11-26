param([switch]$AuthorizeLocalDatabase)
$ErrorActionPreference='Stop'
if(-not $AuthorizeLocalDatabase){throw 'LOCAL_FEEDBACK_TEST_AUTHORIZATION_REQUIRED'}
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if($root -cne 'D:\Projects\AI-Mood-Journal'){throw 'FIXED_ROOT_REQUIRED'}
$hash=(Get-FileHash -LiteralPath (Join-Path $root 'db/postgres/migrations/0004_entry_feedback.up.sql') -Algorithm SHA256).Hash.ToLowerInvariant()
# Only this child process loses connection overrides; never alter persistent settings.
$start=[Diagnostics.ProcessStartInfo]::new()
$start.FileName='D:\MindTraceLocal\postgres16-test\pgsql\bin\psql.exe'
$start.UseShellExecute=$false
foreach($key in @($start.EnvironmentVariables.Keys)){if([string]$key -like 'PG*'){$start.EnvironmentVariables.Remove($key)}}
$start.Arguments='-X -W -h 127.0.0.1 -p 55432 -U postgres -d mindtrace_schema_test -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -c "SET mindtrace.allow_feedback_test=''yes''" -c "SET mindtrace.feedback_test_checksum='''+$hash+'''" -f "'+(Join-Path $root 'tests/postgres/feedback.test.sql')+'"'
$process=[Diagnostics.Process]::Start($start)
$process.WaitForExit()
if($process.ExitCode -ne 0){throw 'FEEDBACK_SQL_SMOKE_FAILED_NO_RETRY'}
Write-Host 'FEEDBACK_SQL_SMOKE_PASSED'
