import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
const require = createRequire(import.meta.url);
const { inspect } = require("../../scripts/postgres-v2-inspect.cjs");
describe("V2 recovery preparation, no database connections", () => {
  it.each([true, false])(
    "inspection uses only fixed-target read-only queries, database exists=%s",
    async (exists) => {
      const calls: string[] = [];
      const configs: Record<string, unknown>[] = [];
      const result = await inspect(
        (c: Record<string, unknown>) => {
          configs.push(c);
          return {
            on: vi.fn(),
            connect: vi.fn(),
            end: vi.fn(),
            query: async (sql: string) => {
              calls.push(sql);
              expect(sql).toMatch(/^(SELECT|BEGIN READ ONLY|COMMIT)/);
              if (sql.includes("current_database"))
                return {
                  rows: [
                    {
                      database: c.database,
                      host: "127.0.0.1",
                      port: 55433,
                      dataDirectory:
                        "D:/MindTraceLocal/postgres16-feedback-v2/data",
                      versionNumber: 160016,
                      serverEncoding: "UTF8",
                    },
                  ],
                };
              return { rows: [{ present: exists, n: 0 }] };
            },
          };
        },
        Array(6).fill("x".repeat(43)),
      );
      expect(result.databaseExists).toBe(exists);
      expect(configs.every((c) => c.port === 55433)).toBe(true);
      expect(JSON.stringify(result)).not.toContain("x".repeat(43));
    },
  );
  it("journal rejects foreign paths and removes arbitrary sensitive record fields", () => {
    const { journal } = require("../../scripts/postgres-v2-evidence.cjs");
    expect(() =>
      journal(process.cwd(), "D:/MindTraceLocal/postgres16-test/data", "test"),
    ).toThrow();
    const dir = fs.mkdtempSync(path.resolve(".tmp", "postgres-v2-recovery-"));
    // The real format is a UUID-shaped run, not an arbitrary directory suffix.
    try {
      expect(() => journal(process.cwd(), dir, "test")).toThrow();
    } finally {
      fs.rmdirSync(dir);
    }
    const id = "a".repeat(32);
    const mock = vi
      .spyOn(fs, "lstatSync")
      .mockReturnValue({ isSymbolicLink: () => false } as fs.Stats);
    const exists = vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => {});
    const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {});
    try {
      const save = journal(
        process.cwd(),
        path.resolve(".tmp", `postgres-v2-recovery-${id}`),
        "bootstrap",
      );
      save({
        stage: "migration_1",
        passed: false,
        failure: "V2_DATABASE_OUTCOME_UNKNOWN",
        password: "SECRET",
        clusterId: "SECRET",
        prompt: "SECRET",
        hostMatch: false,
        systemIdentifierChecked: false,
      });
      const text = write.mock.calls[0][1] as string;
      expect(text).not.toContain("SECRET");
      expect(JSON.parse(text).stage).toBe("migration_1");
      expect(JSON.parse(text).hostMatch).toBe(false);
      expect(JSON.parse(text).systemIdentifierChecked).toBe(false);
      expect(rename).toHaveBeenCalledOnce();
    } finally {
      mock.mockRestore();
      exists.mockRestore();
      write.mockRestore();
      rename.mockRestore();
    }
  });
  it("recovery has no migration or password reset path and gates credential inspection separately", () => {
    const s = fs.readFileSync(
      "scripts/recover-postgres-feedback-v2.ps1",
      "utf8",
    );
    expect(s).not.toMatch(
      /Write-V2Vault|New-V2Passwords|ALTER ROLE|CREATE DATABASE|Stop-V2ChildTree/,
    );
    expect(s).toContain("V2_ORIGINAL_LAUNCHER_NOT_IDENTIFIABLE_MANUAL_REVIEW");
    expect(s).toContain("V2_CREDENTIAL_INSPECTION_AUTHORIZATION_REQUIRED");
    expect(s).toContain("V2_STOP_RECEIPT_REQUIRED");
    expect(s.indexOf("$handle.Kill()")).toBeLessThan(
      s.indexOf("Invoke-V2PgCtl 'stop'"),
    );
  });
  if (process.platform === "win32")
    it("native subprocess EOF, input, exit deadlines and noncaptured daemon-style calls are bounded", async () => {
      const ps = path
        .resolve("scripts/postgres-v2-process.ps1")
        .replaceAll("'", "''");
      const fixture = path.resolve("tests/fixtures/v2-process-child.cjs");
      const nativeDir = fs.mkdtempSync(
        path.resolve(".tmp", "v2-native-offline-"),
      );
      const nativeExe = path.join(nativeDir, "holder.exe");
      const nativeSource = path.resolve(
        "tests/fixtures/v2-inherited-handles.cs",
      );
      const command = `$ErrorActionPreference='Stop'; . '${ps}';
Add-Type -Path '${nativeSource}' -OutputAssembly '${nativeExe}' -OutputType ConsoleApplication;
function Hold([bool]$capture,[string]$want){$info=New-V2ProcessInfo '${nativeExe}' '' '${process.cwd().replaceAll("'", "''")}';$watch=[Diagnostics.Stopwatch]::StartNew();$r=[MindTraceV2Process]::Run($info,'',$capture,$false,1200,500,80,2500);if([string]$r.Failure -cne $want -or $watch.ElapsedMilliseconds -gt 1300){throw 'OFFLINE_NATIVE_HANDLE_EXPECTATION'}};
function Check([string]$mode,[bool]$capture,[string]$body,[int]$exitMs,[int]$inputMs,[string]$want){$info=New-V2ProcessInfo '${process.execPath.replaceAll("'", "''")}' ('"${fixture}" '+$mode) '${process.cwd().replaceAll("'", "''")}';$r=[MindTraceV2Process]::Run($info,$body,$capture,$false,$exitMs,$inputMs,80,2500);if([string]$r.Failure -cne $want){throw ('OFFLINE_EXPECTATION_'+$mode)}}
Hold $true 'V2_OUTPUT_TIMEOUT_OR_FAILURE';
Hold $false $null;
Check 'slow-exit' $true '' 50 500 'V2_PROCESS_EXIT_TIMEOUT';
Check 'blocked-input' $true ('x'*8388608) 1000 30 'V2_STDIN_TIMEOUT_OR_FAILURE';
Write-Output 'OFFLINE_BOUNDED_PROCESS_PASSED'`;
      try {
        const out = execFileSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", command],
          { encoding: "utf8", timeout: 20000 },
        );
        expect(out.trim()).toBe("OFFLINE_BOUNDED_PROCESS_PASSED");
      } finally {
        await new Promise((resolve) => setTimeout(resolve, 1700));
        if (fs.existsSync(nativeExe)) fs.unlinkSync(nativeExe);
        fs.rmdirSync(nativeDir);
      }
    }, 25000);
  if (process.platform === "win32")
    it("pipe write deadline and recovery identity guards use synthetic objects only", () => {
      const helper = path
        .resolve("scripts/postgres-v2-process.ps1")
        .replaceAll("'", "''");
      const security = path
        .resolve("scripts/postgres-v2-security.ps1")
        .replaceAll("'", "''");
      const recovery = path
        .resolve("scripts/postgres-v2-recovery.ps1")
        .replaceAll("'", "''");
      const command = `$ErrorActionPreference='Stop';. '${helper}';. '${security}';. '${recovery}';
Add-Type -TypeDefinition 'using System.Threading.Tasks; public class OfflineBlockedPipe { public Task WriteAsync(byte[] b,int o,int n){return new TaskCompletionSource<bool>().Task;} }';
$failed=$false;try{Write-V2PasswordPipe ([OfflineBlockedPipe]::new()) 'synthetic' 20}catch{$failed=$_.Exception.Message -ceq 'V2_PASSWORD_PIPE_WRITE_TIMEOUT_OR_FAILURE'};if(-not $failed){throw 'OFFLINE_PIPE_TIMEOUT_NOT_ENFORCED'};
$v=@{directory='D:/MindTraceLocal/postgres16-feedback-v2/data';port=55433;host='127.0.0.1';version='16';processMatches=$true;ownerMatches=$true;portMatches=$true};Assert-V2RecoveryIdentity $v;foreach($key in @('directory','port','host','version','processMatches','ownerMatches','portMatches')){$old=$v[$key];$v[$key]=$false;$failed=$false;try{Assert-V2RecoveryIdentity $v}catch{$failed=$true};if(-not $failed){throw 'OFFLINE_FOREIGN_INSTANCE_ACCEPTED'};$v[$key]=$old};Write-Output 'OFFLINE_RECOVERY_GUARDS_PASSED'`;
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { encoding: "utf8", timeout: 15000 },
      );
      expect(out.trim()).toBe("OFFLINE_RECOVERY_GUARDS_PASSED");
    }, 20000);
});
