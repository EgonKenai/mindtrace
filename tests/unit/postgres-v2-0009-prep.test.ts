import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const profiles = require("../../scripts/postgres-test-targets.cjs");
const v2 = require("../../scripts/postgres-v2-bootstrap.cjs");
const verify0009 = require("../../scripts/postgres-v2-verify-0009.cjs");

const secrets = Array.from({ length: 6 }, (_, i) => String(i).repeat(43));

function createUpgradeFrom8Mock() {
  const allHashes = v2.allHashes as Array<[string, string]>;
  let registeredCount = 8;
  let appliedMigrations = 0;
  const queries: string[] = [];
  const configs: Array<Record<string, unknown>> = [];
  const stages: Array<Record<string, unknown>> = [];

  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    queries.push(sql);
    if (sql.includes("current_database() AS database")) {
      return {
        rows: [
          {
            host: "127.0.0.1",
            port: 55433,
            database: configs.at(-1)!.database,
            dataDirectory: profiles.target("feedback-v2").dataDirectory,
            versionNumber: 160016,
            serverEncoding: "UTF8",
            admin: true,
          },
        ],
      };
    }
    if (sql.includes("pg_control_system")) return { rows: [{ id: "12345" }] };
    if (sql.includes("pg_hba_file_rules")) return { rows: [{ n: 0 }] };
    if (sql.includes("INSERT INTO mindtrace_meta.schema_migrations")) {
      appliedMigrations++;
      registeredCount = 9;
      return { rows: [] };
    }
    if (sql.includes("SELECT checksum")) {
      const version = Number(params?.[0]);
      return { rows: [{ checksum: allHashes[version - 1][1] }] };
    }
    if (sql.includes("ORDER BY version")) {
      return {
        rows: allHashes
          .slice(0, registeredCount)
          .map(([, checksum], i) => ({ version: i + 1, checksum })),
      };
    }
    if (sql.includes("count(*)")) return { rows: [{ n: 0 }] };
    return { rows: [] };
  });

  const createClient = vi.fn((config: Record<string, unknown>) => {
    configs.push(config);
    return {
      on: () => {},
      connect: async () => {},
      query,
      end: vi.fn(async () => {}),
    };
  });

  return {
    createClient,
    queries,
    configs,
    stages,
    appliedMigrations: () => appliedMigrations,
  };
}

describe("P2-C V2 0009 upgrade and verification prep (offline)", () => {
  it("pins 0009 SHA-256, verifies 9 sources, and rejects invalid target versions", () => {
    expect(v2.allHashes).toHaveLength(9);
    expect(v2.allHashes[8][0]).toBe(
      "0009_reports_entitlements_feature_flags.up.sql",
    );

    const sources = v2.verifySources(process.cwd(), { targetVersion: 9 });
    expect(sources).toHaveLength(9);
    expect(sources[8]).toContain("CREATE TABLE mindtrace.monthly_reports");

    expect(() =>
      v2.verifySources(process.cwd(), { targetVersion: 10 }),
    ).toThrow("V2_TARGET_VERSION_REJECTED");

    const cliOut = execFileSync(
      process.execPath,
      [
        path.join(process.cwd(), "scripts/postgres-v2-bootstrap.cjs"),
        "--check-sources",
        "--target-version=9",
      ],
      { encoding: "utf8" },
    );
    expect(cliOut.trim()).toBe("V2_SOURCES_VERIFIED");
  });

  it("simulates schema 8 -> 9 upgrade offline, applying migration 9 once and checking 0009 tables empty", async () => {
    const mock = createUpgradeFrom8Mock();
    const result = await v2.bootstrap(mock.createClient, {
      fresh: false,
      secrets,
      clusterId: "12345",
      root: process.cwd(),
      targetVersion: 9,
      applyPending: true,
      report: (record: Record<string, unknown>) => mock.stages.push(record),
    });

    expect(result).toEqual({
      clusterId: "12345",
      stage: "bootstrap_verified",
      schemaVersion: 9,
    });
    expect(mock.appliedMigrations()).toBe(1);
    expect(
      mock.configs.every((c) => c.host === "127.0.0.1" && c.port === 55433),
    ).toBe(true);
    expect(
      mock.queries.some((sql) =>
        sql.includes("SELECT count(*)::int AS n FROM mindtrace.feature_flags"),
      ),
    ).toBe(true);
    expect(
      mock.queries.some((sql) =>
        sql.includes("SELECT count(*)::int AS n FROM mindtrace.entitlements"),
      ),
    ).toBe(true);
    expect(
      mock.queries.some((sql) =>
        sql.includes(
          "SELECT count(*)::int AS n FROM mindtrace.monthly_reports",
        ),
      ),
    ).toBe(true);
    expect(JSON.stringify(mock.stages)).not.toContain(secrets[0]);
  });

  it("exports P2-C table list and rejects malformed credentials before connecting", async () => {
    expect(verify0009.P2C_TABLES).toEqual([
      "mindtrace.feature_flags",
      "mindtrace.entitlements",
      "mindtrace.monthly_reports",
    ]);

    const createClient = vi.fn();
    await expect(
      verify0009.verifyP2cReportsBilling0009({
        createClient,
        secrets: ["short"],
      }),
    ).rejects.toThrow("V2_CREDENTIAL_PAYLOAD_REJECTED");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("parses V2 PowerShell scripts cleanly and resolves -UpgradeTo0009 / -Verify0009 schema options", () => {
    const securityScript = path.join(
      process.cwd(),
      "scripts/postgres-v2-security.ps1",
    );
    const runnerScript = path.join(
      process.cwd(),
      "scripts/run-postgres-feedback-v2.ps1",
    );

    const psCommand = `
      $ErrorActionPreference = 'Stop'
      foreach ($p in @('${securityScript.replaceAll("'", "''")}', '${runnerScript.replaceAll("'", "''")}')) {
        $tokens = $null
        $errors = $null
        [void][System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$tokens, [ref]$errors)
        if ($errors.Count -ne 0) { throw ('PS_PARSE_ERROR:' + $p) }
      }
      . '${securityScript.replaceAll("'", "''")}'
      $up = Resolve-V2SchemaOptions $false $false $false $false $false $false $false $false $false $false $true $false
      $ver = Resolve-V2SchemaOptions $false $false $false $false $false $false $false $false $false $false $false $true
      $rejBrowser = $false
      try { [void](Resolve-V2SchemaOptions $false $false $false $false $true $false $false $false $false $false $false $true) } catch { $rejBrowser = ($_.Exception.Message -ceq 'V2_VERIFY_0009_NO_BROWSER_FLAGS') }
      $rejMulti = $false
      try { [void](Resolve-V2SchemaOptions $false $false $false $false $false $false $false $false $false $false $true $true) } catch { $rejMulti = ($_.Exception.Message -ceq 'V2_EXPLICIT_SINGLE_MODE_REQUIRED') }
      @{ up = $up; ver = $ver; rejBrowser = $rejBrowser; rejMulti = $rejMulti } | ConvertTo-Json -Compress -Depth 4
    `;

    const raw = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psCommand],
      { encoding: "utf8" },
    ).trim();
    const parsed = JSON.parse(raw) as {
      up: {
        mode: string;
        targetVersion: number;
        applyPending: boolean;
        verify0009: boolean;
      };
      ver: {
        mode: string;
        targetVersion: number;
        applyPending: boolean;
        verify0009: boolean;
      };
      rejBrowser: boolean;
      rejMulti: boolean;
    };

    expect(parsed.up).toEqual(
      expect.objectContaining({
        mode: "upgrade",
        targetVersion: 9,
        applyPending: true,
        verify0009: false,
      }),
    );
    expect(parsed.ver).toEqual(
      expect.objectContaining({
        mode: "verify0009",
        targetVersion: 9,
        applyPending: false,
        verify0009: true,
      }),
    );
    expect(parsed.rejBrowser).toBe(true);
    expect(parsed.rejMulti).toBe(true);
  });
});
