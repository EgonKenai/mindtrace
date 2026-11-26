import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readPostgresConfig,
  validatePostgresConfig,
} from "@/server/data/postgres/config";
import {
  PostgresPool,
  postgresTypeParser,
  type DatabaseResult,
  type DriverClient,
  type DriverPool,
} from "@/server/data/postgres/connection";
import {
  classifyDatabaseError,
  PostgresError,
  reportDatabaseFailure,
} from "@/server/data/postgres/errors";
import {
  createIdentityTransactions,
  createUserTransactions,
  type TransactionQuery,
} from "@/server/data/postgres/transaction";
import {
  instantFromColumns,
  instantFromTimestamp,
  instantToColumns,
  instantToTimestamp,
} from "@/server/data/postgres/time";
import { userScopeSchema } from "@/server/data/contracts/shared";

const config = validatePostgresConfig({
  role: "application",
  host: "127.0.0.1",
  port: 55432,
  database: "mindtrace_schema_test",
  user: "fictional_app",
  password: "synthetic-password",
  tls: false,
});
const scope = userScopeSchema.parse({ appUserId: "fictional-a" });
function fixture(role: "application" | "identity" = "application") {
  const calls: string[] = [];
  const query = vi.fn(
    async (sql: string, parameters?: unknown[]): Promise<DatabaseResult> => {
      void parameters;
      calls.push(sql);
      return {
        rows: sql.includes("AS allowed") ? [{ allowed: true }] : [],
        rowCount: 0,
      };
    },
  );
  const release = vi.fn();
  const client: DriverClient = { query, release };
  const driver: DriverPool = {
    connect: vi.fn(async () => client),
    end: vi.fn(async () => {}),
  };
  const logger = vi.fn();
  const pool = new PostgresPool({ ...config, role }, driver, logger);
  return {
    calls,
    query,
    release,
    client,
    driver,
    logger,
    pool,
    tx: createUserTransactions.bind(null, pool),
  };
}
afterEach(() => vi.useRealTimers());

describe("PostgreSQL configuration and safe errors", () => {
  it("requires explicit server configuration without pg environment defaults", () => {
    expect(() => readPostgresConfig({}, "application")).toThrow(
      "POSTGRES_CONFIGURATION",
    );
    const env = {
      MINDTRACE_PG_HOST: "127.0.0.1",
      MINDTRACE_PG_PORT: "55432",
      MINDTRACE_PG_DATABASE: "mindtrace_schema_test",
      MINDTRACE_PG_TLS: "false",
      MINDTRACE_PG_APP_USER: "fictional",
      MINDTRACE_PG_APP_PASSWORD: "private",
    };
    expect(readPostgresConfig(env, "application").user).toBe("fictional");
    expect(() => readPostgresConfig(env, "identity")).toThrow(
      "POSTGRES_CONFIGURATION",
    );
  });
  it.each([
    { ...config, host: "remote.example", tls: false },
    { ...config, password: "" },
    { ...config, connectionString: "postgres://private" },
    { ...config, max: 0 },
  ])("rejects unsafe configuration", (value) => {
    expect(() => validatePostgresConfig(value)).toThrow(
      "POSTGRES_CONFIGURATION",
    );
  });
  it.each([
    ["23505", "conflict"],
    ["40001", "conflict"],
    ["40P01", "conflict"],
    ["23514", "invalid_data"],
    ["22003", "invalid_data"],
    ["42501", "permission"],
    ["28P01", "permission"],
    ["57014", "timeout"],
    ["55P03", "timeout"],
    ["08006", "connection"],
    ["ECONNRESET", "connection"],
  ])("classifies %s without original details", (code, category) => {
    const result = classifyDatabaseError({
      code,
      message: "password diary SQL params",
      detail: "private",
    });
    expect(result.category).toBe(category);
    expect(JSON.stringify(result)).not.toContain("private");
    expect(result.message).not.toContain("diary");
    expect(result.cause).toBeUndefined();
  });
  it("recognizes pg read deadline and drops unknown exception messages", () => {
    expect(
      classifyDatabaseError(new Error("Query read timeout")).category,
    ).toBe("timeout");
    expect(classifyDatabaseError(new Error("secret SQL")).message).toBe(
      "POSTGRES_TRANSACTION",
    );
  });
  it("ignores logging failure", () => {
    expect(() =>
      reportDatabaseFailure(
        () => {
          throw new Error("private");
        },
        "idle",
        new PostgresError("connection"),
      ),
    ).not.toThrow();
  });
  it("closes once and refuses new borrowing", async () => {
    const f = fixture();
    expect(JSON.stringify(f.pool)).not.toContain("synthetic-password");
    await Promise.all([f.pool.close(), f.pool.close()]);
    expect(f.driver.end).toHaveBeenCalledTimes(1);
    await expect(f.pool.acquire()).rejects.toMatchObject({
      category: "closed",
    });
  });
  it("sanitizes pool close failures", async () => {
    const f = fixture();
    vi.mocked(f.driver.end).mockRejectedValue(new Error("secret"));
    await expect(f.pool.close()).rejects.toThrow("POSTGRES_TRANSACTION");
    expect(JSON.stringify(f.logger.mock.calls)).not.toContain("secret");
  });
});

describe("transaction lifecycle without sockets", () => {
  it("uses the same client, parameterizes user context and releases after commit", async () => {
    const f = fixture();
    const result = await createUserTransactions(f.pool).run(
      scope,
      async (tx) => {
        await tx.query("SELECT $1", ["synthetic"]);
        return 42;
      },
    );
    expect(result).toBe(42);
    expect(f.driver.connect).toHaveBeenCalledTimes(1);
    expect(f.calls[0]).toBe("BEGIN");
    expect(f.query).toHaveBeenCalledWith(
      "SELECT mindtrace.set_local_user($1)",
      [scope.appUserId],
    );
    expect(f.calls.at(-1)).toBe("COMMIT");
    expect(f.release).toHaveBeenCalledExactlyOnceWith(false);
  });
  it("keeps identity transactions separate and without user GUC or SET ROLE", async () => {
    const f = fixture("identity");
    expect(() => createUserTransactions(f.pool)).toThrow("POSTGRES_PERMISSION");
    await createIdentityTransactions(f.pool).run(async () => 1);
    expect(f.calls.join(" ")).not.toContain("set_local_user");
    expect(f.calls.join(" ")).not.toMatch(/SET ROLE/i);
    expect(() => createIdentityTransactions(fixture().pool)).toThrow(
      "POSTGRES_PERMISSION",
    );
  });
  it("rejects invalid scope without borrowing", async () => {
    const f = fixture();
    const invalidScope = { ...scope, uid: "injected" };
    await expect(
      createUserTransactions(f.pool).run(invalidScope, async () => 0),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.driver.connect).not.toHaveBeenCalled();
  });
  it("denies unsafe database role before business SQL", async () => {
    const f = fixture();
    f.query.mockImplementation(async (sql) => {
      f.calls.push(sql);
      return { rows: [{ allowed: false }], rowCount: 1 };
    });
    const operation = vi.fn();
    await expect(
      createUserTransactions(f.pool).run(scope, operation),
    ).rejects.toMatchObject({ category: "permission" });
    expect(operation).not.toHaveBeenCalled();
    expect(f.calls).toContain("ROLLBACK");
  });
  it("rolls back SQL failure, releases reusable connection, and redacts logs", async () => {
    const f = fixture();
    await expect(
      createUserTransactions(f.pool).run(scope, async () => {
        throw {
          code: "23514",
          message: "private note password",
          parameters: ["secret"],
        };
      }),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.calls.at(-1)).toBe("ROLLBACK");
    expect(f.release).toHaveBeenCalledExactlyOnceWith(false);
    expect(f.logger).toHaveBeenCalledExactlyOnceWith({
      event: "postgres_failure",
      phase: "transaction",
      category: "invalid_data",
    });
  });
  it("destroys a connection when rollback fails", async () => {
    const f = fixture();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, p) => {
      if (sql === "ROLLBACK") throw { code: "ECONNRESET" };
      return original(sql, p);
    });
    await expect(
      createUserTransactions(f.pool).run(scope, async () => {
        throw { code: "23514" };
      }),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("destroys unsynchronized client-side query timeout", async () => {
    const f = fixture();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, p) => {
      if (sql === "SELECT slow") throw new Error("Query read timeout");
      return original(sql, p);
    });
    await expect(
      createUserTransactions(f.pool).run(scope, (tx) =>
        tx.query("SELECT slow"),
      ),
    ).rejects.toMatchObject({ category: "timeout" });
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(f.calls).not.toContain("COMMIT");
  });
  it("does not commit after a swallowed query error", async () => {
    const f = fixture();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, p) => {
      if (sql === "SELECT broken") throw { code: "23514" };
      return original(sql, p);
    });
    await expect(
      createUserTransactions(f.pool).run(scope, async (tx) => {
        try {
          await tx.query("SELECT broken");
        } catch {}
      }),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.calls).not.toContain("COMMIT");
  });
  it("sanitizes acquisition failures without attempting release", async () => {
    const f = fixture();
    vi.mocked(f.driver.connect).mockRejectedValue({
      code: "ECONNREFUSED",
      message: "secret",
    });
    await expect(
      createUserTransactions(f.pool).run(scope, async () => 1),
    ).rejects.toMatchObject({ category: "connection" });
    expect(f.release).not.toHaveBeenCalled();
  });
  it("does not borrow when already cancelled", async () => {
    const f = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(
      createUserTransactions(f.pool).run(
        scope,
        async () => 1,
        controller.signal,
      ),
    ).rejects.toMatchObject({ category: "cancelled" });
    expect(f.driver.connect).not.toHaveBeenCalled();
  });
  it("cancels pending acquisition and destroys a late borrowed client", async () => {
    const f = fixture();
    let resolve!: (client: DriverClient) => void;
    vi.mocked(f.driver.connect).mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const controller = new AbortController();
    const result = createUserTransactions(f.pool).run(
      scope,
      async () => 1,
      controller.signal,
    );
    controller.abort();
    await expect(result).rejects.toMatchObject({ category: "cancelled" });
    const released = new Promise<void>((done) => {
      f.release.mockImplementation(() => done());
    });
    resolve(f.client);
    await released;
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("cancels running work, destroys once, and disallows later SQL", async () => {
    const f = fixture();
    const controller = new AbortController();
    let escaped!: TransactionQuery;
    await expect(
      createUserTransactions(f.pool).run(
        scope,
        async (tx) => {
          escaped = tx;
          controller.abort();
          await new Promise(() => {});
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ category: "cancelled" });
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
    await expect(escaped.query("SELECT late")).rejects.toMatchObject({
      category: "transaction",
    });
    expect(f.calls).not.toContain("COMMIT");
  });
  it("bounds callback duration with a whole-transaction deadline", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const result = createUserTransactions(f.pool).run(
      scope,
      async () => new Promise(() => {}),
    );
    const assertion = expect(result).rejects.toMatchObject({
      category: "timeout",
    });
    await vi.advanceTimersByTimeAsync(config.transactionTimeoutMs);
    await assertion;
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("reports uncertain commit without retry or replay", async () => {
    const f = fixture();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, p) => {
      if (sql === "COMMIT") throw { code: "ECONNRESET" };
      return original(sql, p);
    });
    const operation = vi.fn(async () => 1);
    await expect(
      createUserTransactions(f.pool).run(scope, operation),
    ).rejects.toMatchObject({ category: "outcome_unknown" });
    expect(operation).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("rejects unawaited SQL instead of committing behind it", async () => {
    const f = fixture();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, p) =>
      sql === "SELECT pending" ? new Promise(() => {}) : original(sql, p),
    );
    await expect(
      createUserTransactions(f.pool).run(scope, async (tx) => {
        void tx.query("SELECT pending");
      }),
    ).rejects.toMatchObject({ category: "transaction" });
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(f.calls).not.toContain("COMMIT");
  });
  it("rejects lifecycle commands from the repository facade", async () => {
    const f = fixture();
    await expect(
      createUserTransactions(f.pool).run(scope, (tx) =>
        tx.query("SET ROLE mindtrace_owner"),
      ),
    ).rejects.toMatchObject({ category: "transaction" });
  });
  it("disallows using a facade after successful release", async () => {
    const f = fixture();
    let escaped!: TransactionQuery;
    await createUserTransactions(f.pool).run(scope, async (tx) => {
      escaped = tx;
    });
    await expect(escaped.query("SELECT late")).rejects.toMatchObject({
      category: "transaction",
    });
    expect(f.calls).not.toContain("SELECT late");
  });
  it("destroys a connection when BEGIN fails", async () => {
    const f = fixture();
    f.query.mockRejectedValue({ code: "ECONNRESET" });
    await expect(
      createUserTransactions(f.pool).run(scope, async () => 1),
    ).rejects.toMatchObject({ category: "connection" });
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("rolls back context setup failure before invoking business work", async () => {
    const f = fixture();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, p) => {
      if (sql.includes("set_local_user")) throw { code: "22023" };
      return original(sql, p);
    });
    const operation = vi.fn();
    await expect(
      createUserTransactions(f.pool).run(scope, operation),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(operation).not.toHaveBeenCalled();
    expect(f.calls.at(-1)).toBe("ROLLBACK");
  });
  it("deadline also bounds borrowing with no acquired client", async () => {
    vi.useFakeTimers();
    const f = fixture();
    vi.mocked(f.driver.connect).mockImplementation(() => new Promise(() => {}));
    const result = createUserTransactions(f.pool).run(scope, async () => 1);
    const check = expect(result).rejects.toMatchObject({ category: "timeout" });
    await vi.advanceTimersByTimeAsync(config.transactionTimeoutMs);
    await check;
    expect(f.release).not.toHaveBeenCalled();
  });
  it("abort during COMMIT is uncertain, not a claimed rollback", async () => {
    const f = fixture();
    const controller = new AbortController();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, p) => {
      if (sql === "COMMIT") {
        controller.abort();
        return new Promise(() => {});
      }
      return original(sql, p);
    });
    await expect(
      createUserTransactions(f.pool).run(
        scope,
        async () => 1,
        controller.signal,
      ),
    ).rejects.toMatchObject({ category: "outcome_unknown" });
    expect(f.calls).not.toContain("ROLLBACK");
    expect(f.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("does not leak a release exception or allow logging failure to interrupt cleanup", async () => {
    const f = fixture();
    f.release.mockImplementation(() => {
      throw new Error("private connection password");
    });
    f.logger.mockImplementation(() => {
      throw new Error("private log sink");
    });
    await expect(
      createUserTransactions(f.pool).run(scope, async () => 1),
    ).rejects.toThrow("POSTGRES_CONNECTION");
    expect(f.release).toHaveBeenCalledTimes(1);
  });
});

describe("active account freeze barrier", () => {
  it("locks the active account row after set_local_user and before business SQL", async () => {
    const f = fixture();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, parameters) => {
      if (
        sql.includes("FROM mindtrace.accounts") &&
        sql.includes("FOR UPDATE")
      ) {
        f.calls.push(sql);
        return { rows: [{ app_user_id: scope.appUserId }], rowCount: 1 };
      }
      return original(sql, parameters);
    });
    const result = await createUserTransactions(f.pool).runActive(
      scope,
      async (tx) => {
        await tx.query("SELECT 1");
        return "ok";
      },
    );
    expect(result).toBe("ok");
    const setUserIndex = f.calls.findIndex((sql) =>
      sql.includes("set_local_user"),
    );
    const lockIndex = f.calls.findIndex(
      (sql) =>
        sql.includes("FROM mindtrace.accounts") &&
        sql.includes("status='active'") &&
        sql.includes("FOR UPDATE"),
    );
    const businessIndex = f.calls.indexOf("SELECT 1");
    expect(setUserIndex).toBeGreaterThan(0);
    expect(lockIndex).toBe(setUserIndex + 1);
    expect(businessIndex).toBe(lockIndex + 1);
    expect(f.calls.at(-1)).toBe("COMMIT");
    expect(f.release).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([
    ["frozen or missing account", []],
    ["wrong owner row", [{ app_user_id: "fictional-other" }]],
    [
      "duplicate rows",
      [{ app_user_id: scope.appUserId }, { app_user_id: scope.appUserId }],
    ],
  ])(
    "rejects %s before business SQL and rolls back",
    async (_label, lockRows) => {
      const f = fixture();
      const original = f.query.getMockImplementation()!;
      f.query.mockImplementation(async (sql, parameters) => {
        if (
          sql.includes("FROM mindtrace.accounts") &&
          sql.includes("FOR UPDATE")
        ) {
          f.calls.push(sql);
          return { rows: lockRows, rowCount: lockRows.length };
        }
        return original(sql, parameters);
      });
      const operation = vi.fn();
      await expect(
        createUserTransactions(f.pool).runActive(scope, operation),
      ).rejects.toMatchObject({ category: "permission" });
      expect(operation).not.toHaveBeenCalled();
      expect(f.calls).toContain("ROLLBACK");
      expect(f.calls).not.toContain("COMMIT");
    },
  );
});

describe("lossless PostgreSQL time", () => {
  it.each([
    { seconds: 0, nanoseconds: 123456789 },
    { seconds: -1, nanoseconds: 999999999 },
    { seconds: -62135596800, nanoseconds: 0 },
    { seconds: 253402300799, nanoseconds: 999999999 },
  ])("round-trips canonical columns %j", (instant) => {
    const columns = instantToColumns(instant);
    expect(instantFromColumns(columns.seconds, columns.nanoseconds)).toEqual(
      instant,
    );
  });
  it.each([
    ["1.2", 0],
    ["9007199254740993", 0],
    ["01", 0],
    ["0", 1000000000],
    ["0", "1"],
    [0, 0],
  ])("rejects malformed columns %j", (seconds, nanos) => {
    expect(() => instantFromColumns(seconds, nanos)).toThrow(
      "POSTGRES_INVALID_DATA",
    );
  });
  it("refuses precision loss and Date coercion", () => {
    expect(() =>
      instantToTimestamp({ seconds: 0, nanoseconds: 123456789 }),
    ).toThrow("POSTGRES_INVALID_DATA");
    expect(() => instantFromTimestamp(new Date())).toThrow(
      "POSTGRES_INVALID_DATA",
    );
  });
  it.each([
    "1969-12-31T23:59:59.999999Z",
    "0001-01-01T00:00:00.000000Z",
    "9999-12-31T23:59:59.999999Z",
  ])("preserves six fractional digits %s", (timestamp) => {
    expect(instantToTimestamp(instantFromTimestamp(timestamp))).toBe(timestamp);
  });
  it("accepts pg UTC timestamp text without rounding", () => {
    expect(
      instantFromTimestamp("2026-06-24 00:00:00.000001+00").nanoseconds,
    ).toBe(1000);
  });
  it.each([
    "2026-02-30T00:00:00Z",
    "2026-01-01T00:00:00.1234567Z",
    "2026-01-01T00:00:00+08:00",
  ])("rejects lossy or invalid timestamp %s", (value) => {
    expect(() => instantFromTimestamp(value)).toThrow("POSTGRES_INVALID_DATA");
  });
  it("keeps pg bigint/date/timestamp/numeric text parsers local", () => {
    for (const oid of [20, 1082, 1114, 1184, 1700])
      expect(postgresTypeParser(oid)("123456789.123456")).toBe(
        "123456789.123456",
      );
    expect(postgresTypeParser(23)("42")).toBe(42);
  });
});
