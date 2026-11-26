import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { PostgresJournalRepository } from "@/server/data/postgres/journal-repository";
import {
  encodeJournalCursor,
  decodeJournalCursor,
} from "@/server/data/postgres/journal-cursor";
import { validatePostgresConfig } from "@/server/data/postgres/config";
import {
  PostgresPool,
  type DatabaseRow,
  type DriverPool,
} from "@/server/data/postgres/connection";
import { userScopeSchema } from "@/server/data/contracts/shared";
import { type CreateJournalRecord } from "@/server/data/contracts/journal";

const scope = userScopeSchema.parse({ appUserId: "fictional-journal-a" });
const other = userScopeSchema.parse({ appUserId: "fictional-journal-b" });
const draft: CreateJournalRecord = {
  mood: 5,
  stress: 4,
  energy: 6,
  sleepHours: 6.5,
  sleepQuality: 7,
  eventTags: ["study"],
  note: "Synthetic journal fixture.",
  occurredAt: { seconds: 1782259200, nanoseconds: 123456789 },
  localDate: "2026-06-24",
  timeZone: "UTC",
};
function row(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    entry_id: "fictional-entry",
    mood: "5",
    stress: "4",
    energy: "6",
    sleep_hours: "6.5",
    sleep_quality: "7",
    event_tags: ["study"],
    note: draft.note,
    local_date: draft.localDate,
    time_zone: draft.timeZone,
    occurred_at_seconds: "1782259200",
    occurred_at_nanoseconds: 123456789,
    created_at_seconds: "1782259201",
    created_at_nanoseconds: 111222333,
    updated_at_seconds: "1782259202",
    updated_at_nanoseconds: 444555666,
    revision: "1",
    ...overrides,
  };
}
type Step =
  | DatabaseRow[]
  | { error: unknown }
  | ((sql: string, values: unknown[]) => DatabaseRow[]);
function fixture(
  steps: Step[],
  role: "application" | "identity" = "application",
  activeAccount = true,
) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const release = vi.fn(),
    logger = vi.fn(),
    connect = vi.fn();
  const driver: DriverPool = {
    async connect() {
      connect();
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (sql.includes("AS allowed"))
            return { rows: [{ allowed: true }], rowCount: 1 };
          if (
            sql.includes("FROM mindtrace.accounts") &&
            sql.includes("status='active'") &&
            sql.includes("FOR UPDATE")
          )
            return activeAccount
              ? { rows: [{ app_user_id: values[0] }], rowCount: 1 }
              : { rows: [], rowCount: 0 };
          if (
            ["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) ||
            sql.includes("set_local_user")
          )
            return { rows: [], rowCount: 0 };
          if (!steps.length) throw new Error("UNEXPECTED_OFFLINE_JOURNAL_SQL");
          const step = steps.shift()!;
          if (!Array.isArray(step) && typeof step !== "function")
            throw step.error;
          const rows = typeof step === "function" ? step(sql, values) : step;
          return { rows, rowCount: rows.length };
        },
        release,
      };
    },
    end: vi.fn(async () => {}),
  };
  const pool = new PostgresPool(
    validatePostgresConfig({
      role,
      host: "127.0.0.1",
      port: 55432,
      database: "mindtrace_schema_test",
      user: "fictional-app",
      password: "synthetic-private",
      tls: false,
    }),
    driver,
    logger,
  );
  return {
    pool,
    calls,
    release,
    logger,
    connect,
    business: () =>
      calls.filter(
        (call) =>
          /^(SELECT|INSERT|UPDATE|DELETE)/.test(call.sql) &&
          !call.sql.includes("AS allowed") &&
          !call.sql.includes("set_local_user") &&
          !(
            call.sql.includes("FROM mindtrace.accounts") &&
            call.sql.includes("FOR UPDATE")
          ),
      ),
  };
}
const invoke = <T>(fn: () => T) => Promise.resolve().then(fn);

describe("PostgreSQL journal v3 cursor", () => {
  const entry = {
    id: "fictional-entry",
    occurredAt: draft.occurredAt,
    createdAt: { seconds: 1782259201, nanoseconds: 111222333 },
  };
  const valid = encodeJournalCursor(scope, entry);
  const mutate = (change: Record<string, unknown>) =>
    Buffer.from(
      JSON.stringify({ ...decodeJournalCursor(scope, valid), ...change }),
    ).toString("base64url");
  it("round-trips version, postgres backend, owner and full nanosecond keys", () => {
    expect(decodeJournalCursor(scope, valid)).toMatchObject({
      version: 3,
      backend: "postgres",
      entryId: entry.id,
      occurredAt: entry.occurredAt,
      createdAt: entry.createdAt,
    });
    expect(JSON.stringify(decodeJournalCursor(scope, valid))).not.toContain(
      scope.appUserId,
    );
  });
  it("rejects another user's cursor", () => {
    expect(() => decodeJournalCursor(other, valid)).toThrow("INVALID_CURSOR");
  });
  it.each([
    { version: 2 },
    { version: 4 },
    { backend: "firestore" },
    { ownerScope: "0".repeat(32) },
    { unexpected: true },
    { entryId: "" },
    { entryId: "x\0y" },
    { entryId: "bad\ud800" },
    { occurredAt: { seconds: 0, nanoseconds: 0.5 } },
    { createdAt: { seconds: 0 } },
    { createdAt: { seconds: 0, nanoseconds: 1000000000 } },
  ])("rejects invalid cursor fields %j", (change) => {
    expect(() => decodeJournalCursor(scope, mutate(change))).toThrow(
      "INVALID_CURSOR",
    );
  });
  it.each([
    "",
    "!not-base64",
    valid + "=",
    "x".repeat(2049),
    Buffer.from([255]).toString("base64url"),
    Buffer.from("not JSON").toString("base64url"),
  ])("rejects malformed encoded cursor", (value) => {
    expect(() => decodeJournalCursor(scope, value)).toThrow("INVALID_CURSOR");
  });
  it("rejects duplicate JSON keys and noncanonical envelopes", () => {
    const text = Buffer.from(valid, "base64url").toString("utf8");
    for (const value of ['{"version":3,' + text.slice(1), " " + text])
      expect(() =>
        decodeJournalCursor(scope, Buffer.from(value).toString("base64url")),
      ).toThrow("INVALID_CURSOR");
  });
  it("does not reinterpret Firestore v2 payloads", () => {
    expect(() =>
      decodeJournalCursor(scope, mutate({ version: 2, backend: undefined })),
    ).toThrow("INVALID_CURSOR");
  });
});

describe("PostgreSQL journal repository offline", () => {
  it("creates with server-generated ID and returns exact server timestamps/revision", async () => {
    const f = fixture([
      (_sql, values) => [row({ entry_id: values[1], note: values[8] })],
    ]);
    const result = await new PostgresJournalRepository(f.pool).create(
      scope,
      draft,
    );
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.revision).toBe(1);
    expect(result.occurredAt).toEqual(draft.occurredAt);
    expect(result.createdAt.nanoseconds).toBe(111222333);
    const command = f.business()[0];
    expect(command.values.slice(0, 2)).toEqual([scope.appUserId, result.id]);
    expect(command.values.slice(9)).toEqual([
      "1782259200",
      123456789,
      "2026-06-24",
      "UTC",
    ]);
    expect(command.sql.split("RETURNING")[0]).not.toMatch(
      /created_at|updated_at|revision/,
    );
    expect(f.calls.at(-1)?.sql).toBe("COMMIT");
  });
  it("gets only owner plus ID and returns an output whitelist", async () => {
    const f = fixture([[row({ internal_secret: "excluded" })]]);
    const entry = await new PostgresJournalRepository(f.pool).get(
      scope,
      "fictional-entry",
    );
    expect(entry).not.toHaveProperty("app_user_id");
    expect(entry).not.toHaveProperty("internal_secret");
    expect(f.business()[0].sql).toContain(
      "WHERE app_user_id=$1 AND entry_id=$2",
    );
  });
  it("get and update return null, delete false for missing/cross-owner filtered results", async () => {
    const f = fixture([[], [], []]);
    const repo = new PostgresJournalRepository(f.pool);
    expect(await repo.get(scope, "missing-or-other")).toBeNull();
    expect(
      await repo.update(scope, "missing-or-other", { mood: 6 }),
    ).toBeNull();
    expect(await repo.delete(scope, "missing-or-other")).toBe(false);
    expect(
      f.business().every((call) => call.values[0] === scope.appUserId),
    ).toBe(true);
  });
  it("rolls back rather than exposing an anomalous cross-owner row", async () => {
    const f = fixture([[row({ app_user_id: other.appUserId })]]);
    await expect(
      new PostgresJournalRepository(f.pool).get(scope, "fictional-entry"),
    ).rejects.toMatchObject({ category: "permission" });
    expect(f.calls.at(-1)?.sql).toBe("ROLLBACK");
  });
  it("keeps body and ID as bound parameters, including SQL-looking text", async () => {
    const note = "Synthetic '); DROP TABLE journals; --";
    const id = "' OR 1=1 --";
    const f = fixture([[row({ entry_id: id, note, revision: "2" })]]);
    await new PostgresJournalRepository(f.pool).update(scope, id, { note });
    expect(f.business()[0].values).toEqual([scope.appUserId, id, note]);
    expect(f.business()[0].sql).not.toContain(note);
    expect(f.business()[0].sql).not.toContain(id);
  });
  it("body-only update does not write date/timezone, server times or revision", async () => {
    const f = fixture([
      [row({ note: "Updated synthetic note", revision: "2" })],
    ]);
    const result = await new PostgresJournalRepository(f.pool).update(
      scope,
      "fictional-entry",
      { note: "Updated synthetic note" },
    );
    const set = f.business()[0].sql.split(" SET ")[1].split(" WHERE ")[0];
    expect(set).toBe("note=$3");
    expect(result?.revision).toBe(2);
    expect(result?.localDate).toBe(draft.localDate);
    expect(result?.timeZone).toBe("UTC");
  });
  it("updates the entire supplied date snapshot together without Date conversion", async () => {
    const time = { seconds: 1782345600, nanoseconds: 999999999 };
    const f = fixture([
      [
        row({
          occurred_at_seconds: String(time.seconds),
          occurred_at_nanoseconds: time.nanoseconds,
          local_date: "2026-06-25",
          time_zone: "Asia/Shanghai",
          revision: "2",
        }),
      ],
    ]);
    await new PostgresJournalRepository(f.pool).update(
      scope,
      "fictional-entry",
      { occurredAt: time, localDate: "2026-06-25", timeZone: "Asia/Shanghai" },
    );
    expect(f.business()[0].values).toEqual([
      scope.appUserId,
      "fictional-entry",
      String(time.seconds),
      time.nanoseconds,
      "2026-06-25",
      "Asia/Shanghai",
    ]);
    expect(f.business()[0].sql).not.toMatch(/SET revision|expectedRevision/);
  });
  it.each([
    {},
    { note: undefined },
    { occurredAt: draft.occurredAt },
    { localDate: draft.localDate },
    { timeZone: "UTC" },
    { note: "x", revision: 5 },
    { createdAt: draft.occurredAt },
    { uid: "injected" },
  ])("rejects invalid updates before borrowing", async (input) => {
    const f = fixture([]);
    await expect(
      invoke(() =>
        new PostgresJournalRepository(f.pool).update(
          scope,
          "fictional-entry",
          input,
        ),
      ),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.connect).not.toHaveBeenCalled();
  });
  it.each([
    { mood: 0 },
    { stress: 11 },
    { energy: 1.5 },
    { sleepQuality: 0 },
    { sleepHours: 24.1 },
    { sleepHours: -0.1 },
    { eventTags: [] },
    { eventTags: ["study", "study"] },
    { eventTags: ["invalid"] },
    { eventTags: ["work", "study", "sleep", "family", "travel", "other"] },
    { note: "x".repeat(5001) },
    { note: "x\0y" },
    { note: "x\ud800" },
    { note: "\udc00" },
    { localDate: "2026-02-30" },
    { timeZone: "Invalid/Zone" },
    { ownerId: "injected" },
  ])("rejects invalid create input before borrowing", async (input) => {
    const f = fixture([]);
    await expect(
      invoke(() =>
        new PostgresJournalRepository(f.pool).create(scope, {
          ...draft,
          ...input,
        } as never),
      ),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.connect).not.toHaveBeenCalled();
  });
  it("accepts 5000 Unicode codepoints, decimal sleep and no normalization", async () => {
    const note = "\u{1f331}".repeat(4998) + "e\u0301";
    const f = fixture([
      (_sql, values) => [
        row({ entry_id: values[1], note: values[8], sleep_hours: "0.1" }),
      ],
    ]);
    const result = await new PostgresJournalRepository(f.pool).create(scope, {
      ...draft,
      note,
      sleepHours: 0.1,
    });
    expect(result.note).toBe(note);
    expect(result.sleepHours).toBe(0.1);
  });
  it("lists with limit+1 and emits last-returned rather than lookahead cursor", async () => {
    const f = fixture([
      [row({ entry_id: "c" }), row({ entry_id: "b" }), row({ entry_id: "a" })],
    ]);
    const page = await new PostgresJournalRepository(f.pool).list(scope, {
      limit: 2,
    });
    expect(page.entries.map((x) => x.id)).toEqual(["c", "b"]);
    expect(decodeJournalCursor(scope, page.nextCursor!).entryId).toBe("b");
    expect(f.business()[0].values).toEqual([scope.appUserId, 3]);
    expect(f.business()[0].sql).toContain("LIMIT $2");
    expect(f.business()[0].sql).not.toContain("OFFSET");
  });
  it("uses all five exact keyset keys and C ordering with bound cursor values", async () => {
    const entry = {
      id: "tie-id",
      occurredAt: draft.occurredAt,
      createdAt: { seconds: 1782259201, nanoseconds: 111222333 },
    };
    const f = fixture([[]]);
    const page = await new PostgresJournalRepository(f.pool).list(scope, {
      limit: 2,
      cursor: encodeJournalCursor(scope, entry),
    });
    expect(page.nextCursor).toBeNull();
    expect(f.business()[0].values).toEqual([
      scope.appUserId,
      "1782259200",
      123456789,
      "1782259201",
      111222333,
      "tie-id",
      3,
    ]);
    expect(f.business()[0].sql).toContain(
      '< ($2::bigint,$3::integer,$4::bigint,$5::integer,$6::text COLLATE "C")',
    );
    expect(f.business()[0].sql).toContain(
      'ORDER BY occurred_at_seconds DESC,occurred_at_nanoseconds DESC,created_at_seconds DESC,created_at_nanoseconds DESC,entry_id COLLATE "C" DESC LIMIT $7',
    );
  });
  it.each([{ rows: [] }, { rows: [row()] }])(
    "does not emit a cursor for an exhausted page",
    async ({ rows }) => {
      const f = fixture([rows]);
      expect(
        (await new PostgresJournalRepository(f.pool).list(scope, { limit: 2 }))
          .nextCursor,
      ).toBeNull();
    },
  );
  it("rejects a cross-user cursor before connection and ignores no owner predicates", async () => {
    const f = fixture([]);
    const cursor = encodeJournalCursor(other, {
      id: "x",
      occurredAt: draft.occurredAt,
      createdAt: draft.occurredAt,
    });
    await expect(
      invoke(() =>
        new PostgresJournalRepository(f.pool).list(scope, { limit: 2, cursor }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_CURSOR" });
    expect(f.connect).not.toHaveBeenCalled();
  });
  it("deletes only the scoped row, relying only on database FKs", async () => {
    const f = fixture([
      [{ app_user_id: scope.appUserId, entry_id: "fictional-entry" }],
    ]);
    expect(
      await new PostgresJournalRepository(f.pool).delete(
        scope,
        "fictional-entry",
      ),
    ).toBe(true);
    expect(f.business()).toHaveLength(1);
    expect(f.business()[0].values).toEqual([
      scope.appUserId,
      "fictional-entry",
    ]);
    expect(f.business()[0].sql).not.toMatch(
      /analyses|safetyEvents|suggestionOutcomes/,
    );
  });
  it.each(["trend", "summary"])(
    "selects only the %s projection for a scoped date window",
    async (kind) => {
      const f = fixture([[row()]]);
      const repo = new PostgresJournalRepository(f.pool);
      const values = await (kind === "trend"
        ? repo.listTrendRecords(scope, "2026-06-23", "2026-06-25")
        : repo.listSummaryRecords(scope, "2026-06-23", "2026-06-25"));
      expect(values[0]).not.toHaveProperty("note");
      expect(values[0]).not.toHaveProperty("id");
      const select = f.business()[0].sql.split("FROM")[0];
      expect(select).not.toMatch(
        /note|time_zone|created_at|occurred_at|revision|entry_id/,
      );
      expect(select.includes("event_tags")).toBe(kind === "summary");
      expect(f.business()[0].values).toEqual([
        scope.appUserId,
        "2026-06-23",
        "2026-06-25",
      ]);
    },
  );
  it.each([
    ["2026-02-30", "2026-03-01"],
    ["2026-07-01", "2026-06-01"],
  ])("rejects an invalid or inverted date window", async (start, end) => {
    const f = fixture([]);
    await expect(
      invoke(() =>
        new PostgresJournalRepository(f.pool).listTrendRecords(
          scope,
          start,
          end,
        ),
      ),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.connect).not.toHaveBeenCalled();
  });
  it.each([
    { occurred_at_seconds: null },
    { created_at_nanoseconds: null },
    { updated_at_seconds: 0 },
    { revision: "9007199254740992" },
    { sleep_hours: "6.123456789123456789" },
    { sleep_hours: "NaN" },
    { note: "bad\0data" },
    { local_date: "2026-02-30" },
    { mood: "5.5" },
  ])(
    "rejects corrupt/unsupported stored data without repairing it",
    async (overrides) => {
      const f = fixture([[row(overrides)]]);
      await expect(
        new PostgresJournalRepository(f.pool).get(scope, "fictional-entry"),
      ).rejects.toMatchObject({ category: "invalid_data" });
    },
  );
  it.each(["0.0000001", "6.50000", "5e-324"])(
    "accepts equivalent finite numeric representation %s",
    async (sleep_hours) => {
      const f = fixture([[row({ sleep_hours })]]);
      expect(
        (
          await new PostgresJournalRepository(f.pool).get(
            scope,
            "fictional-entry",
          )
        )?.sleepHours,
      ).toBe(Number(sleep_hours));
    },
  );
  it.each([
    ["42501", "permission"],
    ["23514", "invalid_data"],
    ["40001", "conflict"],
    ["ECONNRESET", "connection"],
  ])(
    "safely classifies %s without body or SQL parameters in logs",
    async (code, category) => {
      const f = fixture([
        {
          error: {
            code,
            message: "private synthetic diary",
            detail: "private token",
          },
        },
      ]);
      await expect(
        new PostgresJournalRepository(f.pool).get(scope, "fictional-entry"),
      ).rejects.toMatchObject({ category });
      expect(JSON.stringify(f.logger.mock.calls)).not.toMatch(
        /private|diary|token|fictional-entry/,
      );
    },
  );
  it("rejects identity-pool use and injected ownership scope", async () => {
    expect(
      () => new PostgresJournalRepository(fixture([], "identity").pool),
    ).toThrow("POSTGRES_PERMISSION");
    const f = fixture([]);
    const wrong = { ...scope, uid: "injected" };
    await expect(
      invoke(() =>
        new PostgresJournalRepository(f.pool).get(wrong, "fictional-entry"),
      ),
    ).rejects.toMatchObject({ category: "invalid_data" });
  });
  it("has no Date conversions or revision assignment in journal storage code", () => {
    const source = readFileSync(
      "src/server/data/postgres/journal-repository.ts",
      "utf8",
    );
    expect(source).not.toMatch(
      /new Date|Date\.parse|SET revision|OFFSET|firebase-admin/,
    );
  });
  it.each([0, 51, 2.5])(
    "rejects invalid page limit %s before borrowing",
    async (limit) => {
      const f = fixture([]);
      await expect(
        invoke(() =>
          new PostgresJournalRepository(f.pool).list(scope, { limit }),
        ),
      ).rejects.toMatchObject({ category: "invalid_data" });
      expect(f.connect).not.toHaveBeenCalled();
    },
  );
  it("rejects unknown list fields and invalid entry IDs", async () => {
    const f = fixture([]);
    const repo = new PostgresJournalRepository(f.pool);
    const query = { limit: 2, uid: "injected" };
    await expect(invoke(() => repo.list(scope, query))).rejects.toMatchObject({
      category: "invalid_data",
    });
    await expect(
      invoke(() => repo.get(scope, "bad\0id")),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.connect).not.toHaveBeenCalled();
  });
  it("blocks every journal operation when the active-account freeze barrier fails", async () => {
    const operations: Array<
      [string, (repo: PostgresJournalRepository) => Promise<unknown>]
    > = [
      ["create", (repo) => repo.create(scope, draft)],
      ["get", (repo) => repo.get(scope, "fictional-entry")],
      ["list", (repo) => repo.list(scope, { limit: 10 })],
      ["update", (repo) => repo.update(scope, "fictional-entry", { mood: 6 })],
      ["delete", (repo) => repo.delete(scope, "fictional-entry")],
      [
        "listTrendRecords",
        (repo) => repo.listTrendRecords(scope, "2026-06-01", "2026-06-30"),
      ],
      [
        "listSummaryRecords",
        (repo) => repo.listSummaryRecords(scope, "2026-06-01", "2026-06-30"),
      ],
    ];
    for (const [, invokeOp] of operations) {
      const f = fixture([], "application", false);
      const repo = new PostgresJournalRepository(f.pool);
      await expect(invokeOp(repo)).rejects.toMatchObject({
        category: "permission",
      });
      expect(f.business()).toHaveLength(0);
      expect(f.calls.some((call) => call.sql === "ROLLBACK")).toBe(true);
      expect(
        f.calls.some(
          (call) =>
            call.sql.includes("FROM mindtrace.accounts") &&
            call.sql.includes("status='active'") &&
            call.sql.includes("FOR UPDATE"),
        ),
      ).toBe(true);
    }
  });
  it("keeps the real journal test independently authorized, without retry or cloud dependencies", () => {
    const source = readFileSync(
      "tests/postgres/journal.integration.test.ts",
      "utf8",
    );
    expect(source.indexOf("MINDTRACE_PG_TEST_AUTHORIZATION")).toBeLessThan(
      source.indexOf("new Pool("),
    );
    for (const value of [
      "LOCAL_ONLY",
      "LOCAL_DEPENDENT_TABLE",
      "127.0.0.1",
      "55432",
      "mindtrace_schema_test",
      "mindtrace_journal_test",
      "pg_blocking_pids",
      "ON DELETE CASCADE",
    ])
      expect(source).toContain(value);
    expect(source).not.toMatch(/\.skip\(|dotenv|firebase-admin|pgpass/);
    expect(readFileSync("vitest.postgres-journal.config.ts", "utf8")).toMatch(
      /retry:\s*0/,
    );
  });
});
