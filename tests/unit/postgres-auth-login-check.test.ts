import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("pg", () => ({
  Client: class {
    constructor() {
      throw new Error("REAL_CONNECTION_FORBIDDEN");
    }
  },
}));
const moduleUrl = pathToFileURL(
  resolve("scripts/postgres-auth-login-check.mjs"),
).href;
type Row = { role: string; status: string; sqlState: string | null };
type Report = { passed: boolean; rows: Row[]; failure?: string };
type Verify = (
  env: Record<string, string | undefined>,
  factory?: (config: Record<string, unknown>) => unknown,
) => Promise<Report>;
const { diagnoseAllTestLogins } = (await import(moduleUrl)) as {
  diagnoseAllTestLogins: Verify;
};
it("read-only recovery diagnoses app and all four other 28P01 failures without retries", async () => {
  const f = fixture();
  const report = await diagnoseAllTestLogins(f.env, (config) => {
    const c = f.create(config);
    if (config.user !== "postgres")
      c.connect.mockRejectedValue({ code: "28P01" });
    return c;
  });
  expect(report.rows.map((r) => r.status)).toEqual([
    "passed",
    "failed",
    "failed",
    "failed",
    "failed",
    "failed",
  ]);
  expect(f.create).toHaveBeenCalledTimes(6);
  for (const c of f.connections) expect(c.connect).toHaveBeenCalledTimes(1);
});
const {
  verifyLocalAuthLogins,
  verifyLocalAppLogin,
  diagnoseRemainingLogins,
  verifyRemainingLogin,
  loginChecks,
} = (await import(moduleUrl)) as {
  loginChecks: [string, string][];
  verifyLocalAuthLogins: (
    env: Record<string, string | undefined>,
    factory?: (config: Record<string, unknown>) => unknown,
  ) => Promise<Report>;
  verifyLocalAppLogin: Verify;
  diagnoseRemainingLogins: Verify;
  verifyRemainingLogin: (
    env: Record<string, string | undefined>,
    role: string,
    factory?: (config: Record<string, unknown>) => unknown,
  ) => Promise<Report>;
};
function fixture() {
  const env: Record<string, string | undefined> = {
    MINDTRACE_PG_AUTH_TEST_AUTHORIZATION: "LOCAL_AUTH_BEHAVIOR_ONLY",
    MINDTRACE_PG_HOST: "127.0.0.1",
    MINDTRACE_PG_PORT: "55432",
    MINDTRACE_PG_DATABASE: "mindtrace_schema_test",
  };
  for (const [, key] of loginChecks) env[key] = "synthetic-password-not-real";
  const connections: {
    connect: ReturnType<typeof vi.fn>;
    query: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  }[] = [];
  const create = vi.fn((config: Record<string, unknown>) => {
    const connection = {
      on: vi.fn(),
      connect: vi.fn().mockResolvedValue(undefined),
      end: vi.fn().mockResolvedValue(undefined),
      query: vi.fn(async (sql: string) => ({
        rows: [
          sql.includes("pg_hba_file_rules")
            ? { directory_ok: true, password_policy_ok: true }
            : {
                role: config.user,
                target: true,
                rolsuper: config.user === "postgres",
                rolbypassrls: false,
                rolcreatedb: false,
                rolcreaterole: false,
                rolreplication: false,
              },
        ],
      })),
    };
    connections.push(connection);
    return connection;
  });
  return { env, create, connections };
}
describe("sequential real-login precheck with injected offline clients", () => {
  it("collects all remaining 28P01 failures once without resetting or retrying", async () => {
    const f = fixture();
    const factory = (config: Record<string, unknown>) => {
      const c = f.create(config);
      if (
        config.user === "mindtrace_local_identity_test" ||
        config.user === "mindtrace_local_auth_worker_test"
      )
        c.connect.mockRejectedValue({ code: "28P01" });
      return c;
    };
    const result = await diagnoseRemainingLogins(f.env, factory);
    expect(result.passed).toBe(false);
    expect(f.create).toHaveBeenCalledTimes(6);
    expect(
      result.rows
        .filter((row) => row.status === "failed")
        .map((row) => row.role),
    ).toEqual([
      "mindtrace_local_identity_test",
      "mindtrace_local_auth_worker_test",
    ]);
    expect(result.rows[5].status).toBe("passed");
  });
  it.each(["postgres", "mindtrace_local_app_test"])(
    "stops instead of proposing a reset for protected %s",
    async (role) => {
      const f = fixture();
      const factory = (config: Record<string, unknown>) => {
        const c = f.create(config);
        if (config.user === role)
          c.connect.mockRejectedValue({ code: "28P01" });
        return c;
      };
      const result = await diagnoseRemainingLogins(f.env, factory);
      expect(result.passed).toBe(false);
      expect(f.create.mock.calls.at(-1)?.[0].user).toBe(role);
      expect(result.rows.at(-1)?.status).toBe("not_attempted");
    },
  );
  it("stops diagnosis on a non-password error even for an allowed remaining login", async () => {
    const f = fixture();
    const factory = (config: Record<string, unknown>) => {
      const c = f.create(config);
      if (config.user === "mindtrace_local_identity_test")
        c.connect.mockRejectedValue({ code: "42501" });
      return c;
    };
    const result = await diagnoseRemainingLogins(f.env, factory);
    expect(result.rows[2].sqlState).toBe("42501");
    expect(f.create).toHaveBeenCalledTimes(3);
  });
  it("only verifies an explicitly authorized remaining role after reset", async () => {
    const f = fixture();
    f.env.MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION =
      "RESET_REMAINING_LOCAL_ONLY";
    for (const role of ["postgres", "mindtrace_local_app_test", "untrusted"]) {
      expect((await verifyRemainingLogin(f.env, role, f.create)).passed).toBe(
        false,
      );
    }
    expect(f.create).not.toHaveBeenCalled();
    expect(
      (
        await verifyRemainingLogin(
          f.env,
          "mindtrace_local_identity_test",
          f.create,
        )
      ).passed,
    ).toBe(true);
    expect(f.create).toHaveBeenCalledTimes(1);
  });
  it("keeps remaining-reset mode mutually exclusive with app reset and fences it by diagnosis", () => {
    const source = readFileSync("scripts/run-postgres-auth-local.ps1", "utf8");
    expect(source).toContain(
      "REMAINING_RESET_REQUIRES_RESUME_WITHOUT_APP_RESET",
    );
    expect(source).toContain("$row.sqlState -ne '28P01'");
    expect(source).toContain("$row.role -notin $allowed");
  });
  it("requires explicit app-reset authorization before any app-only connection", async () => {
    const f = fixture();
    expect((await verifyLocalAppLogin(f.env, f.create)).passed).toBe(false);
    expect(f.create).not.toHaveBeenCalled();
  });
  it("verifies only the app login immediately, without requiring or using other passwords", async () => {
    const f = fixture();
    for (const [, key] of loginChecks)
      if (key !== "MINDTRACE_PG_APP_PASSWORD") delete f.env[key];
    f.env.MINDTRACE_PG_APP_RESET_AUTHORIZATION = "RESET_LOCAL_APP_ONLY";
    const report = await verifyLocalAppLogin(f.env, f.create);
    expect(report.passed).toBe(true);
    expect(report.rows).toEqual([
      { role: "mindtrace_local_app_test", status: "passed", sqlState: null },
    ]);
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.create.mock.calls[0][0].user).toBe("mindtrace_local_app_test");
  });
  it("limits reset to the fixed app role and verifies it before collecting remaining passwords", () => {
    const source = readFileSync("scripts/run-postgres-auth-local.ps1", "utf8");
    expect(source).toContain("\\password mindtrace_local_app_test");
    expect(source).toContain("APP_RESET_REQUIRES_REVIEWED_RESUME");
    expect(source.indexOf("$run --app-only")).toBeLessThan(
      source.indexOf("foreach ($key in $passwords.Keys)"),
    );
    expect(source).toContain("APP_PASSWORD_VERIFICATION_FAILED_STOP_NO_RETRY");
    expect(source).toContain("APP_RESET_SCOPE_OR_AUTH_POLICY_REJECTED");
  });
  it("authenticates each fixed role exactly once then closes every connection", async () => {
    const f = fixture();
    const report = await verifyLocalAuthLogins(f.env, f.create);
    expect(report.passed).toBe(true);
    expect(report.rows.map((row) => row.role)).toEqual(
      loginChecks.map(([role]) => role),
    );
    expect(f.create).toHaveBeenCalledTimes(6);
    for (const [config] of f.create.mock.calls)
      expect(config).toMatchObject({
        host: "127.0.0.1",
        port: 55432,
        database: "mindtrace_schema_test",
        ssl: false,
      });
    for (const c of f.connections) {
      expect(c.connect).toHaveBeenCalledTimes(1);
      expect(c.end).toHaveBeenCalledTimes(1);
    }
    expect(JSON.stringify(report)).not.toContain("synthetic-password");
  });
  it.each(loginChecks)(
    "stops on %s authentication failure without trying later roles",
    async (role) => {
      const f = fixture();
      const create = (config: Record<string, unknown>) => {
        const c = f.create(config);
        if (config.user === role)
          c.connect.mockRejectedValue(
            Object.assign(new Error("synthetic-secret-private-message"), {
              code: "28P01",
            }),
          );
        return c;
      };
      const result = await verifyLocalAuthLogins(f.env, create);
      const i = loginChecks.findIndex(([name]) => name === role);
      expect(result.passed).toBe(false);
      expect(result.rows[i]).toEqual({
        role,
        status: "failed",
        sqlState: "28P01",
      });
      expect(f.create).toHaveBeenCalledTimes(i + 1);
      expect(
        result.rows.slice(i + 1).every((row) => row.status === "not_attempted"),
      ).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(
        /synthetic-secret|private-message|password-not-real/,
      );
    },
  );
  it.each([
    "MINDTRACE_PG_AUTH_TEST_AUTHORIZATION",
    "MINDTRACE_PG_TEST_ADMIN_PASSWORD",
    "MINDTRACE_PG_APP_PASSWORD",
  ])("rejects missing %s before connection", async (key) => {
    const f = fixture();
    delete f.env[key];
    expect((await verifyLocalAuthLogins(f.env, f.create)).passed).toBe(false);
    expect(f.create).not.toHaveBeenCalled();
  });
  it("rejects a trust/password-bypass HBA policy instead of claiming password verification", async () => {
    const f = fixture();
    const create = (config: Record<string, unknown>) => {
      const c = f.create(config);
      c.query.mockImplementation(async (sql: string) => ({
        rows: [
          sql.includes("pg_hba_file_rules")
            ? { directory_ok: true, password_policy_ok: false }
            : {
                role: "postgres",
                target: true,
                rolsuper: true,
                rolbypassrls: false,
                rolcreatedb: false,
                rolcreaterole: false,
                rolreplication: false,
              },
        ],
      }));
      return c;
    };
    expect((await verifyLocalAuthLogins(f.env, create)).passed).toBe(false);
    expect(f.create).toHaveBeenCalledTimes(1);
  });
  it("executes the precheck before Vitest and leaves test count zero on failed verification", () => {
    const source = readFileSync("scripts/run-postgres-auth-local.ps1", "utf8");
    expect(source.indexOf("postgres-auth-login-check.mjs")).toBeLessThan(
      source.indexOf("$result.TestsExecuted=1"),
    );
    expect(source).toContain("LOGIN_VERIFICATION_FAILED_NO_BEHAVIOR_TEST");
  });
});
