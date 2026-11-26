import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
vi.mock("pg", () => ({
  Client: class {
    constructor() {
      throw new Error("LIVE_FORBIDDEN");
    }
  },
}));
const mod = (await import(
  pathToFileURL(resolve("scripts/initialize-postgres-test-passwords.mjs")).href
)) as {
  testLogins: [string, string][];
  scramVerifier: (password: string, salt?: Buffer) => string;
  initializePasswords: (
    env: Record<string, string>,
    guards: string[],
    factory: (cfg: unknown) => unknown,
  ) => Promise<{ passed: boolean; state: string; rolesChanged: number | null }>;
};
const password = "synthetic-local-only-2026";
function fixture() {
  const env: Record<string, string> = {
    MINDTRACE_PG_INITIALIZE_AUTHORIZATION: "INITIALIZE_FIVE_LOCAL_TESTS",
    MINDTRACE_PG_HOST: "127.0.0.1",
    MINDTRACE_PG_PORT: "55432",
    MINDTRACE_PG_DATABASE: "mindtrace_schema_test",
    MINDTRACE_PG_TEST_ADMIN_PASSWORD: "synthetic-admin",
  };
  for (const [, key] of mod.testLogins) env[key] = password;
  const client = {
    on: vi.fn(),
    connect: vi.fn(async () => {}),
    query: vi.fn(
      async (q: string): Promise<{ rows: { safe_logging: boolean }[] }> => ({
        rows: q.includes("AS safe_logging") ? [{ safe_logging: true }] : [],
      }),
    ),
    end: vi.fn(async () => {}),
  };
  const factory = vi.fn(() => client);
  return {
    env,
    client,
    factory,
    guards: ["guard1", "guard2", "guard3", "guard4", "guard5"],
  };
}
it("SCRAM verifier matches independent stored/server key derivation and uses fresh salts", () => {
  const salt = Buffer.alloc(16, 7);
  const salted = pbkdf2Sync(password, salt, 4096, 32, "sha256");
  const stored = createHash("sha256")
    .update(createHmac("sha256", salted).update("Client Key").digest())
    .digest("base64");
  const server = createHmac("sha256", salted)
    .update("Server Key")
    .digest("base64");
  expect(mod.scramVerifier(password, salt)).toBe(
    `SCRAM-SHA-256$4096:${salt.toString("base64")}$${stored}:${server}`,
  );
  expect(mod.scramVerifier(password)).not.toBe(mod.scramVerifier(password));
  expect(() => mod.scramVerifier("short")).toThrow();
  expect(() => mod.scramVerifier("界".repeat(20))).toThrow();
});
it("all five role changes follow all safety guards in one transaction without plaintext SQL", async () => {
  const f = fixture();
  const r = await mod.initializePasswords(f.env, f.guards, f.factory);
  expect(r).toEqual({ passed: true, state: "committed", rolesChanged: 5 });
  const queries = f.client.query.mock.calls.map(([q]) => q);
  expect(queries.slice(0, 6)).toEqual(["BEGIN", ...f.guards]);
  expect(queries.at(-1)).toBe("COMMIT");
  const changes = queries.filter((q) => q.startsWith("ALTER ROLE"));
  expect(changes).toHaveLength(5);
  expect(changes.join(" ")).not.toContain(password);
  expect(changes.join(" ")).not.toMatch(/"postgres"|GRANT|BYPASSRLS/);
  for (const [role] of mod.testLogins)
    expect(
      changes.some((q) =>
        q.startsWith(`ALTER ROLE "${role}" PASSWORD 'SCRAM-SHA-256$4096:`),
      ),
    ).toBe(true);
  expect(f.client.end).toHaveBeenCalledOnce();
});
it.each(["authorization", "host", "admin-reuse", "mixed", "override"])(
  "rejects unsafe %s before constructing a connection",
  async (mode) => {
    const f = fixture();
    if (mode === "authorization")
      delete f.env.MINDTRACE_PG_INITIALIZE_AUTHORIZATION;
    if (mode === "host") f.env.MINDTRACE_PG_HOST = "production.invalid";
    if (mode === "admin-reuse")
      f.env.MINDTRACE_PG_TEST_ADMIN_PASSWORD = password;
    if (mode === "mixed") f.env[mod.testLogins[1][1]] = "different";
    if (mode === "override") f.env.PGSERVICE = "untrusted";
    expect(
      (await mod.initializePasswords(f.env, f.guards, f.factory)).passed,
    ).toBe(false);
    expect(f.factory).not.toHaveBeenCalled();
  },
);
it.each(["guard1", "ALTER ROLE", "COMMIT"])(
  "stops on %s failure without retry, redacts error and closes",
  async (failed) => {
    const f = fixture();
    f.client.query.mockImplementation(async (q) => {
      if (q.startsWith(failed)) throw new Error("PRIVATE " + password);
      return {
        rows: q.includes("AS safe_logging") ? [{ safe_logging: true }] : [],
      };
    });
    const r = await mod.initializePasswords(f.env, f.guards, f.factory);
    expect(r.passed).toBe(false);
    expect(r.state).toBe(failed === "COMMIT" ? "outcome_unknown" : "failed");
    expect(JSON.stringify(r)).not.toMatch(/PRIVATE|synthetic/);
    expect(f.client.end).toHaveBeenCalledOnce();
    expect(
      f.client.query.mock.calls.filter(([q]) => q.startsWith(failed)),
    ).toHaveLength(1);
  },
);
it("unified launcher excludes old repair modes and never asks for five old passwords", () => {
  const ps = readFileSync("scripts/run-postgres-session-local.ps1", "utf8");
  expect(ps).toContain("SELECT_ONE_PASSWORD_INITIALIZATION_MODE");
  expect(ps).toContain(
    "$InitializeTestPasswords -and $key -ne 'MINDTRACE_PG_TEST_ADMIN_PASSWORD'",
  );
  expect(
    ps.indexOf("CREDENTIAL_INITIALIZATION_FAILED_STOP_NO_RETRY"),
  ).toBeLessThan(ps.indexOf("$result.TestsExecuted=1"));
  const input = readFileSync(
    "scripts/postgres-shared-test-password.ps1",
    "utf8",
  );
  expect(input.match(/-AsSecureString/g)).toHaveLength(2);
  expect(input).toContain("INITIALIZE FIVE LOCAL TEST LOGINS");
  expect(input).not.toMatch(/Set-Content|WriteAllText|User'|Machine'/);
});
it("partial successful ALTERs followed by failure do not imply partial committed passwords", async () => {
  const f = fixture();
  let changes = 0;
  f.client.query.mockImplementation(async (q) => {
    if (q.startsWith("ALTER ROLE") && ++changes === 3)
      throw new Error("PRIVATE");
    return {
      rows: q.includes("AS safe_logging") ? [{ safe_logging: true }] : [],
    };
  });
  const r = await mod.initializePasswords(f.env, f.guards, f.factory);
  expect(r.passed).toBe(false);
  expect(r).toMatchObject({ rolesAttempted: 2, rollbackConfirmed: true });
  expect(f.client.query.mock.calls.some(([q]) => q === "COMMIT")).toBe(false);
});
