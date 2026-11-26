import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  connect: vi.fn(),
  end: vi.fn(),
  configs: [] as unknown[],
}));
vi.mock("pg", () => ({
  Pool: class {
    constructor(config: unknown) {
      mock.configs.push(config);
    }
    on() {}
    connect = mock.connect;
    end = mock.end;
  },
}));
import { AuthConnectionPool } from "@/server/auth/storage/pool";
const config = {
  host: "127.0.0.1",
  port: 55432,
  database: "mindtrace_schema_test",
  user: "fictional",
  password: "synthetic-password",
  tls: false,
};
function setup() {
  const client = Object.assign(new EventEmitter(), {
    query: vi
      .fn()
      .mockResolvedValue({ rows: [{ ok: true, value: { safe: true } }] }),
    release: vi.fn(),
    end: vi.fn().mockResolvedValue(undefined),
  });
  mock.connect.mockResolvedValue(client);
  return {
    client,
    pool: new AuthConnectionPool({
      gateway: config,
      worker: { ...config, user: "fictional-worker" },
    }),
  };
}
beforeEach(() => {
  mock.connect.mockReset();
  mock.end.mockReset().mockResolvedValue(undefined);
  mock.configs.length = 0;
});
it("uses separate least-privilege pools, explicit transaction and release", async () => {
  const { client, pool } = setup();
  expect(
    await pool.call("gateway", "read_bound_session", [
      Buffer.alloc(32),
      "env",
      "client",
    ]),
  ).toEqual({ safe: true });
  expect(client.query.mock.calls[0][0]).toBe("BEGIN");
  expect(client.query.mock.calls[3][0]).toBe("COMMIT");
  expect(client.release).toHaveBeenCalledWith(false);
  expect(JSON.stringify(client.query.mock.calls)).not.toContain("SET ROLE");
  await pool.close();
  expect(mock.end).toHaveBeenCalledTimes(2);
});
it("rejects role escalation and argument misuse before connection", async () => {
  const { pool } = setup();
  await expect(
    pool.call("gateway", "read_envelope", [1, 2, 3]),
  ).rejects.toThrow("REJECTED");
  await expect(pool.call("worker", "read_envelope", [])).rejects.toThrow(
    "REJECTED",
  );
  expect(mock.connect).not.toHaveBeenCalled();
});
it("rejects superuser/mixed membership guard and rolls back", async () => {
  const { pool, client } = setup();
  client.query.mockResolvedValue({ rows: [{ ok: false }] });
  await expect(pool.call("worker", "read_envelope", [1, 2, 3])).rejects.toThrow(
    "REJECTED",
  );
  expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
  expect(client.release).toHaveBeenCalledWith(false);
});
it.each([
  ["40001", "CONFLICT"],
  ["42501", "REJECTED"],
  ["57014", "TIMEOUT"],
])("sanitizes SQLSTATE %s", async (code, expected) => {
  const { pool, client } = setup();
  client.query.mockImplementation(async (sql: unknown) => {
    if (typeof sql === "object")
      throw Object.assign(new Error("synthetic-private-sql-parameters"), {
        code,
      });
    return { rows: [{ ok: true }] };
  });
  await expect(pool.call("worker", "read_envelope", [1, 2, 3])).rejects.toThrow(
    expected,
  );
  expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
  expect(client.release).toHaveBeenCalledOnce();
});
it("commit failure is unknown outcome and destroys connection without retry", async () => {
  const { pool, client } = setup();
  client.query.mockImplementation(async (sql: unknown) => {
    if (sql === "COMMIT") throw new Error("private");
    return { rows: [{ ok: true, value: true }] };
  });
  await expect(pool.call("worker", "read_envelope", [1, 2, 3])).rejects.toThrow(
    "OUTCOME_UNKNOWN",
  );
  expect(client.release).toHaveBeenCalledWith(true);
  expect(mock.connect).toHaveBeenCalledOnce();
});
it("cancellation closes a borrowed connection and always releases it", async () => {
  const { pool, client } = setup();
  const controller = new AbortController();
  client.query.mockImplementation(async (sql: unknown) => {
    if (typeof sql === "object") {
      controller.abort();
      throw new Error("cancelled");
    }
    return { rows: [{ ok: true }] };
  });
  await expect(
    pool.call("worker", "read_envelope", [1, 2, 3], controller.signal),
  ).rejects.toThrow("TIMEOUT");
  expect(client.end).toHaveBeenCalledOnce();
  expect(client.release).toHaveBeenCalledWith(true);
});
it("remote plaintext transport and pre-aborted requests are rejected", async () => {
  expect(
    () =>
      new AuthConnectionPool({
        gateway: { ...config, host: "remote" },
        worker: config,
      }),
  ).toThrow("INVALID_DATA");
  const { pool } = setup();
  await expect(
    pool.call("worker", "read_envelope", [1, 2, 3], AbortSignal.abort()),
  ).rejects.toThrow("TIMEOUT");
  expect(mock.connect).not.toHaveBeenCalled();
});
it("challenge reads use a composite projection with an exact int8 version; role boundaries stay strict", async () => {
  const { pool, client } = setup();
  await pool.call("worker", "read_challenge", [
    Buffer.alloc(32),
    Buffer.alloc(32),
  ]);
  expect(client.query.mock.calls[2][0]).toMatchObject({
    text: expect.stringContaining("c.version::text"),
  });
  expect(client.query.mock.calls[2][0]).toMatchObject({
    text: expect.stringContaining("pg_catalog.to_jsonb(c)"),
  });
  await expect(pool.call("gateway", "read_challenge", [1, 2])).rejects.toThrow(
    "REJECTED",
  );
  await expect(
    pool.call("worker", "consume_limit", [1, 2, 3, 4]),
  ).rejects.toThrow("REJECTED");
});
