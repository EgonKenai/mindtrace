import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
const helper = readFileSync(
  "scripts/postgres-session-remaining-repair.ps1",
  "utf8",
);
const launcher = readFileSync("scripts/run-postgres-session-local.ps1", "utf8");
function simulate(mode: string) {
  if (
    !/^(success|decline|wrong-code|protected-failure|native-failure|already-passed)$/.test(
      mode,
    )
  )
    throw new Error("INVALID_FIXTURE");
  const imports = [
    "postgres-auth-launch-config",
    "postgres-session-app-repair",
    "postgres-session-remaining-repair",
  ]
    .map((f) => `. '${resolve(`scripts/${f}.ps1`).replaceAll("'", "''")}'`)
    .join("\n");
  return JSON.parse(
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
$ErrorActionPreference='Stop'
${imports}
$mode='${mode}'; $trace=[Collections.Generic.List[string]]::new()
function Write-Host { param([Parameter(ValueFromRemainingArguments=$true)]$Text) }
function Read-Host {
 param([string]$Prompt,[switch]$AsSecureString)
 if($AsSecureString){ $s=[Security.SecureString]::new(); foreach($c in 'synthetic-shared'.ToCharArray()){$s.AppendChar($c)}; $s.MakeReadOnly(); return $s }
 if($mode -eq 'decline'){ return 'NO' }
 if($Prompt -notmatch '^Type RESET ([a-z_]+) '){ throw 'BAD_PROMPT' }; $trace.Add('confirmed:'+$matches[1]); return 'RESET '+$matches[1]
}
function Invoke-MindTraceRemainingResetCommand {
 param([string]$Bin,[string]$Login)
 $trace.Add('mock_reset:'+$Login)
 if($mode -eq 'native-failure'){ return 1 }; return 0
}
foreach($k in @([Environment]::GetEnvironmentVariables('Process').Keys)){if([string]$k -like 'PG*'){[Environment]::SetEnvironmentVariable([string]$k,$null,'Process')}}
$env:MINDTRACE_PG_AUTH_TEST_AUTHORIZATION='LOCAL_AUTH_BEHAVIOR_ONLY';$env:MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION='RESET_REMAINING_LOCAL_ONLY'
$env:MINDTRACE_PG_HOST='127.0.0.1';$env:MINDTRACE_PG_PORT='55432';$env:MINDTRACE_PG_DATABASE='mindtrace_schema_test'
$mapping=Get-MindTraceAuthPasswordRoles; foreach($k in $mapping.Keys){[Environment]::SetEnvironmentVariable($k,'synthetic-existing','Process')}
$rows=@();$i=0;foreach($role in $mapping.Values){$rows += [pscustomobject]@{role=$role;status=$(if($i -lt 2){'passed'}else{'failed'});sqlState=$(if($i -lt 2){$null}else{'28P01'})};$i++}
if($mode -eq 'wrong-code'){$rows[2].sqlState='42501'}
if($mode -eq 'protected-failure'){$rows[1].status='failed';$rows[1].sqlState='28P01'}
if($mode -eq 'already-passed'){$rows[2].status='passed';$rows[2].sqlState=$null}
$report=[pscustomobject]@{passed=$false;rows=$rows};$result=@{RemainingPasswordsReset=@()};$failure=$false
try{ foreach($role in @(Get-MindTraceFailedRemainingRoles $report)) { Invoke-MindTraceRemainingPasswordRepair -Report $report -Result $result -Bin 'D:\MindTraceLocal\postgres16-test\pgsql\bin' -Login $role } }catch{$failure=$true}
$changed=0;foreach($k in @($mapping.Keys | Select-Object -Skip 2)){if([Environment]::GetEnvironmentVariable($k,'Process') -eq 'synthetic-shared'){$changed++}}
[pscustomobject]@{Failed=$failure;Trace=@($trace);Changed=$changed;ProtectedUnchanged=($env:MINDTRACE_PG_TEST_ADMIN_PASSWORD -eq 'synthetic-existing' -and $env:MINDTRACE_PG_APP_PASSWORD -eq 'synthetic-existing');TemporaryAuthCleared=($null -eq [Environment]::GetEnvironmentVariable('PGPASSWORD','Process') -and $null -eq [Environment]::GetEnvironmentVariable('PGCONNECT_TIMEOUT','Process'))} | ConvertTo-Json -Depth 4 -Compress
`,
      ],
      { encoding: "utf8", timeout: 15000 },
    ).replace(/^\uFEFF/, ""),
  ) as {
    Failed: boolean;
    Trace: string[];
    Changed: number;
    ProtectedUnchanged: boolean;
    TemporaryAuthCleared: boolean;
  };
}
it("scopes remaining repair separately and retains all browser assertions", () => {
  expect(launcher).toContain("SELECT_ONE_PASSWORD_REPAIR_SCOPE");
  expect(launcher).toContain("login-before-remaining-repair.json");
  expect(launcher).toContain("$run --check-remaining $role");
  expect(
    launcher.indexOf("REMAINING_PASSWORD_VERIFICATION_FAILED_STOP_NO_RETRY"),
  ).toBeLessThan(launcher.indexOf("$result.TestsExecuted=1"));
  expect(helper).toContain("Get-MindTraceSessionAppRepairGuardSql");
  expect(helper).toContain("Get-MindTraceRemainingResetSql $Login");
  expect(helper).toContain("--single-transaction");
  expect(helper).not.toMatch(
    /ALTER ROLE|CREATE ROLE|GRANT |Set-Content|WriteAllText/,
  );
});
if (process.platform === "win32") {
  it("confirms and updates all four simulated roles with the same in-memory password only", () => {
    const r = simulate("success");
    expect(r.Failed).toBe(false);
    expect(r.Changed).toBe(4);
    expect(r.Trace).toHaveLength(8);
    expect(r.ProtectedUnchanged && r.TemporaryAuthCleared).toBe(true);
  });
  it("does not reset a remaining role whose fresh login already passed", () => {
    const r = simulate("already-passed");
    expect(r.Failed).toBe(false);
    expect(r.Changed).toBe(3);
    expect(r.Trace.join(" ")).not.toContain("mindtrace_local_identity_test");
  });
  it.each(["decline", "wrong-code", "protected-failure", "native-failure"])(
    "fails closed on %s",
    (mode) => {
      const r = simulate(mode);
      expect(r.Failed).toBe(true);
      expect(r.Changed).toBe(0);
      expect(r.ProtectedUnchanged && r.TemporaryAuthCleared).toBe(true);
    },
  );
}
