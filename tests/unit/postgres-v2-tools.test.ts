import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
const require = createRequire(import.meta.url);
const p = require("../../scripts/postgres-test-targets.cjs");
const v2 = require("../../scripts/postgres-v2-bootstrap.cjs");
const hashes = require("../../scripts/postgres-feedback-migration.cjs")
  .hashes as string[][];
function fake(mode = "good") {
  let migrated = 0;
  const stages: Record<string, unknown>[] = [];
  const configs: Record<string, unknown>[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes("current_database() AS database"))
      return {
        rows: [
          {
            host: "127.0.0.1",
            port: mode === "old" ? 55432 : 55433,
            database: configs.at(-1)!.database,
            dataDirectory:
              mode === "old"
                ? "D:/MindTraceLocal/postgres16-test/data"
                : p.target("feedback-v2").dataDirectory,
            versionNumber: 160016,
            serverEncoding: "UTF8",
            admin: true,
          },
        ],
      };
    if (sql.includes("pg_control_system")) return { rows: [{ id: "12345" }] };
    if (sql.includes("pg_hba_file_rules")) return { rows: [{ n: 0 }] };
    if (sql.includes("pg_database")) return { rows: [{ present: false }] };
    if (sql.includes("INSERT INTO mindtrace_meta.schema_migrations")) {
      migrated++;
      if (mode === "partial" && migrated === 2)
        throw new Error("PRIVATE_PROVIDER_DETAIL");
      return { rows: [] };
    }
    if (sql.includes("SELECT checksum"))
      return { rows: [{ checksum: hashes[Number(params?.[0]) - 1][1] }] };
    if (sql.includes("ORDER BY version"))
      return {
        rows: hashes.map(([, checksum], i) => ({ version: i + 1, checksum })),
      };
    if (sql.includes("count(*)"))
      return { rows: [{ n: mode === "nonempty" ? 1 : 0 }] };
    return { rows: [] };
  });
  const create = vi.fn((c: Record<string, unknown>) => {
    configs.push(c);
    return {
      on: () => {},
      connect: async () => {
        if (mode === "connection") throw new Error("PRIVATE_CONNECTION_DETAIL");
      },
      query,
      end: vi.fn(async () => {}),
    };
  });
  return { create, query, configs, stages, migrated: () => migrated };
}
const secrets = Array.from({ length: 6 }, (_, i) => String(i).repeat(43));
describe("V2 local-only tool preparation", () => {
  it("V2 network policy permits only its own database and fixed local HTTPS", () => {
    const env = {
      MINDTRACE_PG_TEST_PROFILE: "feedback-v2",
      MINDTRACE_PG_V2_AUTHORIZATION: "LOCAL_FEEDBACK_V2_ONLY",
      MINDTRACE_PG_HOST: "127.0.0.1",
      MINDTRACE_PG_PORT: "55433",
      MINDTRACE_PG_DATABASE: "mindtrace_cn_feedback_test",
    };
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    try {
      const network = require("../../scripts/china-browser-network.cjs");
      expect(network.permitted([{ host: "127.0.0.1", port: 55433 }])).toBe(
        true,
      );
      expect(network.permitted([{ host: "127.0.0.1", port: 55432 }])).toBe(
        false,
      );
      expect(network.permitted([{ host: "example.com", port: 443 }])).toBe(
        false,
      );
      expect(network.permitted([{ host: "0.0.0.0", port: 55433 }])).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("a migration acknowledgment failure is recorded as unknown and never retried", async () => {
    const f = fake("partial");
    await expect(
      v2.bootstrap(f.create, {
        fresh: true,
        secrets,
        root: process.cwd(),
        report: (r: Record<string, unknown>) => f.stages.push(r),
      }),
    ).rejects.toThrow();
    expect(f.stages.at(-1)?.failure).toBe("V2_DATABASE_OUTCOME_UNKNOWN");
    expect(f.migrated()).toBe(2);
  });
  it("installs pinned migrations once, roles after 0003, and never connects legacy", async () => {
    const f = fake();
    const result = await v2.bootstrap(f.create, {
      fresh: true,
      secrets,
      root: process.cwd(),
      report: (r: Record<string, unknown>) => f.stages.push(r),
    });
    expect(result.clusterId).toBe("12345");
    expect(f.migrated()).toBe(4);
    expect(
      f.configs.every((c) => c.port === 55433 && c.host === "127.0.0.1"),
    ).toBe(true);
    const sql = f.query.mock.calls.map((c) => c[0]);
    expect(
      sql.findIndex((s) => s.startsWith("CREATE ROLE mindtrace_cn_feedback")),
    ).toBeGreaterThan(
      sql.findIndex((s) => s.includes("create_session_envelope")),
    );
    expect(JSON.stringify(f.stages)).not.toContain(secrets[0]);
  });
  it.each(["old", "partial", "nonempty"])(
    "fails closed for %s without retry",
    async (mode) => {
      const f = fake(mode);
      await expect(
        v2.bootstrap(f.create, {
          fresh: true,
          secrets,
          root: process.cwd(),
          report: (r: Record<string, unknown>) => f.stages.push(r),
        }),
      ).rejects.toThrow("V2_BOOTSTRAP_FAILED");
      expect(f.stages.at(-1)?.passed).toBe(false);
      if (mode === "partial") expect(f.migrated()).toBe(2);
    },
  );
  it("reuse refuses a different cluster identifier without creating roles or databases", async () => {
    const f = fake();
    await expect(
      v2.bootstrap(f.create, {
        fresh: false,
        secrets,
        clusterId: "wrong",
        root: process.cwd(),
      }),
    ).rejects.toThrow();
    expect(f.migrated()).toBe(0);
    expect(f.query.mock.calls.some((c) => c[0].startsWith("CREATE"))).toBe(
      false,
    );
  });
  it("a partial V2 environment cannot fall back to legacy", () => {
    expect(() =>
      p.selected({ MINDTRACE_PG_V2_AUTHORIZATION: "LOCAL_FEEDBACK_V2_ONLY" }),
    ).toThrow();
    expect(() => p.selected({ MINDTRACE_PG_PORT: "55433" })).toThrow();
  });
  it("connection failure closes the client and records only a fixed failure", async () => {
    const f = fake("connection");
    await expect(
      v2.bootstrap(f.create, {
        fresh: true,
        secrets,
        root: process.cwd(),
        report: (r: Record<string, unknown>) => f.stages.push(r),
      }),
    ).rejects.toThrow("V2_BOOTSTRAP_FAILED");
    expect(f.create.mock.results[0].value.end).toHaveBeenCalledOnce();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.stages.at(-1)?.stage).toBe("connect");
    expect(JSON.stringify(f.stages)).not.toContain("PRIVATE_CONNECTION_DETAIL");
  });
  it("a modified source hash stops before connecting or dispatching a migration", async () => {
    const f = fake();
    const read = vi
      .spyOn(fs, "readFileSync")
      .mockImplementation(() => "modified migration");
    try {
      await expect(
        v2.bootstrap(f.create, {
          fresh: true,
          secrets,
          root: process.cwd(),
          report: (r: Record<string, unknown>) => f.stages.push(r),
        }),
      ).rejects.toThrow("V2_BOOTSTRAP_FAILED");
      expect(f.create).not.toHaveBeenCalled();
      expect(f.stages.at(-1)?.stage).toBe("validate");
    } finally {
      read.mockRestore();
    }
  });
  it("launcher has explicit exclusive modes, pipe transport and no credential arguments", () => {
    const s = fs.readFileSync("scripts/run-postgres-feedback-v2.ps1", "utf8");
    for (const label of [
      "V2_EXPLICIT_SINGLE_MODE_REQUIRED",
      "V2_TARGET_EXISTS_NO_OVERWRITE",
      "V2_PORT_OCCUPIED",
      "V2_ALREADY_RUNNING",
      "WaitForConnectionAsync",
      "--auth=scram-sha-256",
      "--no-clean",
      "Write-V2Vault",
      "Read-V2Vault",
      "Invoke-V2PgCtl 'stop'",
    ])
      expect(s).toContain(label);
    expect(s).not.toContain("trust");
    expect(s).not.toMatch(/--password=|--pwfile=.*passwords/);
    expect(s).toContain("[MindTraceV2Process]::Run($info,$packet");
  });
  if (process.platform === "win32")
    it("PowerShell mode and vault-binding guards reject interrupted or mixed state offline", () => {
      const helper = path
        .resolve("scripts/postgres-v2-security.ps1")
        .replaceAll("'", "''");
      const command = `$ErrorActionPreference='Stop'; . '${helper}';
$cases=@(@($true,$false,$true,$false,$false),@($true,$false,$false,$true,$false),@($false,$true,$true,$false,$true),@($false,$true,$false,$false,$false));foreach($c in $cases){$rejected=$false;try{Assert-V2ModeState $c[0] $c[1] $c[2] $c[3] $c[4]}catch{$rejected=$true};if(-not $rejected){throw 'OFFLINE_STATE_NOT_REJECTED'}};
if(-not (Test-V2Acceptance $true $true $true $true)){throw 'OFFLINE_ACCEPTANCE_POSITIVE_FAILED'};for($i=0;$i -lt 4;$i++){$flags=@($true,$true,$true,$true);$flags[$i]=$false;if(Test-V2Acceptance $flags[0] $flags[1] $flags[2] $flags[3]){throw 'OFFLINE_INCOMPLETE_ACCEPTANCE_NOT_REJECTED'}};
$v=[pscustomobject]@{profile='feedback-v2';sid=(Get-V2Sid).Value;dataDirectory='D:/MindTraceLocal/postgres16-feedback-v2/data';status='ready';clusterId='12345';passwords=@(('a'*43),('b'*43),('c'*43),('d'*43),('e'*43),('f'*43))};Assert-V2VaultPayload $v;
foreach($field in @('profile','sid','dataDirectory','status','clusterId')){$before=$v.$field;$v.$field='untrusted';$rejected=$false;try{Assert-V2VaultPayload $v}catch{$rejected=$_.Exception.Message -ceq 'V2_VAULT_BINDING_REJECTED'};if(-not $rejected){throw 'OFFLINE_BINDING_NOT_REJECTED'};$v.$field=$before};Write-Output 'OFFLINE_V2_GUARDS_PASSED'`;
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { encoding: "utf8", timeout: 15000 },
      );
      expect(out.trim()).toBe("OFFLINE_V2_GUARDS_PASSED");
    });
  if (process.platform === "win32")
    it("real ACL and DPAPI rejection paths use synthetic data only", () => {
      const temp = fs.mkdtempSync(
        path.join(path.resolve(".tmp"), "v2-security-offline-"),
      );
      const helper = path
        .resolve("scripts/postgres-v2-security.ps1")
        .replaceAll("'", "''");
      try {
        const command = `$ErrorActionPreference='Stop'; . '${helper}'; $dir='${temp.replaceAll("'", "''")}'; Set-V2PrivateAcl $dir $true; $f=Join-Path $dir 'synthetic.dpapi'; $raw=[Text.Encoding]::UTF8.GetBytes('offline-only'); $encrypted=Protect-V2Bytes $raw;[IO.File]::WriteAllBytes($f,$encrypted);Set-V2PrivateAcl $f $false;Assert-V2PrivateAcl $f;
$rejected=$false;try{[void](Unprotect-V2Bytes ([byte[]]@(1,2,3)))}catch{$rejected=$_.Exception.Message -ceq 'V2_DPAPI_UNPROTECT_FAILED'};if(-not $rejected){throw 'OFFLINE_CORRUPTION_NOT_REJECTED'}
$rejected=$false;try{[void](Protect-V2Bytes $null)}catch{$rejected=$_.Exception.Message -ceq 'V2_DPAPI_PROTECT_FAILED'};if(-not $rejected){throw 'OFFLINE_PROTECT_FAILURE_NOT_REJECTED'}
$acl=[IO.File]::GetAccessControl($f);$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'),'Read','Allow'));[IO.File]::SetAccessControl($f,$acl);$rejected=$false;try{Assert-V2PrivateAcl $f}catch{$rejected=$_.Exception.Message -ceq 'V2_ACL_REJECTED'};if(-not $rejected){throw 'OFFLINE_ACL_NOT_REJECTED'};Write-Output 'OFFLINE_ACL_DPAPI_PASSED'`;
        const out = execFileSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", command],
          { encoding: "utf8", timeout: 20000 },
        );
        expect(out.trim()).toBe("OFFLINE_ACL_DPAPI_PASSED");
      } finally {
        const resolved = path.resolve(temp);
        if (!resolved.startsWith(path.resolve(".tmp") + path.sep))
          throw new Error("OFFLINE_CLEANUP_SCOPE_REJECTED");
        fs.rmSync(resolved, { recursive: true, force: true });
      }
    }, 25000);
  if (process.platform === "win32")
    it("real Windows CurrentUser DPAPI roundtrip and native CRT password-pipe transport, synthetic memory only", () => {
      const helper = path
        .resolve("scripts/postgres-v2-security.ps1")
        .replaceAll("'", "''");
      const command = `$ErrorActionPreference='Stop'; . '${helper}'; $bytes=[Text.Encoding]::UTF8.GetBytes('offline-synthetic'); $cipher=Protect-V2Bytes $bytes; $plain=Unprotect-V2Bytes $cipher; if([Text.Encoding]::UTF8.GetString($plain) -cne 'offline-synthetic'){throw 'OFFLINE_DPAPI_FAILED'}
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Threading.Tasks; using System.Runtime.InteropServices;
public static class MindTraceOfflinePipeProbe {
 [DllImport("msvcrt.dll",CallingConvention=CallingConvention.Cdecl)] static extern IntPtr fopen(string p,string m);
 [DllImport("msvcrt.dll",CallingConvention=CallingConvention.Cdecl)] static extern int fgetc(IntPtr f);
 [DllImport("msvcrt.dll",CallingConvention=CallingConvention.Cdecl)] static extern int fclose(IntPtr f);
 public static Task<bool> Read(string p) {return Task.Run(()=>{var f=fopen(p,"r");if(f==IntPtr.Zero)return false;try{var b=new StringBuilder();int c;while((c=fgetc(f))!=-1)b.Append((char)c);return b.ToString()=="offline-synthetic\\n";}finally{fclose(f);}});}
}
'@
$pipe=New-V2PasswordPipe;try{$wait=$pipe.Stream.WaitForConnectionAsync();$read=[MindTraceOfflinePipeProbe]::Read($pipe.Path);if(-not $wait.Wait(5000)){throw 'OFFLINE_PIPE_TIMEOUT'};$writer=[IO.StreamWriter]::new($pipe.Stream);$writer.WriteLine('offline-synthetic');$writer.Flush();$writer.Dispose();if(-not $read.Wait(5000) -or -not $read.Result){throw 'OFFLINE_PIPE_FAILED'};Write-Output 'OFFLINE_DPAPI_PIPE_PASSED'}finally{$pipe.Stream.Dispose();[Array]::Clear($bytes,0,$bytes.Length);[Array]::Clear($plain,0,$plain.Length);[Array]::Clear($cipher,0,$cipher.Length)}`;
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { encoding: "utf8", timeout: 25000 },
      );
      expect(out.trim()).toBe("OFFLINE_DPAPI_PIPE_PASSED");
    }, 30000);
});
