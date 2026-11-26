import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, it, expect } from "vitest";
const require = createRequire(import.meta.url);
const {
  tracker,
  sanitize,
} = require("../../scripts/postgres-v2-diagnostics.cjs");
const { inspect } = require("../../scripts/postgres-v2-inspect.cjs");
describe("V2 read-only diagnostic metadata", () => {
  it.each([
    ["module_load", {}, "module_load_failed"],
    ["payload_validation", {}, "payload_invalid"],
    ["connection_open", { code: "28P01" }, "authentication_failed"],
    ["connection_open", { code: "ECONNREFUSED" }, "connection_failed"],
    ["table_count_check", { code: "42501" }, "sql_failed"],
    [
      "instance_identity",
      { message: "LOCAL_TEST_SERVER_MISMATCH" },
      "identity_mismatch",
    ],
    ["connection_close", {}, "tool_failed"],
  ])("classifies %s without raw errors", async (stage, error, kind) => {
    const events: Record<string, unknown>[] = [];
    const d = tracker((r: Record<string, unknown>) => events.push(sanitize(r)));
    await expect(
      d.step(stage, async () => {
        throw {
          ...error,
          message: (error as { message?: string }).message ?? "PRIVATE_SECRET",
        };
      }),
    ).rejects.toBeDefined();
    expect(d.failure.errorCategory).toBe(kind);
    expect(JSON.stringify(events)).not.toContain("PRIVATE_SECRET");
    expect(events.map((r) => r.status)).toEqual(["start", "failed"]);
  });
  it("records actual last success and original failure even if cleanup fails", async () => {
    const d = tracker();
    await d.step("module_load", async () => {});
    await expect(
      d.step("connection_open", async () => {
        throw { code: "28P01" };
      }),
    ).rejects.toBeDefined();
    await expect(
      d.step("connection_close", async () => {
        throw Error("private");
      }),
    ).rejects.toBeDefined();
    expect(d.failure.lastSuccessfulStage).toBe("module_load");
    expect(d.failure.failureStage).toBe("connection_open");
  });
  it("invalid payload fails before constructing a client", async () => {
    let connected = false;
    const d = tracker();
    await expect(
      inspect(
        () => {
          connected = true;
        },
        [],
        null,
        d,
      ),
    ).rejects.toThrow();
    expect(connected).toBe(false);
    expect(d.failure.errorCategory).toBe("payload_invalid");
  });
  it("real inspect flow records SQL rejection after successful connection", async () => {
    const d = tracker();
    const c = {
      on: () => {},
      connect: async () => {},
      query: async () => {
        throw { code: "25006", detail: "PRIVATE" };
      },
      end: async () => {},
    };
    await expect(
      inspect(() => c, Array(6).fill("x".repeat(43)), null, d),
    ).rejects.toBeDefined();
    expect(d.failure.failureStage).toBe("readonly_transaction_start");
    expect(d.failure.sqlState).toBe("25006");
  });
  it("rejects unknown SQLSTATE and arbitrary properties", () => {
    expect(
      sanitize({
        status: "failed",
        sqlState: "SECRET",
        password: "SECRET",
        identityPassed: false,
      }),
    ).toEqual({ status: "failed", identityPassed: false });
  });
  if (process.platform === "win32")
    it("PowerShell saves sanitized child exit result before throwing", () => {
      const helper = path.resolve("scripts/postgres-v2-process.ps1");
      const fixture = path.resolve("tests/fixtures/v2-process-child.cjs");
      const command = `$ErrorActionPreference='Stop';. '${helper}';$script:proof=$null;$failed=$false;try{[void](Invoke-V2Bounded (New-V2ProcessInfo '${process.execPath}' ('"${fixture}" diagnostic-failure') '${process.cwd()}') '' $true $false 5000 8000 -OnResult {param($r);$script:proof=$r})}catch{$failed=$_.Exception.Message -ceq 'V2_PROCESS_NONZERO'};if(-not $failed -or $script:proof.exitCode -ne 1 -or $script:proof.errorCategory -cne 'authentication_failed' -or $script:proof.sqlState -cne '28P01' -or ($script:proof|ConvertTo-Json) -match 'DO_NOT_PERSIST'){throw 'OFFLINE_RESULT_PROPAGATION_FAILED'};Write-Output 'OFFLINE_RESULT_PROPAGATION_PASSED'`;
      expect(
        execFileSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", command],
          { encoding: "utf8", timeout: 15000 },
        ).trim(),
      ).toBe("OFFLINE_RESULT_PROPAGATION_PASSED");
    }, 20000);
});
