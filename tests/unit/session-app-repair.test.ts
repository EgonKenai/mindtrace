import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const helper = readFileSync("scripts/postgres-session-app-repair.ps1", "utf8");
const launcher = readFileSync("scripts/run-postgres-session-local.ps1", "utf8");
function offline(mode: string) {
  if (
    !/^(success|decline|empty|cancel|unexpected|wrong-state|wrong-role|bad-target|reset-failure)$/.test(
      mode,
    )
  )
    throw new Error("INVALID_TEST_MODE");
  const command = `
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
. '${resolve("scripts/postgres-session-app-repair.ps1").replaceAll("'", "''")}'
$trace=[Collections.Generic.List[string]]::new()
$mode='${mode}'
function Write-Host { param([Parameter(ValueFromRemainingArguments=$true)]$Text) }
function Read-Host {
 param([string]$Prompt,[switch]$AsSecureString)
 if ($AsSecureString) {
   $trace.Add('hidden_new_input')
   $secret=[Security.SecureString]::new()
   foreach($character in 'synthetic-new-only'.ToCharArray()){ $secret.AppendChar($character) }
   $secret.MakeReadOnly(); return $secret
 }
 $trace.Add('explicit_confirmation')
 if ($mode -eq 'decline') { return 'NO' }
 if ($mode -eq 'empty') { return '' }
 if ($mode -eq 'cancel') { throw [System.OperationCanceledException]::new() }
 if ($mode -eq 'unexpected') { throw [System.InvalidOperationException]::new('OFFLINE_INPUT_FAILURE') }
 return 'RESET'
}
# The native command is replaced before ANY workflow invocation. No psql is run.
function Invoke-MindTraceSessionAppResetCommand {
 param([string]$Bin)
 $trace.Add('mock_native_reset')
 if ($mode -eq 'reset-failure') { return 1 }
 return 0
}
foreach ($key in @([Environment]::GetEnvironmentVariables('Process').Keys)) {
 if ([string]$key -like 'PG*') { [Environment]::SetEnvironmentVariable([string]$key,$null,'Process') }
}
$env:MINDTRACE_PG_AUTH_TEST_AUTHORIZATION='LOCAL_AUTH_BEHAVIOR_ONLY'
$env:MINDTRACE_PG_HOST='127.0.0.1'; $env:MINDTRACE_PG_PORT='55432'; $env:MINDTRACE_PG_DATABASE='mindtrace_schema_test'
$env:MINDTRACE_PG_TEST_ADMIN_PASSWORD='synthetic-admin-only'
$env:MINDTRACE_PG_APP_PASSWORD='synthetic-old-only'
if ($mode -eq 'bad-target') { $env:MINDTRACE_PG_HOST='production.invalid' }
$names=@('postgres','mindtrace_local_app_test','mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')
$rows=@(); for($i=0;$i -lt 6;$i++) {
 $status='not_attempted'; $code=$null
 if($i -eq 0){ $status='passed' }
 if($i -eq 1){ $status='failed'; $code='28P01' }
 $rows += [pscustomobject]@{role=$names[$i];status=$status;sqlState=$code}
}
if($mode -eq 'wrong-state'){ $rows[1].sqlState='42501' }
if($mode -eq 'wrong-role'){ $rows[1].role='postgres' }
$report=[pscustomobject]@{passed=$false;rows=$rows;failure=$null}
$result=@{}; $errorLabel=$null
try { Invoke-MindTraceSessionAppRepair -Report $report -Result $result -Bin 'D:\MindTraceLocal\postgres16-test\pgsql\bin' }
catch { $errorLabel=$_.Exception.Message }
[pscustomobject]@{Trace=@($trace);Result=$result;Error=$errorLabel;PasswordEnvironmentRemoved=($null -eq [Environment]::GetEnvironmentVariable('PGPASSWORD','Process') -and $null -eq [Environment]::GetEnvironmentVariable('PGCONNECT_TIMEOUT','Process'));NewAppOnly=($env:MINDTRACE_PG_APP_PASSWORD -eq 'synthetic-new-only');AdminUnchanged=($env:MINDTRACE_PG_TEST_ADMIN_PASSWORD -eq 'synthetic-admin-only')} | ConvertTo-Json -Depth 5 -Compress
`;
  const stdout = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", timeout: 15000 },
  );
  expect(stdout).not.toMatch(
    /synthetic-new-only|synthetic-admin-only|synthetic-old-only/,
  );
  return JSON.parse(stdout.replace(/^\uFEFF/, "")) as {
    Trace: string[];
    Result: Record<string, unknown>;
    Error: string | null;
    PasswordEnvironmentRemoved: boolean;
    NewAppOnly: boolean;
    AdminUnchanged: boolean;
  };
}

describe("explicit local app repair, with no real native/database execution", () => {
  it("requires current admin-pass/app-28P01 evidence before reset", () => {
    expect(helper).toContain("$Report.rows[1].sqlState -cne '28P01'");
    expect(launcher).toContain(
      "Test-MindTraceSessionAppRepairEvidence $report",
    );
    expect(launcher).toContain("RepairFailedAppPassword");
    expect(launcher).toContain("login-before-app-repair.json");
  });
  it("only the fixed app role can be changed; SQL privileges/migrations are not rewritten", () => {
    expect(helper.match(/\\password /g)).toHaveLength(1);
    expect(helper).toContain("\\password mindtrace_local_app_test");
    expect(helper).not.toMatch(
      /\\password postgres|CREATE ROLE|ALTER ROLE|GRANT /,
    );
    for (const guard of [
      "rolsuper OR rolbypassrls",
      "memberships IS DISTINCT FROM ARRAY['mindtrace_app']",
      "pg_shdepend",
      "pg_hba_file_rules",
      "current_setting('data_directory')",
      "pg_try_advisory_xact_lock",
      "count(*) FROM mindtrace_meta.schema_migrations)<>3",
      "mindtrace_auth.rate_limit_buckets",
      "pg_stat_activity",
      "--single-transaction",
      "ON_ERROR_STOP=1",
      "VERBOSITY=sqlstate",
      "SET LOCAL password_encryption='scram-sha-256'",
    ])
      expect(helper).toContain(guard);
  });
  it("immediate app verification precedes remaining diagnosis and all tests", () => {
    const index = launcher.indexOf(
      "$env:MINDTRACE_PG_APP_RESET_AUTHORIZATION='RESET_LOCAL_APP_ONLY'",
    );
    expect(index).toBeGreaterThan(
      launcher.indexOf("Invoke-MindTraceSessionAppRepair -Report"),
    );
    expect(launcher.indexOf("$run --app-only", index)).toBeLessThan(
      launcher.indexOf("$run --diagnose-remaining", index),
    );
    expect(launcher.indexOf("$run --diagnose-remaining", index)).toBeLessThan(
      launcher.indexOf("$result.TestsExecuted=1"),
    );
    expect(launcher).toContain(
      "APP_PASSWORD_VERIFICATION_FAILED_STOP_NO_RETRY",
    );
    expect(launcher).not.toContain("ResolveRemainingPasswords");
    expect(
      launcher.slice(
        launcher.indexOf("if ($RepairFailedAppPassword -and $initialCode"),
      ),
    ).not.toContain("--check-remaining");
  });
  it("native arguments have no password value or file and clean temporary auth", () => {
    expect(helper).not.toMatch(
      /--password=|--pwfile|Set-Content|WriteAllText|PGPASSFILE/,
    );
    expect(helper).toContain("'PGPASSWORD',$null,'Process'");
    expect(helper).toContain("ZeroFreeBSTR");
    expect(helper).toContain("-AsSecureString");
  });
  if (process.platform === "win32") {
    it("runs the existing confirmation-only entry without database or password access", () => {
      const output = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
function Read-Host { param([string]$Prompt,[switch]$AsSecureString); if($AsSecureString){throw 'PASSWORD_INPUT_FORBIDDEN'}; return 'RESET' }
function Invoke-MindTraceSessionAppRepair { throw 'REPAIR_FORBIDDEN' }
. '${resolve("scripts/postgres-session-app-repair.ps1").replaceAll("'", "''")}' -TestConfirmationOnly
`,
        ],
        { encoding: "utf8", timeout: 15000 },
      );
      expect(output).toContain("APP_REPAIR_CONFIRMATION_PASSED_NO_DATABASE");
      const entry = helper.slice(helper.indexOf("if ($TestConfirmationOnly)"));
      expect(entry).not.toMatch(
        /Invoke-MindTraceSessionAppRepair\b|psql|pg_ctl|AsSecureString|Environment/,
      );
      expect(launcher).toContain(
        "'LOCAL_APP_REPAIR_DECLINED','LOCAL_APP_REPAIR_CANCELLED'",
      );
    });
    it.each([
      ["decline", "LOCAL_APP_REPAIR_DECLINED"],
      ["empty", "LOCAL_APP_REPAIR_DECLINED"],
      ["cancel", "LOCAL_APP_REPAIR_CANCELLED"],
      ["unexpected", "OFFLINE_INPUT_FAILURE"],
    ])(
      "classifies confirmation %s without reaching password input",
      (mode, error) => {
        const r = offline(mode);
        expect(r.Error).toBe(error);
        expect(r.Trace).toEqual(["explicit_confirmation"]);
        expect(r.Result.AppResetConfirmed).toBeUndefined();
        expect(r.NewAppOnly).toBe(false);
      },
    );
    it("confirmation, mocked reset and hidden replacement occur in that order", () => {
      const r = offline("success");
      expect(r.Error).toBeNull();
      expect(r.Trace).toEqual([
        "explicit_confirmation",
        "mock_native_reset",
        "hidden_new_input",
      ]);
      expect(r.Result.AppPasswordResetCompleted).toBe(true);
      expect(
        r.PasswordEnvironmentRemoved && r.NewAppOnly && r.AdminUnchanged,
      ).toBe(true);
    });
    it.each([
      "decline",
      "wrong-state",
      "wrong-role",
      "bad-target",
      "reset-failure",
    ])("fails closed for %s without changing another password", (mode) => {
      const r = offline(mode);
      expect(r.Error).not.toBeNull();
      expect(r.NewAppOnly).toBe(false);
      expect(r.AdminUnchanged && r.PasswordEnvironmentRemoved).toBe(true);
      expect(r.Trace).not.toContain("hidden_new_input");
      if (mode !== "reset-failure")
        expect(r.Trace).not.toContain("mock_native_reset");
    });
  }
});
