import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { describe, it, expect } from "vitest";
const require = createRequire(import.meta.url);
const { bootstrap } = require("../../scripts/postgres-v2-bootstrap.cjs");
const { hashes } = require("../../scripts/postgres-feedback-migration.cjs");
async function simulate(mode = "good") {
  const calls: string[] = [];
  const events: Record<string, unknown>[] = [];
  let connections = 0,
    migrations = 0;
  const create = (config: Record<string, unknown>) => {
    connections++;
    const number = connections;
    expect(config.port).toBe(55433);
    expect(config.host).toBe("127.0.0.1");
    return {
      connect: async () => {},
      end: async () => {},
      on: () => {},
      query: async (sql: string, args?: number[]) => {
        calls.push(sql);
        if (sql.includes("current_database()"))
          return {
            rows: [
              {
                database: config.database,
                host: "127.0.0.1",
                port: 55433,
                dataDirectory: "D:/MindTraceLocal/postgres16-feedback-v2/data",
                versionNumber: 160016,
                serverEncoding: "UTF8",
                admin: true,
              },
            ],
          };
        if (sql.includes("pg_control_system"))
          return {
            rows: [
              {
                id: mode === "changed_cluster" && number === 2 ? "222" : "111",
              },
            ],
          };
        if (sql.includes("AS unexpected"))
          return { rows: [{ unexpected: mode === "dirty" ? 1 : 0 }] };
        if (sql.includes("SELECT EXISTS"))
          return { rows: [{ present: mode === "existing" }] };
        if (sql.startsWith("CREATE DATABASE") && mode === "unknown_create")
          throw Error("PRIVATE");
        if (sql.includes("INSERT INTO mindtrace_meta.schema_migrations")) {
          migrations++;
          if (mode === "partial" && migrations === 2) throw Error("PRIVATE");
        }
        if (sql.startsWith("SELECT checksum"))
          return { rows: [{ checksum: hashes[args![0] - 1][1] }] };
        if (sql.includes("ORDER BY version"))
          return {
            rows: hashes.map((h: string[], i: number) => ({
              version: i + 1,
              checksum: h[1],
            })),
          };
        return { rows: [{ n: 0 }] };
      },
    };
  };
  let result;
  let failed = false;
  try {
    result = await bootstrap(create, {
      resume: true,
      fresh: true,
      clusterId: null,
      secrets: Array(6).fill("x".repeat(43)),
      root: process.cwd(),
      report: (r: Record<string, unknown>) => events.push(r),
    });
  } catch {
    failed = true;
  }
  return { calls, events, failed, result, migrations };
}
describe("V2 prepared resume, mocked database only", () => {
  it("creates once, pins cluster across connections, migrates in order and only then creates logins", async () => {
    const r = await simulate();
    expect(r.failed).toBe(false);
    expect(r.result.clusterId).toBe("111");
    expect(r.migrations).toBe(4);
    expect(r.calls.filter((s) => s.startsWith("CREATE DATABASE"))).toHaveLength(
      1,
    );
    expect(
      r.calls.findIndex((s) =>
        s.startsWith("CREATE ROLE mindtrace_cn_feedback"),
      ),
    ).toBeGreaterThan(
      Math.max(
        ...r.calls.map((s, i) =>
          s.includes("INSERT INTO mindtrace_meta.schema_migrations") ? i : -1,
        ),
      ),
    );
    expect(JSON.stringify(r.events)).not.toContain("x".repeat(43));
  });
  it.each([
    "dirty",
    "existing",
    "changed_cluster",
    "unknown_create",
    "partial",
  ])("refuses %s without retry or cleanup", async (mode) => {
    const r = await simulate(mode);
    expect(r.failed).toBe(true);
    expect(
      r.calls.filter((s) => s.startsWith("CREATE DATABASE")).length,
    ).toBeLessThanOrEqual(1);
    expect(
      r.calls.some((s) => /^(DROP|DELETE|TRUNCATE|ALTER ROLE)/.test(s)),
    ).toBe(false);
    if (mode === "dirty" || mode === "existing")
      expect(r.calls.some((s) => s.startsWith("CREATE DATABASE"))).toBe(false);
    if (mode === "changed_cluster") expect(r.migrations).toBe(0);
    if (mode === "unknown_create" || mode === "partial") {
      expect(r.events.at(-1)?.failure).toBe("V2_DATABASE_OUTCOME_UNKNOWN");
      expect(r.events.at(-1)?.retryAllowed).toBe(false);
    }
  });
  it("launcher resume uses the existing guarded initializer branch, not a second initdb path", () => {
    const source = fs.readFileSync(
      "scripts/run-postgres-feedback-v2.ps1",
      "utf8",
    );
    expect(source).toContain("Assert-V2ResumeReceipt");
    expect(source).toContain("V2_RESUME_PREPARED_REQUIRED");
    expect(source).toContain("RESUME FEEDBACK V2");
    expect(source).toMatch(
      /if\(\$Initialize\)\{\s+Stage 'generate_credentials'/,
    );
    expect(source.indexOf("Assert-V2ResumeReceipt")).toBeLessThan(
      source.indexOf("Invoke-V2PgCtl 'start'"),
    );
    expect(source).toContain("[IO.FileShare]::None");
  });
  if (process.platform === "win32")
    it("accepts only successful absent-database prepared receipts", () => {
      const helper = path.resolve("scripts/postgres-v2-security.ps1");
      const command = `$ErrorActionPreference='Stop';. '${helper}';$json='{"stage":"completed","passed":true,"stopped":true,"failure":null,"credentialState":"prepared","databaseInspection":{"stage":"readonly_inspection","databaseExists":false,"registrations":[],"counts":{},"migrationAction":"none","clusterBinding":"prepared_not_bound"},"childResult":{"exitCode":0,"processFailure":null,"errorCategory":null,"systemIdentifierChecked":false,"hostMatch":true,"portMatch":true,"databaseMatch":true,"dataDirectoryMatch":true,"versionMatch":true,"encodingMatch":true}}';$r=$json|ConvertFrom-Json;Assert-V2ResumeReceipt $r;foreach($key in @('passed','stopped','credentialState')){$r=$json|ConvertFrom-Json;$r.$key='untrusted';$rejected=$false;try{Assert-V2ResumeReceipt $r}catch{$rejected=$true};if(-not $rejected){throw 'BAD_RECEIPT_ACCEPTED'}};$r=$json|ConvertFrom-Json;$r.databaseInspection.databaseExists=$true;$rejected=$false;try{Assert-V2ResumeReceipt $r}catch{$rejected=$true};if(-not $rejected){throw 'EXISTING_DB_ACCEPTED'};Write-Output 'OFFLINE_RECEIPT_PASSED'`;
      expect(
        execFileSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", command],
          { encoding: "utf8", timeout: 15000 },
        ).trim(),
      ).toBe("OFFLINE_RECEIPT_PASSED");
    }, 20000);
});
