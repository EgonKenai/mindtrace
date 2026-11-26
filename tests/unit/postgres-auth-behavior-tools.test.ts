import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const constructed = vi.hoisted(() => vi.fn());
vi.mock("pg", () => ({
  Pool: class {
    constructor() {
      constructed();
    }
  },
}));
const source = readFileSync(
  "tests/postgres/auth-behavior.integration.test.ts",
  "utf8",
);
const config = readFileSync("vitest.postgres-auth.config.ts", "utf8");
const compact = source.replace(/\s+/g, "").replace(/,\]/g, "]");
const up = readFileSync(
  "db/postgres/migrations/0002_auth_storage.up.sql",
  "utf8",
);
describe("auth behavior tool offline checks, not live database evidence", () => {
  it("refuses missing authorization before constructing a database pool", async () => {
    const old = process.env.MINDTRACE_PG_AUTH_TEST_AUTHORIZATION;
    delete process.env.MINDTRACE_PG_AUTH_TEST_AUTHORIZATION;
    try {
      await expect(
        import("../postgres/auth-behavior.integration.test"),
      ).rejects.toThrow("LOCAL_AUTH_TEST_GATES_REQUIRED_NO_CONNECTION");
    } finally {
      if (old === undefined)
        delete process.env.MINDTRACE_PG_AUTH_TEST_AUTHORIZATION;
      else process.env.MINDTRACE_PG_AUTH_TEST_AUTHORIZATION = old;
    }
    expect(constructed).not.toHaveBeenCalled();
  });
  it.each([
    "127.0.0.1",
    "55432",
    "mindtrace_schema_test",
    "D:/MindTraceLocal/postgres16-test/data",
    "160016",
    "migration",
    "checksum",
  ])("pins preflight %s", (value) => expect(source).toContain(value));
  it.each(["gateway", "worker", "app", "identity", "public"])(
    "requires a separate nonprivileged %s connection",
    (role) => {
      expect(source).toContain(role);
      expect(compact).toContain("row.rows[0].unsafe===false");
    },
  );
  it("requires blocking evidence and distinct backend PIDs before commit", () => {
    expect(source).toContain("pg_blocking_pids");
    expect(compact).toContain("check(aPid!==bPid)");
    expect(source.indexOf("check(observed)")).toBeLessThan(
      source.indexOf('await a.query("COMMIT")'),
    );
    expect(source).not.toMatch(/pg_sleep\s*\(/);
  });
  it("keeps retries disabled and never collects the real test with ordinary unit tests", () => {
    expect(config).toContain("retry: 0");
    expect(config).toContain(
      "tests/postgres/auth-behavior.integration.test.ts",
    );
    expect(source).not.toMatch(/\.skip\(|\.todo\(|\.fails\(/);
  });
  it.each([
    "create_then_delete_lock",
    "delete_then_create_lock",
    "refresh_single_winner",
    "challenge_double_consumer",
    "rate_atomic_denial",
  ])("prepares real contention case %s", (label) =>
    expect(source).toContain(`test("${label}"`),
  );
  it("records fixed results only and preserves failed fixtures", () => {
    expect(compact).toContain("if(passed)");
    expect(source).toContain('status: "not_covered"');
    expect(compact).toContain("observedLocks:locks");
    expect(source).not.toMatch(
      /console\.|error\.message|error\.stack|\.env\.local|initdb|pg_ctl/,
    );
  });
  it("retains rolling idle renewal and explicit absolute-cap regression assertions", () => {
    expect(up).toContain("idle_expires_at<=last_seen_at+interval '24 hours'");
    expect(up).toContain(
      "least(absolute_expires_at,at_time+interval '24 hours')",
    );
    expect(compact).toContain(
      'awaitpool("gateway").query("SELECTmindtrace_auth.touch_session($1)",[h])',
    );
  });
  it("pins the reviewed undeployed 0002 revision", () => {
    expect(createHash("sha256").update(up).digest("hex")).toBe(
      "16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693",
    );
  });
});
