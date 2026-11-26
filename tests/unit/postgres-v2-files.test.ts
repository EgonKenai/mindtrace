import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";

function offline(body: string) {
  const directory = path.resolve(
    ".tmp",
    `postgres-v2-recovery-${randomUUID().replaceAll("-", "")}`,
  );
  fs.mkdirSync(directory);
  const helper = path.resolve("scripts/postgres-v2-process.ps1");
  try {
    const command = `$ErrorActionPreference='Stop'; . '${helper.replaceAll("'", "''")}'; $dir='${directory.replaceAll("'", "''")}'; $target=Join-Path $dir 'result.json'; ${body}; Write-Output 'OFFLINE_ATOMIC_FILES_PASSED'`;
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { encoding: "utf8", timeout: 15000 },
    );
    expect(out.trim()).toBe("OFFLINE_ATOMIC_FILES_PASSED");
  } finally {
    if (
      path.dirname(directory) !== path.resolve(".tmp") ||
      !/^postgres-v2-recovery-[a-f0-9]{32}$/.test(path.basename(directory))
    )
      throw new Error("OFFLINE_CLEANUP_SCOPE_REJECTED");
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
describe("V2 atomic files, synthetic files only", () => {
  if (process.platform === "win32") {
    it("reproduces PS 5.1 ordinary null failure and verifies the typed-null replacement", () =>
      offline(`
$pending=Join-Path $dir ([Guid]::NewGuid().ToString('N')+'.pending');[IO.File]::WriteAllText($pending,'synthetic-new');[IO.File]::WriteAllText($target,'synthetic-old');
$rejected=$false;try{[IO.File]::Replace($pending,$target,$null)}catch{$rejected=$_.Exception.GetBaseException() -is [ArgumentException]};if(-not $rejected -or [IO.File]::ReadAllText($target) -cne 'synthetic-old'){throw 'NULL_BINDING_REPRO_FAILED'};
Complete-V2AtomicFile $pending $target $true;if([IO.File]::ReadAllText($target) -cne 'synthetic-new' -or [IO.File]::Exists($pending)){throw 'TYPED_NULL_REPLACE_FAILED'}
`));
    it("creates state once then replaces it repeatedly, including catch/finally-style saves", () =>
      offline(`
Write-V2AtomicJson $target @{stage='first';sequence=1};if((Get-Content -LiteralPath $target -Raw|ConvertFrom-Json).sequence -ne 1){throw 'FIRST_CREATE_FAILED'};
Write-V2AtomicJson $target @{stage='second';sequence=2};Write-V2AtomicJson $target @{stage='failure';sequence=3};Write-V2AtomicJson $target @{stage='completed';sequence=4};
if((Get-Content -LiteralPath $target -Raw|ConvertFrom-Json).sequence -ne 4 -or @(Get-ChildItem -LiteralPath $dir -Filter '*.pending').Count){throw 'REPEATED_SAVE_FAILED'}
`));
    it("rejects empty, relative, traversal, ADS, missing parent and out-of-scope targets without changing good state", () =>
      offline(`
Write-V2AtomicJson $target @{stage='preserved'};
$paths=@($null,'',' ','result.json','D:result.json',($target+':stream'),(Join-Path $dir '..\result.json'),(Join-Path $dir 'unrelated.json'),(Join-Path $dir 'missing\result.json'));
foreach($bad in $paths){$rejected=$false;try{Write-V2AtomicJson $bad @{stage='bad'}}catch{$rejected=$true};if(-not $rejected){throw 'INVALID_PATH_ACCEPTED'}};
if((Get-Content -LiteralPath $target -Raw|ConvertFrom-Json).stage -cne 'preserved' -or @(Get-ChildItem -LiteralPath $dir).Count -ne 1){throw 'INVALID_PATH_CHANGED_FILES'}
`));
    it("rejects a directory destination rather than overwriting it", () =>
      offline(`
[void][IO.Directory]::CreateDirectory($target);$rejected=$false;try{Write-V2AtomicJson $target @{stage='bad'}}catch{$rejected=$_.Exception.Message -ceq 'V2_ATOMIC_FILE_REQUIRED'};if(-not $rejected -or -not [IO.Directory]::Exists($target) -or @(Get-ChildItem -LiteralPath $dir -Filter '*.pending').Count){throw 'DIRECTORY_NOT_PROTECTED'}
`));
    it("preserves old state on replacement failure, cleans only its pending file, and can write after the fault clears", () =>
      offline(`
Write-V2AtomicJson $target @{stage='preserved'};$lock=[IO.FileStream]::new($target,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None);
try{$rejected=$false;try{Write-V2AtomicJson $target @{stage='not_committed'}}catch{$rejected=$true};if(-not $rejected){throw 'LOCKED_REPLACE_ACCEPTED'}}finally{$lock.Dispose()};
if((Get-Content -LiteralPath $target -Raw|ConvertFrom-Json).stage -cne 'preserved' -or @(Get-ChildItem -LiteralPath $dir -Filter '*.pending').Count){throw 'FAILURE_DAMAGED_STATE'};
Write-V2AtomicJson $target @{stage='recovered'};if((Get-Content -LiteralPath $target -Raw|ConvertFrom-Json).stage -cne 'recovered'){throw 'RECOVERY_SAVE_FAILED'}
`));
    it("never falls back to overwriting a raced first-create target or recreating a missing replacement target", () =>
      offline(`
$pending=Join-Path $dir ([Guid]::NewGuid().ToString('N')+'.pending');[IO.File]::WriteAllText($pending,'synthetic-new');[IO.File]::WriteAllText($target,'synthetic-other');
$rejected=$false;try{Complete-V2AtomicFile $pending $target $false}catch{$rejected=$true};if(-not $rejected -or [IO.File]::ReadAllText($target) -cne 'synthetic-other' -or -not [IO.File]::Exists($pending)){throw 'CREATE_RACE_OVERWRITE'};
$missing=Join-Path $dir 'missing.json';$rejected=$false;try{Complete-V2AtomicFile $pending $missing $true}catch{$rejected=$true};if(-not $rejected -or [IO.File]::Exists($missing) -or -not [IO.File]::Exists($pending)){throw 'REPLACE_FELL_BACK_TO_CREATE'}
`));
  }
  it("vault and evidence writers share the corrected commit helper without weakening recovery gates", () => {
    const security = fs.readFileSync(
      "scripts/postgres-v2-security.ps1",
      "utf8",
    );
    const process = fs.readFileSync("scripts/postgres-v2-process.ps1", "utf8");
    const files = fs.readFileSync("scripts/postgres-v2-files.ps1", "utf8");
    for (const source of [security, process]) {
      expect(source).toContain("Complete-V2AtomicFile");
      expect(source).toContain("[IO.FileMode]::CreateNew");
      expect(source).not.toContain("[IO.File]::Replace(");
    }
    expect(files).toContain("[NullString]::Value");
    expect(files).not.toContain("[IO.File]::Delete");
    const recovery = fs.readFileSync(
      "scripts/recover-postgres-feedback-v2.ps1",
      "utf8",
    );
    expect(recovery).toContain("V2_LAUNCHER_IDENTITY_UNPROVEN");
    expect(recovery).toContain(
      "Assert-V2NoController;[void](Get-V2RecoveryIdentity",
    );
  });
});
