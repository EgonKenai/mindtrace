import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  constructor: vi.fn(),
  on: vi.fn(),
  connect: vi.fn(),
  end: vi.fn(),
  client: {
    on: vi.fn(),
    removeListener: vi.fn(),
    query: vi.fn(),
    release: vi.fn(),
  },
}));
vi.mock("pg", async (importOriginal) => {
  const original = await importOriginal<typeof import("pg")>();
  return {
    ...original,
    Pool: class {
      constructor(config: unknown) {
        fake.constructor(config);
      }
      on = fake.on;
      connect = fake.connect;
      end = fake.end;
    },
  };
});
import { createPostgresPool } from "@/server/data/postgres/connection";
import { validatePostgresConfig } from "@/server/data/postgres/config";

const config = validatePostgresConfig({
  role: "application",
  host: "127.0.0.1",
  port: 55432,
  database: "mindtrace_schema_test",
  user: "fictional",
  password: "synthetic-private-password",
  tls: false,
});
beforeEach(() => {
  vi.clearAllMocks();
  fake.connect.mockResolvedValue(fake.client);
  fake.end.mockResolvedValue(undefined);
});

describe("server-only pg factory", () => {
  it("is lazy and sets explicit finite driver deadlines, parsers and fixed startup settings", async () => {
    const pool = createPostgresPool(config);
    expect(fake.connect).not.toHaveBeenCalled();
    expect(fake.constructor).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "127.0.0.1",
        port: 55432,
        connectionTimeoutMillis: 5000,
        statement_timeout: 5000,
        query_timeout: 6000,
        ssl: false,
        options: "-c timezone=UTC -c search_path=pg_catalog",
      }),
    );
    await pool.close();
  });
  it("requires certificate verification for remote connections", async () => {
    const pool = createPostgresPool({
      ...config,
      host: "fictional.example",
      tls: true,
    });
    expect(fake.constructor).toHaveBeenCalledWith(
      expect.objectContaining({ ssl: { rejectUnauthorized: true } }),
    );
    await pool.close();
  });
  it("handles idle connection errors with only fixed diagnostic fields", async () => {
    const logger = vi.fn();
    const pool = createPostgresPool(config, logger);
    const handler = fake.on.mock.calls.find((call) => call[0] === "error")![1];
    handler({
      code: "ECONNRESET",
      message: "secret password SQL diary",
      detail: "raw",
    });
    expect(logger).toHaveBeenCalledExactlyOnceWith({
      event: "postgres_failure",
      phase: "idle",
      category: "connection",
    });
    expect(JSON.stringify(logger.mock.calls)).not.toMatch(
      /secret|password|SQL|diary|raw/,
    );
    await pool.close();
  });
  it("uses extended protocol and removes checked-out error listener on release", async () => {
    fake.client.query.mockResolvedValue({ rows: [], rowCount: 0 });
    const pool = createPostgresPool(config);
    const client = await pool.acquire();
    await client.query("SELECT $1", [42]);
    expect(fake.client.query).toHaveBeenCalledWith({
      text: "SELECT $1",
      values: [42],
      queryMode: "extended",
    });
    client.release(true);
    expect(fake.client.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(fake.client.removeListener).toHaveBeenCalledWith(
      "error",
      expect.any(Function),
    );
    await pool.close();
  });
  it("captures checked-out socket errors rather than emitting unhandled errors", async () => {
    const pool = createPostgresPool(config);
    const client = await pool.acquire();
    const handler = fake.client.on.mock.calls.find(
      (call) => call[0] === "error",
    )![1];
    handler({ code: "ECONNRESET" });
    await expect(client.query("SELECT 1")).rejects.toMatchObject({
      code: "ECONNRESET",
    });
    client.release(true);
    await pool.close();
  });
  it("keeps the real test separate, fixed-target, gated and without automatic retry", () => {
    const source = readFileSync(
      "tests/postgres/pool.integration.test.ts",
      "utf8",
    );
    expect(source.indexOf("MINDTRACE_PG_TEST_AUTHORIZATION")).toBeLessThan(
      source.indexOf("new Pool("),
    );
    for (const value of [
      "LOCAL_ONLY",
      "127.0.0.1",
      "55432",
      "mindtrace_schema_test",
      "mindtrace_local_app_test",
      "mindtrace_local_identity_test",
    ])
      expect(source).toContain(value);
    expect(source).not.toMatch(
      /\.env\.local|readFileSync\([^)]*pgpass|\.skip\(/,
    );
    expect(readFileSync("vitest.postgres.config.ts", "utf8")).toMatch(
      /retry:\s*0/,
    );
  });
});
