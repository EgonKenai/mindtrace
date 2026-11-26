import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, it, expect } from "vitest";
const require = createRequire(import.meta.url);
const profiles = require("../../scripts/postgres-test-targets.cjs");
const { inspect } = require("../../scripts/postgres-v2-inspect.cjs");
const {
  tracker,
  sanitize,
} = require("../../scripts/postgres-v2-diagnostics.cjs");
const snapshot = {
  host: "127.0.0.1",
  port: 55433,
  database: "postgres",
  dataDirectory: "D:/MindTraceLocal/postgres16-feedback-v2/data",
  versionNumber: 160016,
  serverEncoding: "UTF8",
};
async function run(
  overrides: Record<string, unknown> = {},
  cluster: string | null = null,
) {
  const events: Record<string, unknown>[] = [];
  const sql: string[] = [];
  const d = tracker((r: Record<string, unknown>) =>
    events.push({ stage: r.stage, ...sanitize(r) }),
  );
  const client = {
    on: () => {},
    connect: async () => {},
    end: async () => {},
    query: async (q: string) => {
      sql.push(q);
      if (q.includes("current_database()")) {
        expect(q).toContain("host(inet_server_addr())");
        expect(q).not.toContain("inet_server_addr()::text");
        return { rows: [{ ...snapshot, ...overrides }] };
      }
      if (q.includes("pg_control_system")) return { rows: [{ id: "12345" }] };
      return { rows: [{ present: false }] };
    },
  };
  let failure = false;
  try {
    await inspect(() => client, Array(6).fill("x".repeat(43)), cluster, d);
  } catch {
    failure = true;
  }
  return { events, sql, failure };
}
describe("strict V2 per-field identity diagnostics", () => {
  if (process.platform === "win32")
    it("preserves false boolean diagnostics in PowerShell failure propagation", () => {
      const helper = path.resolve("scripts/postgres-v2-process.ps1"),
        fixture = path.resolve("tests/fixtures/v2-process-child.cjs");
      const command = `$ErrorActionPreference='Stop';. '${helper}';$script:proof=$null;try{[void](Invoke-V2Bounded (New-V2ProcessInfo '${process.execPath}' ('"${fixture}" diagnostic-failure') '${process.cwd()}') '' $true $false 5000 8000 -OnResult {param($r);$script:proof=$r})}catch{};if($script:proof.hostMatch -isnot [bool] -or $script:proof.hostMatch -ne $false -or $script:proof.systemIdentifierChecked -ne $false -or $script:proof.ContainsKey('systemIdentifierMatch')){throw 'OFFLINE_BOOLEAN_PROPAGATION_FAILED'};Write-Output 'OFFLINE_BOOLEAN_PASSED'`;
      expect(
        execFileSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", command],
          { encoding: "utf8", timeout: 15000 },
        ).trim(),
      ).toBe("OFFLINE_BOOLEAN_PASSED");
    }, 20000);
  it("accepts only the precise database for each connection context", () => {
    expect(profiles.verifyServer(snapshot, "feedback-v2", true)).toBe(true);
    expect(() =>
      profiles.verifyServer(
        { ...snapshot, database: "mindtrace_cn_feedback_test" },
        "feedback-v2",
        true,
      ),
    ).toThrow();
    expect(() =>
      profiles.verifyServer(snapshot, "feedback-v2", false),
    ).toThrow();
    expect(
      profiles.verifyServer(
        { ...snapshot, database: "mindtrace_cn_feedback_test" },
        "feedback-v2",
        false,
      ),
    ).toBe(true);
  });
  it("queries host() rather than converting inet to text; prepared credentials skip system binding", async () => {
    const r = await run();
    expect(r.failure).toBe(false);
    expect(r.sql.some((q) => q.includes("pg_control_system"))).toBe(false);
    const record = r.events.find(
      (e) => e.stage === "instance_identity" && e.status === "success",
    )!;
    expect(record.hostMatch).toBe(true);
    expect(record.systemIdentifierChecked).toBe(false);
    expect(record).not.toHaveProperty("systemIdentifierMatch");
  });
  it.each([
    ["host", "127.0.0.1/32", "hostMatch"],
    ["host", "127.0.0.2", "hostMatch"],
    ["host", "::1", "hostMatch"],
    ["port", 55432, "portMatch"],
    ["database", "mindtrace_schema_test", "databaseMatch"],
    ["database", "arbitrary", "databaseMatch"],
    ["dataDirectory", "PRIVATE_PATH", "dataDirectoryMatch"],
    ["versionNumber", 160015, "versionMatch"],
    ["serverEncoding", "SQL_ASCII", "encodingMatch"],
  ])(
    "rejects mismatched %s=%s without logging actual data",
    async (key, value, field) => {
      const r = await run({ [key]: value });
      expect(r.failure).toBe(true);
      const failed = r.events.find((e) => e.status === "failed")!;
      expect(failed[field]).toBe(false);
      expect(failed.errorCategory).toBe("identity_mismatch");
      expect(JSON.stringify(r.events)).not.toContain("PRIVATE_PATH");
      expect(JSON.stringify(r.events)).not.toContain("x".repeat(43));
    },
  );
  it("distinguishes system identifier mismatch from ordinary fields", async () => {
    const r = await run({}, "67890");
    const failed = r.events.find((e) => e.status === "failed")!;
    expect(failed.hostMatch).toBe(true);
    expect(failed.systemIdentifierChecked).toBe(true);
    expect(failed.systemIdentifierMatch).toBe(false);
    expect(JSON.stringify(r.events)).not.toContain("67890");
    expect(JSON.stringify(r.events)).not.toContain("12345");
  });
  it("records a successful binding without the identifier", async () => {
    const r = await run({}, "12345");
    expect(r.failure).toBe(false);
    expect(r.events.some((e) => e.systemIdentifierMatch === true)).toBe(true);
  });
  it("sanitizer accepts boolean identity fields only", () => {
    expect(
      sanitize({
        hostMatch: "SECRET",
        portMatch: true,
        systemIdentifierMatch: "12345",
        path: "SECRET",
      }),
    ).toEqual({ portMatch: true });
  });
});
