import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  it("verifies pinned SHA-256 hashes for 0001-0008 without modifying SQL files", () => {
    const sqls6 = v2.verifySources(process.cwd(), { targetVersion: 6 });
    expect(sqls6).toHaveLength(6);
    const sqls7 = v2.verifySources(process.cwd(), { targetVersion: 7 });
    expect(sqls7).toHaveLength(7);
    const sqls8 = v2.verifySources(process.cwd(), { targetVersion: 8 });
    expect(sqls8).toHaveLength(8);
    expect(v2.allHashes).toHaveLength(8);
    expect(() => v2.verifySources(process.cwd(), { targetVersion: 5 })).toThrow(
      "V2_TARGET_VERSION_REJECTED",
    );
  });

  it("upgrades an existing 0006 V2 cluster to 0007 once without re-running 0001-0006", async () => {
    const fake = makeFakeV2Client(6);
    const result = await v2.bootstrap(fake.create, {
      fresh: false,
      applyPending: true,
      targetVersion: 7,
      clusterId: "55433",
      secrets,
      root: process.cwd(),
      report: (r: Record<string, unknown>) => fake.stages.push(r),
    });
    expect(result).toEqual({
      clusterId: "55433",
      stage: "bootstrap_verified",
      schemaVersion: 7,
    });
    expect(fake.applied).toEqual([7]);
    expect(fake.registered).toHaveLength(7);
    expect(JSON.stringify(fake.stages)).not.toContain(secrets[0]);
  });

  it("stops with V2_DATABASE_OUTCOME_UNKNOWN and no retry if 0007 fails mid-upgrade", async () => {
    const fake = makeFakeV2Client(6, 7);
    await expect(
      v2.bootstrap(fake.create, {
        fresh: false,
        applyPending: true,
        targetVersion: 7,
        clusterId: "55433",
        secrets,
        root: process.cwd(),
        report: (r: Record<string, unknown>) => fake.stages.push(r),
      }),
    ).rejects.toThrow("V2_BOOTSTRAP_FAILED");
    expect(fake.applied).toEqual([7]);
    expect(fake.stages.at(-1)).toMatchObject({
      stage: "migration_7",
      passed: false,
      failure: "V2_DATABASE_OUTCOME_UNKNOWN",
      retryAllowed: false,
    });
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
    expect(result.registrations).toHaveLength(8);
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
            headers.Origin !== origin ||
            headers["x-mindtrace-csrf"] !== "csrf-token-1"
          ) {
            return { status: () => 400 };
          }
          return {
            status: () => 200,
            json: async () => ({
              data: { hasActiveRequest: false },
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
      expect(launcherSource).toContain("[switch]$UpgradeTo0007");
      expect(launcherSource).toContain("[switch]$Verify0007");
      expect(launcherSource).toContain("[switch]$IncludeDeletion");
      expect(launcherSource).toContain("[switch]$IncludeExport");
      expect(launcherSource).toContain("UPGRADE FEEDBACK V2 TO 0006");
      expect(launcherSource).toContain("UPGRADE FEEDBACK V2 TO 0007");
      expect(launcherSource).toContain("VERIFY FEEDBACK V2 0007");
      expect(launcherSource).toContain("NodePhase 'upgrade' $false");
      expect(launcherSource).toContain("--target-version=6");
      expect(launcherSource).toContain("--target-version=7");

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
$r4=Resolve-V2SchemaOptions $false $false $false $false $false $false $true $false;
if($r4.mode -cne 'upgrade' -or $r4.targetVersion -ne 7 -or -not $r4.applyPending -or $r4.verify0007){throw 'OFFLINE_UPGRADE_V7_FAILED'};
$r5=Resolve-V2SchemaOptions $false $false $false $false $false $false $false $true;
if($r5.mode -cne 'verify0007' -or $r5.targetVersion -ne 7 -or $r5.applyPending -or -not $r5.verify0007){throw 'OFFLINE_VERIFY_V7_FAILED'};
$invalid=@(
  @($false,$true,$false,$true,$false,$false,$false,$false,'V2_EXPLICIT_SINGLE_MODE_REQUIRED'),
  @($false,$false,$false,$true,$false,$false,$true,$false,'V2_EXPLICIT_SINGLE_MODE_REQUIRED'),
  @($false,$false,$false,$false,$false,$false,$true,$true,'V2_EXPLICIT_SINGLE_MODE_REQUIRED'),
  @($false,$true,$false,$false,$false,$true,$false,$false,'V2_EXPORT_REQUIRES_DELETION'),
  @($false,$false,$false,$true,$true,$false,$false,$false,'V2_UPGRADE_ONLY_NO_BROWSER_FLAGS'),
  @($false,$false,$false,$false,$true,$false,$true,$false,'V2_UPGRADE_ONLY_NO_BROWSER_FLAGS'),
  @($false,$false,$false,$false,$true,$false,$false,$true,'V2_VERIFY_0007_NO_BROWSER_FLAGS'),
  @($true,$false,$false,$false,$true,$false,$false,$false,'V2_ACCOUNT_E2E_REQUIRES_REUSE'),
  @($false,$false,$true,$false,$true,$true,$false,$false,'V2_ACCOUNT_E2E_REQUIRES_REUSE')
);
foreach($c in $invalid){
  $got=$null;
  try{[void](Resolve-V2SchemaOptions $c[0] $c[1] $c[2] $c[3] $c[4] $c[5] $c[6] $c[7])}catch{$got=$_.Exception.Message};
  if($got -cne $c[8]){throw ('OFFLINE_INVALID_CASE_MISMATCH:'+$c[8]+':'+$got)}
};
Write-Output 'OFFLINE_PS_LAUNCHER_GUARDS_PASSED'`;
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { encoding: "utf8", timeout: 15000 },
      );
      expect(out.trim()).toBe("OFFLINE_PS_LAUNCHER_GUARDS_PASSED");
    });

  it("evidence journal accepts upgrade mode, strips secrets, and rejects unknown modes", () => {
    const { journal } = require("../../scripts/postgres-v2-evidence.cjs") as {
      journal: (
        root: string,
        directory: string,
        mode: string,
      ) => (record: Record<string, unknown>) => void;
    };
    const id = "b".repeat(32);
    const dir = path.resolve(".tmp", `postgres-v2-${id}`);
    expect(() => journal(process.cwd(), dir, "unknown")).toThrow(
      "V2_EVIDENCE_SCOPE_REJECTED",
    );

    const lstat = vi
      .spyOn(fs, "lstatSync")
      .mockReturnValue({ isSymbolicLink: () => false } as fs.Stats);
    const exists = vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => {});
    const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {});
    try {
      const save = journal(process.cwd(), dir, "upgrade");
      save({
        stage: "migration_5",
        passed: true,
        registered: true,
        password: "SECRET_VALUE",
        clusterId: "55433",
      });
      expect(write).toHaveBeenCalledOnce();
      expect(rename).toHaveBeenCalledOnce();
      const targetPath = rename.mock.calls[0][1] as string;
      const body = write.mock.calls[0][1] as string;
      expect(path.basename(targetPath)).toBe("upgrade-0001.json");
      expect(body).not.toContain("SECRET_VALUE");
      expect(JSON.parse(body)).toMatchObject({
        mode: "upgrade",
        sequence: 1,
        stage: "migration_5",
        passed: true,
        registered: true,
      });
    } finally {
      lstat.mockRestore();
      exists.mockRestore();
      write.mockRestore();
      rename.mockRestore();
    }
  });

  it("feedback database role-1 boundary enforces 0006 RLS + column least-privilege in exportMode and full denial otherwise", async () => {
    const dbSource = fs.readFileSync(
      "scripts/china-browser-database.cjs",
      "utf8",
    );
    expect(dbSource).toContain("exportMode,");

    const { checkRoleBoundary } =
      require("../../scripts/china-feedback-database-tests.cjs") as {
        checkRoleBoundary: (args: {
          client: { query: (sql: string) => Promise<{ rows: unknown[] }> };
          index: number;
          exportMode: boolean;
          assert: typeof import("node:assert/strict");
        }) => Promise<void>;
      };
    const assert = (await import("node:assert/strict")).default;
    const permDenied = () =>
      Object.assign(new Error("permission denied"), { code: "42501" });

    // Under 0006 exportMode, role 1 (mindtrace_app) gets 0 rows via RLS on SELECT result,
    // is rejected on SELECT operation_id (42501), and is rejected on UPDATE.
    const role1ExportClient = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("pg_has_role")) return { rows: [{ elevated: false }] };
        if (sql.includes("SELECT result")) return { rows: [] };
        if (sql.includes("SELECT operation_id")) throw permDenied();
        if (sql.startsWith("UPDATE")) throw permDenied();
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };
    await checkRoleBoundary({
      client: role1ExportClient,
      index: 1,
      exportMode: true,
      assert,
    });
    expect(role1ExportClient.query).toHaveBeenCalledTimes(4);

    // Without exportMode (0004), role 1 must still be rejected on SELECT result.
    const role1LegacyClient = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("pg_has_role")) return { rows: [{ elevated: false }] };
        throw permDenied();
      }),
    };
    await checkRoleBoundary({
      client: role1LegacyClient,
      index: 1,
      exportMode: false,
      assert,
    });
    expect(role1LegacyClient.query).toHaveBeenCalledTimes(3);

    // Non-app roles (e.g. role 2) must still be rejected on SELECT result even in exportMode.
    const role2ExportClient = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("pg_has_role")) return { rows: [{ elevated: false }] };
        throw permDenied();
      }),
    };
    await checkRoleBoundary({
      client: role2ExportClient,
      index: 2,
      exportMode: true,
      assert,
    });
    expect(role2ExportClient.query).toHaveBeenCalledTimes(3);
  });

  it("maps cross-bundle ChinaAuthError, Export, and DeletionRepository errors without falling back to 503", async () => {
    const { ChinaAuthError } = await import("@/server/auth/china/security");
    expect(new ChinaAuthError("INVALID").name).toBe("ChinaAuthError");

    const { userScopeSchema } = await import("@/server/data/contracts/shared");
    const testScope = userScopeSchema.parse({ appUserId: "user-1" });

    const { handleChinaAccountExport } =
      await import("@/server/export/china-export-http");
    const { handleChinaAccountDeletion } =
      await import("@/server/deletion/china-deletion-http");

    const foreignError = (name: string, code: string) =>
      Object.assign(new Error(code), { name, code });

    const fakeHandle = "A".repeat(43);
    const makeRequest = (url: string, body = "{}") =>
      new Request(url, {
        method: "POST",
        headers: {
          Origin: "https://127.0.0.1:9443",
          "Content-Type": "application/json",
          Cookie: `__Host-mindtrace-cn-session=${fakeHandle}`,
        },
        body,
      });

    const exportAuthReject = await handleChinaAccountExport(
      makeRequest("https://127.0.0.1:9443/api/cn/account/export"),
      {
        security: {
          requireOrigin: () => {},
          verify: () => {
            throw foreignError("ChinaAuthError", "INVALID");
          },
        } as never,
        resolvePrincipal: vi.fn(),
        service: { exportAccountData: vi.fn() },
      },
    );
    expect(exportAuthReject.status).toBe(400);

    const exportServiceLimit = await handleChinaAccountExport(
      makeRequest("https://127.0.0.1:9443/api/cn/account/export"),
      {
        security: { requireOrigin: () => {}, verify: () => {} } as never,
        resolvePrincipal: async () => ({
          scope: testScope,
          authenticatedAtSeconds: 1_700_000_000,
        }),
        service: {
          exportAccountData: async () => {
            throw foreignError(
              "ChinaExportServiceError",
              "EXPORT_LIMIT_EXCEEDED",
            );
          },
        },
      },
    );
    expect(exportServiceLimit.status).toBe(413);

    const deletionAuthReject = await handleChinaAccountDeletion(
      makeRequest("https://127.0.0.1:9443/api/cn/account/deletion/status"),
      "status",
      {
        security: {
          verify: () => {
            throw foreignError("ChinaAuthError", "INVALID");
          },
        } as never,
        resolvePrincipal: vi.fn(),
        gateway: {
          requestDeletion: vi.fn(),
          cancelDeletion: vi.fn(),
          getAccountDeletionStatus: vi.fn(),
        },
      },
    );
    expect(deletionAuthReject.status).toBe(400);

    const deletionCancelReject = await handleChinaAccountDeletion(
      makeRequest(
        "https://127.0.0.1:9443/api/cn/account/deletion/cancel",
        JSON.stringify({ deletionId: "00000000-0000-4000-8000-000000000001" }),
      ),
      "cancel",
      {
        security: { verify: () => {} } as never,
        resolvePrincipal: async () => ({
          scope: testScope,
          authenticatedAtSeconds: 1_700_000_000,
        }),
        nowSeconds: () => 1_700_000_010,
        gateway: {
          requestDeletion: vi.fn(),
          cancelDeletion: async () => {
            throw foreignError("DeletionRepositoryError", "CANCEL_REJECTED");
          },
          getAccountDeletionStatus: vi.fn(),
        },
      },
    );
    expect(deletionCancelReject.status).toBe(403);

    const { handleChinaJournal } = await import("@/server/journal/china-http");
    const foreignPgError = (category: string) =>
      Object.assign(new Error(`POSTGRES_${category.toUpperCase()}`), {
        name: "PostgresError",
        category,
      });

    const journalInvalidData = await handleChinaJournal(
      makeRequest(
        "https://127.0.0.1:9443/api/cn/journal/get",
        JSON.stringify({ entryId: "entry-1" }),
      ),
      "get",
      {
        security: { verify: () => {} } as never,
        access: async () => ({ scope: testScope, timeZone: "Asia/Shanghai" }),
        repository: {
          get: async () => {
            throw foreignPgError("invalid_data");
          },
        } as never,
      },
    );
    expect(journalInvalidData.status).toBe(400);

    const journalPermissionDenied = await handleChinaJournal(
      makeRequest(
        "https://127.0.0.1:9443/api/cn/journal/get",
        JSON.stringify({ entryId: "entry-1" }),
      ),
      "get",
      {
        security: { verify: () => {} } as never,
        access: async () => ({ scope: testScope, timeZone: "Asia/Shanghai" }),
        repository: {
          get: async () => {
            throw foreignPgError("permission");
          },
        } as never,
      },
    );
    expect(journalPermissionDenied.status).toBe(401);
  });

  it("verifies 0007 catalog, RPCs, RLS, export coverage, and cascade cleanup contract offline", async () => {
    const { verifyP2aFeedback0007 } =
      require("../../scripts/postgres-v2-verify-0007.cjs") as {
        verifyP2aFeedback0007: (args: {
          createClient: (config: Record<string, unknown>) => unknown;
          secrets: string[];
          report: (record: Record<string, unknown>) => void;
        }) => Promise<{
          stage: string;
          passed: boolean;
          schemaVersion: number;
          databaseCleanup: boolean;
          checks: string[];
        }>;
      };

    const sqlError = (code: string) =>
      Object.assign(new Error(`PG_${code}`), { code });
    const stages: Record<string, unknown>[] = [];
    const outcomes = new Map<
      string,
      {
        app_user_id: string;
        entry_id: string;
        revision: number;
        suggestion_index: number;
        attempted: boolean;
        helpfulness_rating: number | null;
      }
    >();
    const safetyEvents: Array<{ app_user_id: string; entry_id: string }> = [];
    const entryOwners = new Map<string, string>();
    const feedbackStatus = new Map<string, string>();

    const createClient = (config: Record<string, unknown>) => {
      const role = String(config.user);
      let currentUser: string | null = null;
      return {
        on: () => {},
        connect: async () => {},
        end: async () => {},
        query: async (sql: string, params: unknown[] = []) => {
          if (sql === "BEGIN" || sql === "BEGIN READ ONLY") {
            currentUser = null;
            return { rows: [] };
          }
          if (sql === "COMMIT" || sql === "ROLLBACK") {
            currentUser = null;
            return { rows: [] };
          }
          if (sql.includes("mindtrace.set_local_user")) {
            currentUser = String(params[0]);
            return { rows: [] };
          }
          if (role === "postgres") {
            if (sql.includes("FROM pg_class")) {
              return {
                rows: [
                  { relname: "safety_events", ok: true },
                  { relname: "suggestion_outcomes", ok: true },
                ],
              };
            }
            if (sql.includes("FROM pg_proc")) {
              return {
                rows: [
                  { proname: "record_safety_event", ok: true },
                  { proname: "upsert_suggestion_outcome", ok: true },
                ],
              };
            }
            if (sql.startsWith("INSERT INTO mindtrace.accounts")) {
              expect(sql).toContain("adult_confirmed_at_seconds");
              expect(sql).toContain("adult_confirmed_at_nanoseconds");
              expect(sql).toContain("created_at_seconds");
              expect(sql).toContain("created_at_nanoseconds");
              expect(sql).toContain("updated_at_seconds");
              expect(sql).toContain("updated_at_nanoseconds");
              expect(sql).not.toMatch(/\b(created_at|updated_at)\b[,)]/);
              return { rows: [] };
            }
            if (sql.startsWith("INSERT INTO mindtrace.product_consents")) {
              expect(sql).toContain("privacy_version");
              expect(sql).toContain("product_boundary_version");
              expect(sql).toContain("accepted_at_seconds");
              expect(sql).toContain("accepted_at_nanoseconds");
              expect(sql).not.toMatch(/\bcreated_at\b/);
              return { rows: [] };
            }
            if (
              sql.startsWith("INSERT INTO mindtrace.ai_processing_consents")
            ) {
              expect(sql).toContain("ai-processing-2026-06-25-v2");
              expect(sql).toContain("ai_processing_version");
              expect(sql).toContain("decided_at_seconds");
              expect(sql).toContain("decided_at_nanoseconds");
              expect(sql).not.toMatch(/\b(created_at|updated_at)\b/);
              return { rows: [] };
            }
            if (sql.startsWith("INSERT INTO mindtrace.journal_entries")) {
              expect(sql).toContain("occurred_at_seconds");
              expect(sql).toContain("occurred_at_nanoseconds");
              expect(sql).toContain("created_at_seconds");
              expect(sql).toContain("created_at_nanoseconds");
              expect(sql).toContain("updated_at_seconds");
              expect(sql).toContain("updated_at_nanoseconds");
              expect(sql).not.toMatch(
                /\b(occurred_at|created_at|updated_at)\b[,)]/,
              );
              entryOwners.set(String(params[1]), String(params[0]));
              return { rows: [] };
            }
            if (sql.startsWith("DELETE FROM mindtrace.journal_entries")) {
              const targetEntry = String(params[1]);
              outcomes.delete(targetEntry);
              for (let i = safetyEvents.length - 1; i >= 0; i--) {
                if (safetyEvents[i].entry_id === targetEntry) {
                  safetyEvents.splice(i, 1);
                }
              }
              return { rows: [] };
            }
            if (sql.startsWith("DELETE FROM mindtrace.accounts")) {
              const targets = new Set(params[0] as string[]);
              for (const [k, v] of outcomes.entries()) {
                if (targets.has(v.app_user_id)) outcomes.delete(k);
              }
              for (let i = safetyEvents.length - 1; i >= 0; i--) {
                if (targets.has(safetyEvents[i].app_user_id)) {
                  safetyEvents.splice(i, 1);
                }
              }
              return { rows: [] };
            }
            if (sql.includes("FROM mindtrace_feedback.safety_events WHERE")) {
              if (sql.includes("entry_id=$2")) {
                const n = safetyEvents.filter(
                  (e) =>
                    e.app_user_id === String(params[0]) &&
                    e.entry_id === String(params[1]),
                ).length;
                return { rows: [{ n }] };
              }
              const targets = new Set(params[0] as string[]);
              return {
                rows: [
                  {
                    n: safetyEvents.filter((e) => targets.has(e.app_user_id))
                      .length,
                  },
                ],
              };
            }
            if (sql.includes("count(*)::int AS n")) {
              return { rows: [{ n: 0 }] };
            }
            return { rows: [] };
          }

          if (role !== "mindtrace_cn_feedback_app_test") {
            throw sqlError("42501");
          }

          // mindtrace_app role
          if (sql.includes("mindtrace_feedback.operation('complete'")) {
            const parsed = JSON.parse(String(params[2])) as { status: string };
            feedbackStatus.set(String(params[0]), parsed.status);
            return { rows: [] };
          }
          if (sql.includes("mindtrace_feedback.operation(")) {
            return { rows: [] };
          }
          if (sql.includes("mindtrace_feedback.upsert_suggestion_outcome")) {
            const entryId = String(params[0]);
            const attempted = sql.includes(",true,");
            const ratingMatch = sql.match(/,(\d|NULL)::smallint\)/);
            const rating =
              ratingMatch && ratingMatch[1] !== "NULL"
                ? Number(ratingMatch[1])
                : null;
            if (!attempted && rating !== null) throw sqlError("22023");
            if (
              entryOwners.get(entryId) !== currentUser ||
              feedbackStatus.get(entryId) !== "generated"
            ) {
              throw sqlError("42501");
            }
            outcomes.set(entryId, {
              app_user_id: currentUser!,
              entry_id: entryId,
              revision: 1,
              suggestion_index: 0,
              attempted,
              helpfulness_rating: rating,
            });
            return {
              rows: [
                {
                  value: {
                    entryId,
                    revision: 1,
                    suggestionIndex: 0,
                    attempted,
                    helpfulnessRating: rating,
                    updatedAt: "2026-11-26T12:00:00.000Z",
                  },
                },
              ],
            };
          }
          if (sql.includes("mindtrace_feedback.record_safety_event")) {
            if (sql.includes(",1,NULL,")) throw sqlError("22023");
            const entryId = String(params[0]);
            if (entryOwners.get(entryId) !== currentUser) {
              throw sqlError("42501");
            }
            safetyEvents.push({
              app_user_id: currentUser!,
              entry_id: entryId,
            });
            return {
              rows: [{ id: "11111111-1111-4111-8111-111111111111" }],
            };
          }
          if (sql.includes("FROM mindtrace_feedback.safety_events")) {
            throw sqlError("42501");
          }
          if (
            sql.startsWith("DELETE FROM mindtrace_feedback.suggestion_outcomes")
          ) {
            throw sqlError("42501");
          }
          if (sql.includes("FROM mindtrace_feedback.suggestion_outcomes")) {
            if (!currentUser) return { rows: [] };
            return {
              rows: [...outcomes.values()].filter(
                (row) => row.app_user_id === currentUser,
              ),
            };
          }
          return { rows: [] };
        },
      };
    };

    const result = await verifyP2aFeedback0007({
      createClient,
      secrets,
      report: (record) => stages.push(record),
    });

    expect(result).toEqual({
      stage: "verify_0007_passed",
      passed: true,
      schemaVersion: 7,
      databaseCleanup: true,
      checks: [
        "catalog_force_rls_and_security_definer",
        "seed_fictional_users_and_feedback",
        "suggestion_outcomes_rpc_and_guards",
        "safety_events_rpc_and_guards",
        "rls_isolation_and_least_privilege",
        "export_readonly_outcomes_included_safety_events_excluded",
        "journal_and_account_cascade_delete",
      ],
    });
    expect(JSON.stringify(stages)).not.toContain(secrets[0]);

    // Sanitized failure reporting includes failureStage + allowlisted sqlState without secrets.
    const failedStages: Record<string, unknown>[] = [];
    const failingCreateClient = (config: Record<string, unknown>) => ({
      on: () => {},
      connect: async () => {},
      end: async () => {},
      query: async (sql: string) => {
        if (String(config.user) === "postgres") {
          if (sql.includes("FROM pg_class")) {
            return {
              rows: [
                { relname: "safety_events", ok: true },
                { relname: "suggestion_outcomes", ok: true },
              ],
            };
          }
          if (sql.includes("FROM pg_proc")) {
            return {
              rows: [
                { proname: "record_safety_event", ok: true },
                { proname: "upsert_suggestion_outcome", ok: true },
              ],
            };
          }
          if (sql.startsWith("INSERT INTO mindtrace.accounts")) {
            throw sqlError("428C9");
          }
        }
        return { rows: [] };
      },
    });
    await expect(
      verifyP2aFeedback0007({
        createClient: failingCreateClient,
        secrets,
        report: (record) => failedStages.push(record),
      }),
    ).rejects.toThrow("PG_428C9");
    expect(failedStages.at(-1)).toEqual({
      stage: "verify_0007_failed",
      passed: false,
      failureStage: "verify_0007_seed",
      errorCategory: "sql_failed",
      sqlState: "428C9",
    });
    expect(JSON.stringify(failedStages)).not.toContain(secrets[0]);
  });

  it("upgrades an existing 0007 V2 cluster to 0008 once without re-running 0001-0007", async () => {
    const fake = makeFakeV2Client(7);
    const result = await v2.bootstrap(fake.create, {
      fresh: false,
      applyPending: true,
      targetVersion: 8,
      clusterId: "55433",
      secrets,
      root: process.cwd(),
      report: (r: Record<string, unknown>) => fake.stages.push(r),
    });
    expect(result).toEqual({
      clusterId: "55433",
      stage: "bootstrap_verified",
      schemaVersion: 8,
    });
    expect(fake.applied).toEqual([8]);
    expect(fake.registered).toHaveLength(8);
    expect(JSON.stringify(fake.stages)).not.toContain(secrets[0]);
  });

  it("stops with V2_DATABASE_OUTCOME_UNKNOWN and no retry if 0008 fails mid-upgrade", async () => {
    const fake = makeFakeV2Client(7, 8);
    await expect(
      v2.bootstrap(fake.create, {
        fresh: false,
        applyPending: true,
        targetVersion: 8,
        clusterId: "55433",
        secrets,
        root: process.cwd(),
        report: (r: Record<string, unknown>) => fake.stages.push(r),
      }),
    ).rejects.toThrow("V2_BOOTSTRAP_FAILED");
    expect(fake.applied).toEqual([8]);
    expect(fake.stages.at(-1)).toMatchObject({
      stage: "migration_8",
      passed: false,
      failure: "V2_DATABASE_OUTCOME_UNKNOWN",
      retryAllowed: false,
    });
  });

  it("guards 0008 SQL checksums, FORCE RLS, least-privilege grants, CLI --check-sources, and PowerShell 0008 flags offline", async () => {
    const up = fs.readFileSync(
      "db/postgres/migrations/0008_long_term_insights_and_plans.up.sql",
      "utf8",
    );
    const down = fs.readFileSync(
      "db/postgres/migrations/0008_long_term_insights_and_plans.down.sql",
      "utf8",
    );
    const compactSql = up.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");

    expect(up).toContain("SELECT pg_catalog.pg_advisory_xact_lock(682104001);");
    expect(up).toContain(
      "max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 7::bigint",
    );
    expect(up).toContain("MESSAGE = 'P2B_LONG_TERM_PLANS_MIGRATION_REJECTED'");
    for (const table of [
      "action_plans",
      "plan_actions",
      "plan_suggestions",
      "long_term_insights",
    ]) {
      expect(compactSql).toContain(
        `ALTER TABLE mindtrace.${table} ENABLE ROW LEVEL SECURITY;`,
      );
      expect(compactSql).toContain(
        `ALTER TABLE mindtrace.${table} FORCE ROW LEVEL SECURITY;`,
      );
      expect(compactSql).toContain(
        `CREATE POLICY deletion_${table}_delete ON mindtrace.${table} FOR DELETE TO mindtrace_deletion_owner USING (true);`,
      );
    }
    expect(compactSql).not.toMatch(
      /GRANT[^;]*DELETE[^;]*ON mindtrace\.(plan_suggestions|long_term_insights) TO mindtrace_app/i,
    );
    expect(compactSql).not.toMatch(/\bBYPASSRLS\b/i);
    expect(down).toContain(
      "DELETE FROM mindtrace_meta.schema_migrations WHERE version = 8;",
    );

    const actualDigest = createHash("sha256").update(up).digest("hex");
    expect(v2.allHashes[7]).toEqual([
      "0008_long_term_insights_and_plans.up.sql",
      actualDigest,
    ]);
    const cliOut = execFileSync(
      process.execPath,
      [
        "scripts/postgres-v2-bootstrap.cjs",
        "--check-sources",
        "--target-version=8",
      ],
      { encoding: "utf8" },
    );
    expect(cliOut.trim()).toBe("V2_SOURCES_VERIFIED");

    const verifier = require("../../scripts/postgres-v2-verify-0008.cjs") as {
      verifyP2bLongTermPlans0008: (opts: {
        createClient: () => never;
        secrets: unknown;
      }) => Promise<unknown>;
    };
    await expect(
      verifier.verifyP2bLongTermPlans0008({
        createClient: () => {
          throw new Error("SHOULD_NOT_CONNECT");
        },
        secrets: ["too-short"],
      }),
    ).rejects.toThrow("V2_CREDENTIAL_PAYLOAD_REJECTED");

    const runner = fs.readFileSync(
      "scripts/run-postgres-feedback-v2.ps1",
      "utf8",
    );
    expect(runner).toContain("[switch]$UpgradeTo0008");
    expect(runner).toContain("[switch]$Verify0008");
    expect(runner).toContain("UPGRADE FEEDBACK V2 TO 0008");
    expect(runner).toContain("VERIFY FEEDBACK V2 0008");
    expect(runner).toContain("verify_0008_passed");

    const psCheck = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        [
          ". 'scripts/postgres-v2-security.ps1'",
          "$u = Resolve-V2SchemaOptions $false $false $false $false $false $false $false $false $true $false",
          "$v = Resolve-V2SchemaOptions $false $false $false $false $false $false $false $false $false $true",
          "$err = $null; try { Resolve-V2SchemaOptions $false $false $false $false $true $false $false $false $false $true | Out-Null } catch { $err = $_.Exception.Message }",
          "@{ upgrade = $u; verify = $v; rejectBrowser = $err } | ConvertTo-Json -Compress -Depth 4",
        ].join("; "),
      ],
      { encoding: "utf8" },
    );
    const parsed = JSON.parse(psCheck.trim()) as {
      upgrade: {
        mode: string;
        targetVersion: number;
        applyPending: boolean;
        verify0008: boolean;
      };
      verify: {
        mode: string;
        targetVersion: number;
        applyPending: boolean;
        verify0008: boolean;
      };
      rejectBrowser: string;
    };
    expect(parsed.upgrade).toMatchObject({
      mode: "upgrade",
      targetVersion: 8,
      applyPending: true,
      verify0008: false,
    });
    expect(parsed.verify).toMatchObject({
      mode: "verify0008",
      targetVersion: 8,
      applyPending: false,
      verify0008: true,
    });
    expect(parsed.rejectBrowser).toBe("V2_VERIFY_0008_NO_BROWSER_FLAGS");
  });
});
