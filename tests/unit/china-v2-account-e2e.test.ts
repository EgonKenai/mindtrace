import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";

const require = createRequire(import.meta.url);
const profiles = require("../../scripts/postgres-test-targets.cjs");
const v2 = require("../../scripts/postgres-v2-bootstrap.cjs") as {
  bootstrap: (
    createClient: (config: Record<string, unknown>) => unknown,
    options: Record<string, unknown>,
  ) => Promise<{ clusterId: string; stage: string; schemaVersion: number }>;
  buildV2BrowserEnv: (
    baseEnv: Record<string, string | undefined>,
    options?: {
      targetVersion?: number;
      includeDeletion?: boolean;
      includeExport?: boolean;
    },
  ) => Record<string, string | undefined>;
  allHashes: [string, string][];
  verifySources: (
    root: string,
    options?: { targetVersion?: number },
  ) => string[];
};
const { inspect } = require("../../scripts/postgres-v2-inspect.cjs") as {
  inspect: (
    createClient: (config: Record<string, unknown>) => unknown,
    secrets: string[],
    expectedClusterId?: string | null,
  ) => Promise<{
    registrations: Array<{ version: number; checksumMatches: boolean }>;
    counts: Record<string, number | null>;
  }>;
};
const accountScenarios =
  require("../../scripts/china-account-browser-scenarios.cjs") as (
    args: Record<string, unknown>,
  ) => Promise<void>;

const secrets = Array.from({ length: 6 }, (_, i) => String(i).repeat(43));

function makeFakeV2Client(initialVersion: number, failAtVersion?: number) {
  const registered = v2.allHashes
    .slice(0, initialVersion)
    .map(([, checksum], i) => ({ version: i + 1, checksum }));
  const applied: number[] = [];
  const stages: Record<string, unknown>[] = [];
  const configs: Record<string, unknown>[] = [];

  const query = vi.fn(async (sql: string, params?: unknown[]) => {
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
    if (sql.includes("pg_control_system")) return { rows: [{ id: "55433" }] };
    if (sql.includes("pg_hba_file_rules")) return { rows: [{ n: 0 }] };
    if (sql.includes("INSERT INTO mindtrace_meta.schema_migrations")) {
      const nextVersion = registered.length + 1;
      applied.push(nextVersion);
      if (failAtVersion === nextVersion) {
        throw new Error("SYNTHETIC_MIGRATION_INTERRUPTED");
      }
      registered.push({
        version: nextVersion,
        checksum: v2.allHashes[nextVersion - 1][1],
      });
      return { rows: [] };
    }
    if (sql.includes("SELECT checksum")) {
      const version = Number(params?.[0]);
      const found = registered.find((row) => row.version === version);
      return { rows: found ? [{ checksum: found.checksum }] : [] };
    }
    if (sql.includes("ORDER BY version")) {
      return { rows: [...registered] };
    }
    if (sql.includes("count(*)")) return { rows: [{ n: 0 }] };
    return { rows: [] };
  });

  const create = vi.fn((config: Record<string, unknown>) => {
    configs.push(config);
    return {
      on: () => {},
      connect: async () => {},
      query,
      end: vi.fn(async () => {}),
    };
  });

  return { create, query, stages, applied, registered };
}

describe("V2 0005/0006 upgrade, inspection, and gated browser E2E", () => {
  it("verifies pinned SHA-256 hashes for 0001-0006 without modifying SQL files", () => {
    const sqls = v2.verifySources(process.cwd(), { targetVersion: 6 });
    expect(sqls).toHaveLength(6);
    expect(v2.allHashes).toHaveLength(6);
    expect(() => v2.verifySources(process.cwd(), { targetVersion: 5 })).toThrow(
      "V2_TARGET_VERSION_REJECTED",
    );
  });

  it("upgrades an existing 0004 V2 cluster to 0006 once without re-running 0001-0004", async () => {
    const fake = makeFakeV2Client(4);
    const result = await v2.bootstrap(fake.create, {
      fresh: false,
      applyPending: true,
      targetVersion: 6,
      clusterId: "55433",
      secrets,
      root: process.cwd(),
      report: (r: Record<string, unknown>) => fake.stages.push(r),
    });
    expect(result).toEqual({
      clusterId: "55433",
      stage: "bootstrap_verified",
      schemaVersion: 6,
    });
    expect(fake.applied).toEqual([5, 6]);
    expect(fake.registered).toHaveLength(6);
    expect(JSON.stringify(fake.stages)).not.toContain(secrets[0]);
  });

  it("stops with V2_DATABASE_OUTCOME_UNKNOWN and no retry if 0006 fails mid-upgrade", async () => {
    const fake = makeFakeV2Client(4, 6);
    await expect(
      v2.bootstrap(fake.create, {
        fresh: false,
        applyPending: true,
        targetVersion: 6,
        clusterId: "55433",
        secrets,
        root: process.cwd(),
        report: (r: Record<string, unknown>) => fake.stages.push(r),
      }),
    ).rejects.toThrow("V2_BOOTSTRAP_FAILED");
    expect(fake.applied).toEqual([5, 6]);
    expect(fake.stages.at(-1)).toMatchObject({
      stage: "migration_6",
      passed: false,
      failure: "V2_DATABASE_OUTCOME_UNKNOWN",
      retryAllowed: false,
    });
  });

  it("rejects upgrade mode on fresh clusters or version 4 targets", async () => {
    const fake = makeFakeV2Client(4);
    await expect(
      v2.bootstrap(fake.create, {
        fresh: true,
        applyPending: true,
        targetVersion: 6,
        secrets,
        root: process.cwd(),
      }),
    ).rejects.toThrow("V2_BOOTSTRAP_FAILED");
    expect(fake.create).not.toHaveBeenCalled();
  });

  it("validates 0001-0006 checksums and mindtrace_deletion.tasks count in read-only inspect", async () => {
    const result = await inspect(
      (config) => ({
        on: vi.fn(),
        connect: vi.fn(),
        end: vi.fn(),
        query: async (sql: string) => {
          expect(sql).toMatch(/^(SELECT|BEGIN READ ONLY|COMMIT)/);
          if (sql.includes("current_database")) {
            return {
              rows: [
                {
                  database: config.database,
                  host: "127.0.0.1",
                  port: 55433,
                  dataDirectory: profiles.target("feedback-v2").dataDirectory,
                  versionNumber: 160016,
                  serverEncoding: "UTF8",
                },
              ],
            };
          }
          if (sql.includes("ORDER BY version")) {
            return {
              rows: v2.allHashes.map(([, checksum], i) => ({
                version: i + 1,
                checksum,
              })),
            };
          }
          return { rows: [{ present: true, n: 0 }] };
        },
      }),
      secrets,
    );
    expect(result.registrations).toHaveLength(6);
    expect(result.registrations.every((row) => row.checksumMatches)).toBe(true);
    expect(result.counts["mindtrace_deletion.tasks"]).toBe(0);
  });

  it("gates MINDTRACE_PG_DELETION_AUTHORIZATION and MINDTRACE_PG_EXPORT_AUTHORIZATION forwarding", () => {
    const base = {
      MINDTRACE_PG_DELETION_AUTHORIZATION: "STALE",
      MINDTRACE_PG_EXPORT_AUTHORIZATION: "STALE",
    };
    const v4Env = v2.buildV2BrowserEnv(base, { targetVersion: 4 });
    expect(v4Env.MINDTRACE_PG_CHINA_BROWSER_AUTHORIZATION).toBe(
      "LOCAL_BROWSER_ONLY",
    );
    expect(v4Env.MINDTRACE_PG_FEEDBACK_AUTHORIZATION).toBe(
      "LOCAL_FEEDBACK_ONLY",
    );
    expect(v4Env.MINDTRACE_PG_DELETION_AUTHORIZATION).toBeUndefined();
    expect(v4Env.MINDTRACE_PG_EXPORT_AUTHORIZATION).toBeUndefined();

    expect(() =>
      v2.buildV2BrowserEnv(base, {
        targetVersion: 4,
        includeDeletion: true,
      }),
    ).toThrow("V2_SCHEMA_VERSION_6_REQUIRED");

    expect(() =>
      v2.buildV2BrowserEnv(base, {
        targetVersion: 6,
        includeDeletion: false,
        includeExport: true,
      }),
    ).toThrow("V2_EXPORT_REQUIRES_DELETION");

    const v6Env = v2.buildV2BrowserEnv(base, {
      targetVersion: 6,
      includeDeletion: true,
      includeExport: true,
    });
    expect(v6Env.MINDTRACE_PG_DELETION_AUTHORIZATION).toBe(
      "LOCAL_DELETION_ONLY",
    );
    expect(v6Env.MINDTRACE_PG_EXPORT_AUTHORIZATION).toBe("LOCAL_EXPORT_ONLY");
  });

  it("mounts gated account deletion and export browser scenarios cleanly and runs offline contract", async () => {
    const runnerSource = fs.readFileSync(
      "scripts/run-china-browser.cjs",
      "utf8",
    );
    const scenarioSource = fs.readFileSync(
      "scripts/china-account-browser-scenarios.cjs",
      "utf8",
    );
    expect(runnerSource).toContain(
      'require("./china-account-browser-scenarios.cjs")',
    );
    expect(runnerSource).toContain("backend?.deletion || backend?.export");
    expect(scenarioSource).not.toMatch(/console\.|process\.env|writeFile/);

    let sessionActive = true;
    const steps: string[] = [];
    const origin = "https://127.0.0.1:9443";
    const post = vi.fn(
      async (
        url: string,
        options?: {
          headers?: Record<string, string>;
          data?: Record<string, unknown>;
        },
      ): Promise<{
        status: () => number;
        headers?: () => Record<string, string>;
        json?: () => Promise<unknown>;
      }> => {
        const headers = options?.headers ?? {};
        const data = options?.data ?? {};
        if (url.endsWith("/api/cn/auth/session")) {
          return {
            status: () => (sessionActive ? 200 : 400),
            json: async () => ({ csrf: "csrf-token-1" }),
          };
        }
        if (url.endsWith("/api/cn/journal/create")) {
          return {
            status: () => 201,
            json: async () => ({ data: { entry: { id: "entry-1" } } }),
          };
        }
        if (url.endsWith("/api/cn/journal/delete")) {
          return { status: () => 200, json: async () => ({ ok: true }) };
        }
        if (url.endsWith("/api/cn/account/export")) {
          if (!sessionActive) return { status: () => 401 };
          if (
            headers.Origin !== origin ||
            headers["x-mindtrace-csrf"] !== "csrf-token-1"
          ) {
            return { status: () => 400 };
          }
          return {
            status: () => 200,
            headers: () => ({
              "content-type": "application/json; charset=utf-8",
              "content-disposition":
                'attachment; filename="mindtrace-export-20261126.json"',
              "cache-control": "private, no-store",
              "x-content-type-options": "nosniff",
            }),
            json: async () => ({
              schemaVersion: 1,
              format: "json",
              region: "china_mainland",
              account: { status: "active" },
              journalEntries: [{ id: "entry-1" }],
            }),
          };
        }
        if (url.endsWith("/api/cn/account/deletion/status")) {
          if (
            !sessionActive ||
            headers["x-mindtrace-csrf"] !== "csrf-token-1"
          ) {
            return { status: () => 400 };
          }
          return {
            status: () => 200,
            json: async () => ({
              data: { accountStatus: "active", activeTask: null },
            }),
          };
        }
        if (url.endsWith("/api/cn/account/deletion/cancel")) {
          return { status: () => 403 };
        }
        if (url.endsWith("/api/cn/account/deletion/request")) {
          if (data.confirmPermanentDeletion !== true) {
            return { status: () => 400 };
          }
          sessionActive = false;
          return {
            status: () => 201,
            json: async () => ({
              data: {
                deletionId: "11111111-1111-4111-8111-111111111111",
              },
            }),
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    );

    const close = vi.fn(async () => {});
    const fakePage = {
      goto: vi.fn(async () => {}),
      waitForURL: vi.fn(async () => {}),
      getByLabel: () => ({
        fill: vi.fn(async () => {}),
        check: vi.fn(async () => {}),
      }),
      getByRole: () => ({
        click: vi.fn(async () => {}),
      }),
    };
    const fakeContext = {
      browser: () => ({
        newContext: async () => ({
          route: vi.fn(async () => {}),
          newPage: async () => fakePage,
          request: { post },
          close,
        }),
      }),
    };

    const assert = (await import("node:assert/strict")).default;
    await accountScenarios({
      context: fakeContext,
      backend: { deletion: { gateway: {} }, export: { service: {} } },
      origin,
      step: async (label: string, action: () => Promise<void>) => {
        steps.push(label);
        await action();
      },
      assert,
    });

    expect(steps).toEqual([
      "account_e2e_signup_fresh_session",
      "account_export_download_and_csrf_guards",
      "account_deletion_status_request_and_session_revoke",
    ]);
    expect(close).toHaveBeenCalledOnce();
  });

  if (process.platform === "win32")
    it("PowerShell launcher AST parses cleanly and enforces UpgradeTo0006 / IncludeDeletion / IncludeExport guards offline", () => {
      const launcherPath = path
        .resolve("scripts/run-postgres-feedback-v2.ps1")
        .replaceAll("'", "''");
      const securityPath = path
        .resolve("scripts/postgres-v2-security.ps1")
        .replaceAll("'", "''");
      const launcherSource = fs.readFileSync(
        "scripts/run-postgres-feedback-v2.ps1",
        "utf8",
      );
      expect(launcherSource).toContain("[switch]$UpgradeTo0006");
      expect(launcherSource).toContain("[switch]$IncludeDeletion");
      expect(launcherSource).toContain("[switch]$IncludeExport");
      expect(launcherSource).toContain("UPGRADE FEEDBACK V2 TO 0006");
      expect(launcherSource).toContain("NodePhase 'upgrade' $false");
      expect(launcherSource).toContain("--target-version=6");

      const command = `$ErrorActionPreference='Stop';
foreach($f in @('${launcherPath}','${securityPath}')){
  $tokens=$null;$errors=$null;
  [void][System.Management.Automation.Language.Parser]::ParseFile($f,[ref]$tokens,[ref]$errors);
  if($errors.Count -ne 0){throw ('AST_PARSE_ERROR:'+$f+':'+$errors[0].Message)}
};
. '${securityPath}';
$r1=Resolve-V2SchemaOptions $false $true $false $false $false $false;
if($r1.mode -cne 'reuse' -or $r1.targetVersion -ne 4 -or $r1.applyPending -or $r1.includeDeletion -or $r1.includeExport){throw 'OFFLINE_REUSE_V4_FAILED'};
$r2=Resolve-V2SchemaOptions $false $false $false $true $false $false;
if($r2.mode -cne 'upgrade' -or $r2.targetVersion -ne 6 -or -not $r2.applyPending -or $r2.includeDeletion -or $r2.includeExport){throw 'OFFLINE_UPGRADE_V6_FAILED'};
$r3=Resolve-V2SchemaOptions $false $true $false $false $true $true;
if($r3.mode -cne 'reuse' -or $r3.targetVersion -ne 6 -or $r3.applyPending -or -not $r3.includeDeletion -or -not $r3.includeExport){throw 'OFFLINE_REUSE_V6_FAILED'};
$invalid=@(
  @($false,$true,$false,$true,$false,$false,'V2_EXPLICIT_SINGLE_MODE_REQUIRED'),
  @($false,$true,$false,$false,$false,$true,'V2_EXPORT_REQUIRES_DELETION'),
  @($false,$false,$false,$true,$true,$false,'V2_UPGRADE_ONLY_NO_BROWSER_FLAGS'),
  @($true,$false,$false,$false,$true,$false,'V2_ACCOUNT_E2E_REQUIRES_REUSE'),
  @($false,$false,$true,$false,$true,$true,'V2_ACCOUNT_E2E_REQUIRES_REUSE')
);
foreach($c in $invalid){
  $got=$null;
  try{[void](Resolve-V2SchemaOptions $c[0] $c[1] $c[2] $c[3] $c[4] $c[5])}catch{$got=$_.Exception.Message};
  if($got -cne $c[6]){throw ('OFFLINE_INVALID_CASE_MISMATCH:'+$c[6]+':'+$got)}
};
Write-Output 'OFFLINE_PS_LAUNCHER_GUARDS_PASSED'`;
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { encoding: "utf8", timeout: 15000 },
      );
      expect(out.trim()).toBe("OFFLINE_PS_LAUNCHER_GUARDS_PASSED");
    });
});
