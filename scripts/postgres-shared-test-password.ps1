function Get-MindTraceInitializationOutcome($ExitCode, $Report) {
  if ($null -eq $Report) { return @{passed=$false;category='INITIALIZATION_RESULT_MISSING_UNKNOWN_STATE'} }
  if ($ExitCode -eq 0 -and $Report.passed -eq $true -and $Report.state -ceq 'committed' -and $Report.rolesChanged -eq 5) { return @{passed=$true;category='committed'} }
  return @{passed=$false;category='INITIALIZATION_NOT_CONFIRMED_VERIFY_ONLY_NEXT'}
}
function Read-MindTraceSharedTestPassword([scriptblock]$Checkpoint) {
  if($Checkpoint){ & $Checkpoint 'initialization_authorization' }
  if ((Read-Host 'Type INITIALIZE FIVE LOCAL TEST LOGINS to approve changing ONLY the five test passwords') -cne 'INITIALIZE FIVE LOCAL TEST LOGINS') { throw 'SHARED_PASSWORD_INITIALIZATION_DECLINED' }
  $first=$null; $second=$null; $a=[IntPtr]::Zero; $b=[IntPtr]::Zero
  try {
    if($Checkpoint){ & $Checkpoint 'shared_password_input' }
    $first=Read-Host 'NEW shared test password (16-128 printable ASCII characters, no spaces)' -AsSecureString
    $second=Read-Host 'Confirm NEW shared test password' -AsSecureString
    if($Checkpoint){ & $Checkpoint 'secure_string_conversion' }
    $a=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($first); $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($second)
    $value=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($a); $confirmation=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)
    if ($value -cne $confirmation) { throw 'SHARED_PASSWORD_MISMATCH' }
    if ($value -cnotmatch '^[\x21-\x7e]{16,128}$') { throw 'SHARED_PASSWORD_FORMAT_REJECTED' }
    if ($value -ceq $env:MINDTRACE_PG_TEST_ADMIN_PASSWORD) { throw 'ADMIN_PASSWORD_REUSE_REJECTED' }
    if($Checkpoint){ & $Checkpoint 'shared_password_process_assignment' }
    $mapping=Get-MindTraceAuthPasswordRoles
    foreach($key in @($mapping.Keys | Select-Object -Skip 1)){[Environment]::SetEnvironmentVariable($key,$value,'Process')}
  } finally {
    $value=$null;$confirmation=$null
    if($a -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($a)}
    if($b -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)}
    if($first){$first.Dispose()};if($second){$second.Dispose()}
  }
}
