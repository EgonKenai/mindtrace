import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
const launcher = readFileSync("scripts/run-postgres-session-local.ps1", "utf8");
it("read-only mode is exclusive, stops before browser and contains no automatic mutation", () => {
  expect(launcher).toContain("READ_ONLY_MODE_MUST_BE_EXCLUSIVE");
  expect(launcher).toContain("--diagnose-all-tests");
  expect(launcher).toContain("if (-not $VerifyCredentialsOnly)");
  expect(launcher).toContain("VERIFY_UNKNOWN_CREDENTIAL_STATE_FIRST");
  expect(launcher).toContain("INITIALIZE_ONLY_FIVE_CONFIRMED_FAILURES");
  expect(launcher).toContain("events.jsonl");
  expect(launcher).toContain("FailureStage");
  expect(launcher).toContain("LOCAL_TOOL_EXCEPTION");
});
if (process.platform === "win32") {
  it("distinguishes cancellation, mismatch and missing/crashed/unknown child outcomes without secrets", () => {
    const p = resolve("scripts/postgres-shared-test-password.ps1").replaceAll(
      "'",
      "''",
    );
    const script = `
$ErrorActionPreference='Stop'; . '${p}'
function Read-Host { param([string]$Prompt,[switch]$AsSecureString)
 if(-not $AsSecureString){if($mode -eq 'cancel'){return 'NO'};return 'INITIALIZE FIVE LOCAL TEST LOGINS'}
 $s=[Security.SecureString]::new();$text='synthetic-password-one';if($Prompt -match '^Confirm'){$text='synthetic-password-two'}
 foreach($c in $text.ToCharArray()){$s.AppendChar($c)};return $s
}
$mode='cancel';try{Read-MindTraceSharedTestPassword;$cancel='unexpected'}catch{$cancel=$_.Exception.Message}
$mode='mismatch';try{Read-MindTraceSharedTestPassword;$mismatch='unexpected'}catch{$mismatch=$_.Exception.Message}
$cases=@((Get-MindTraceInitializationOutcome 7 $null),(Get-MindTraceInitializationOutcome 0 $null),(Get-MindTraceInitializationOutcome 1 ([pscustomobject]@{passed=$false;state='outcome_unknown'})),(Get-MindTraceInitializationOutcome 0 ([pscustomobject]@{passed=$true;state='committed';rolesChanged=5})),(Get-MindTraceInitializationOutcome 7 ([pscustomobject]@{passed=$true;state='committed';rolesChanged=5})))
[pscustomobject]@{cancel=$cancel;mismatch=$mismatch;passed=@($cases|ForEach-Object{$_.passed})}|ConvertTo-Json -Compress
`;
    const output = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", timeout: 15000 },
    );
    expect(output).not.toContain("synthetic-password");
    const r = JSON.parse(output.replace(/^\uFEFF/, ""));
    expect(r.cancel).toBe("SHARED_PASSWORD_INITIALIZATION_DECLINED");
    expect(r.mismatch).toBe("SHARED_PASSWORD_MISMATCH");
    expect(r.passed).toEqual([false, false, false, true, false]);
  });
}
