import { createRequire } from "node:module";
import fs from "node:fs";
import { describe, it, expect } from "vitest";
const require = createRequire(import.meta.url);
const profiles = require("../../scripts/postgres-test-targets.cjs") as {
  target: (id: string) => Record<string, unknown>;
  verifyServer: (s: Record<string, unknown>, id: string) => boolean;
  plan: () => {
    executable: boolean;
    phases: string[];
    blockers: string[];
    noAutomaticDown: boolean;
  };
};
describe("independent PostgreSQL target design, no database operations", () => {
  it("isolates new data directory, database and port from legacy", () => {
    const a = profiles.target("legacy"),
      b = profiles.target("feedback-v2");
    for (const key of ["dataDirectory", "database", "port"])
      expect(a[key]).not.toBe(b[key]);
    expect(b.host).toBe("127.0.0.1");
    expect(Object.isFrozen(b)).toBe(true);
  });
  it.each([
    "production",
    "cn",
    "global",
    "127.0.0.1:5432",
    "postgres://example.com/db",
    "",
  ])("rejects arbitrary profile %s", (id) => {
    expect(() => profiles.target(id)).toThrow("UNKNOWN_LOCAL_TEST_PROFILE");
  });
  it.each([
    "host",
    "port",
    "database",
    "dataDirectory",
    "versionNumber",
    "serverEncoding",
  ])("rejects a mismatched %s instead of falling back", (key) => {
    const server: Record<string, unknown> = {
      ...profiles.target("feedback-v2"),
      serverEncoding: "UTF8",
    };
    server[key] = "untrusted";
    expect(() => profiles.verifyServer(server, "feedback-v2")).toThrow();
  });
  it("requires the observed server identity, not only a selected profile", () => {
    expect(
      profiles.verifyServer(
        { ...profiles.target("feedback-v2"), serverEncoding: "UTF8" },
        "feedback-v2",
      ),
    ).toBe(true);
    expect(() =>
      profiles.verifyServer(
        {
          ...profiles.target("legacy"),
          versionNumber: 160016,
          serverEncoding: "UTF8",
        },
        "feedback-v2",
      ),
    ).toThrow();
  });
  it("orders migrations and leaves live execution disabled", () => {
    const p = profiles.plan();
    expect(p.executable).toBe(false);
    expect(p.blockers.length).toBeGreaterThan(0);
    expect(p.phases.filter((x) => x.startsWith("apply_"))).toEqual([
      "apply_0001",
      "apply_0002",
      "apply_0003",
      "apply_0004",
    ]);
    expect(p.noAutomaticDown).toBe(true);
  });
  it("planner has no initialization, SQL, credential generation or filesystem writes", () => {
    const source = fs.readFileSync(
      "scripts/plan-postgres-feedback-cluster.ps1",
      "utf8",
    );
    expect(source).toContain("PLAN_ONLY_NO_LIVE_ADAPTER");
    expect(source).not.toMatch(
      /New-Item|Set-Content|WriteAll|Start-Process|& .*initdb|& .*pg_ctl|ALTER ROLE|CREATE DATABASE/,
    );
    expect(source).toContain("NEW_TARGET_ALREADY_EXISTS_STOP_NO_OVERWRITE");
    expect(source).toContain("NEW_TARGET_PORT_IN_USE");
  });
});
