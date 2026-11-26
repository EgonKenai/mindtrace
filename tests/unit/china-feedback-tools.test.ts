import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
type Rows = { rows: Record<string, unknown>[] };
type Client = { query: (sql: string, params?: unknown[]) => Promise<Rows> };
const tool = require("../../scripts/postgres-feedback-migration.cjs") as {
  inspect: (
    c: Client,
    o: {
      root: string;
      record: (r: Record<string, unknown>) => void;
      stateMode?: boolean;
      fixtureRun?: string;
    },
  ) => Promise<Record<string, unknown>>;
  hashes: string[][];
  prepare: (
    c: Client,
    o: {
      root: string;
      apply: boolean;
      record: (r: Record<string, unknown>) => void;
    },
  ) => Promise<Record<string, unknown>>;
};
function fake(mode = "clean") {
  let registered = mode === "existing";
  let dispatches = 0;
  const records: Record<string, unknown>[] = [];
  const client: Client = {
    query: vi.fn(async (sql, params) => {
      if (sql.includes("current_user="))
        return { rows: [{ ok: mode !== "target" }] };
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ ok: true }] };
      if (sql.includes("AS groups"))
        return {
          rows: [
            {
              ok: mode !== "role",
              groups:
                params?.[0] === "mindtrace_local_public_test"
                  ? []
                  : [
                      String(params?.[0])
                        .replace("mindtrace_local_", "mindtrace_")
                        .replace("_test", ""),
                    ],
            },
          ],
        };
      if (sql.includes("ORDER BY version"))
        return {
          rows: tool.hashes
            .slice(0, registered ? 4 : 3)
            .map(([, checksum], i) => ({
              version: i + 1,
              checksum: mode === "version" && i === 0 ? "bad" : checksum,
            })),
        };
      if (sql.includes("to_regnamespace"))
        return { rows: [{ present: registered || mode === "residue" }] };
      if (sql.includes("count(*)"))
        return { rows: [{ n: mode === "nonempty" ? 1 : 0 }] };
      if (sql.includes("SELECT EXISTS")) return { rows: [{ present: false }] };
      if (sql.includes("-- Explicit administrator")) {
        dispatches++;
        if (mode === "unknown") throw new Error("PRIVATE_CONNECTION_MESSAGE");
        registered = true;
        return { rows: [] };
      }
      if (sql.includes("SELECT checksum"))
        return { rows: [{ checksum: tool.hashes[3][1] }] };
      return { rows: [] };
    }),
  };
  return {
    client,
    records,
    dispatches: () => dispatches,
    run: (apply = true) =>
      tool.prepare(client, {
        root: process.cwd(),
        apply,
        record: (r) => records.push({ ...r }),
      }),
  };
}
describe("feedback acceptance tools: offline only", () => {
  it("fixture attribution reports counts only and leaves unscoped auth buckets unattributed", async () => {
    const guid = "eb18fb37-725e-4bf8-8554-a497b155750d";
    const originalRead = fs.readFileSync,
      originalStat = fs.lstatSync;
    const read = vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...args: unknown[]
    ) =>
      String(file).endsWith(`china-browser-${guid}.json`)
        ? JSON.stringify({
            run: guid,
            probe: false,
            businessTestsStarted: true,
            realCloudBaseCalls: 0,
          })
        : Reflect.apply(originalRead, fs, [
            file,
            ...args,
          ])) as typeof fs.readFileSync);
    const stat = vi
      .spyOn(fs, "lstatSync")
      .mockImplementation(((file: fs.PathLike, ...args: unknown[]) =>
        String(file).endsWith(`china-browser-${guid}.json`)
          ? { isSymbolicLink: () => false }
          : Reflect.apply(originalStat, fs, [
              file,
              ...args,
            ])) as typeof fs.lstatSync);
    try {
      const queries: string[] = [];
      const query = async (sql: string) => {
        queries.push(sql);
        if (sql.includes("AS ok FROM pg_roles"))
          return { rows: [{ ok: true }] };
        if (sql.includes("ORDER BY version"))
          return {
            rows: tool.hashes.map(([, checksum], i) => ({
              version: i + 1,
              checksum,
            })),
          };
        if (sql.includes("to_reg")) return { rows: [{ present: true }] };
        if (sql.includes("count(*)")) return { rows: [{ n: 3 }] };
        return { rows: [] };
      };
      const result = await tool.inspect(
        { query },
        {
          root: process.cwd(),
          stateMode: true,
          fixtureRun: guid,
          record: () => {},
        },
      );
      expect(result.fixtureCandidates).toEqual(
        expect.objectContaining({
          classification: "candidate_only_not_cleanup_authorization",
          run: guid,
          unattributableTables: [
            "mindtrace_auth.verification_challenges",
            "mindtrace_auth.rate_limit_buckets",
          ],
        }),
      );
      expect(JSON.stringify(result)).not.toMatch(
        /subject|app_user_id|ciphertext|note|reflection/,
      );
      expect(
        queries.some((q) =>
          q.includes("issuer='cloudbase:ap-shanghai:fictional-browser'"),
        ),
      ).toBe(true);
      for (const q of queries)
        expect(q).toMatch(
          /^(BEGIN READ ONLY|SET LOCAL statement_timeout|SELECT|ROLLBACK)/,
        );
    } finally {
      read.mockRestore();
      stat.mockRestore();
    }
  });
  it.each([
    ["table", "CATALOG_TABLE", "CATALOG_TABLE_EQUAL_01"],
    ["constraints", "CATALOG_CONSTRAINTS", "CATALOG_CONSTRAINTS_OK_03"],
    ["indexes", "CATALOG_UNIQUE_INDEXES", "CATALOG_UNIQUE_INDEXES_EQUAL_01"],
    ["function-count", "CATALOG_FUNCTIONS", "CATALOG_FUNCTIONS_EQUAL_01"],
    ["function-security", "CATALOG_FUNCTIONS", "CATALOG_FUNCTIONS_OK_02"],
    ["sql-error", "CATALOG_TABLE", "CATALOG_TABLE_EXECUTE"],
    ["redaction", "CATALOG_TABLE", "CATALOG_TABLE_EQUAL_01"],
  ])("records safe catalog diagnostics for %s", async (mode, stage, id) => {
    const records: Record<string, unknown>[] = [];
    const connection = {
      query: vi.fn(async () => ({ rows: [] })),
      release: vi.fn(),
    };
    const run = require("../../scripts/china-feedback-database-tests.cjs") as (
      o: Record<string, unknown>,
    ) => Promise<unknown>;
    const query = async (sql: string) => {
      if (mode === "sql-error")
        throw Object.assign(new Error("PRIVATE_SQL_PARAMETERS"), {
          code: "42501",
        });
      if (sql.includes("c.relrowsecurity"))
        return {
          rows: [
            {
              ok:
                mode === "redaction" ? "PRIVATE_CIPHERTEXT" : mode !== "table",
            },
          ],
        };
      if (sql.includes("SELECT contype"))
        return {
          rows: (mode === "constraints"
            ? ["p", "u"]
            : ["p", "u", "f", "c"]
          ).map((contype) => ({ contype })),
        };
      if (sql.includes("FROM pg_index"))
        return { rows: [{ n: mode === "indexes" ? 3 : 2 }] };
      return {
        rows:
          mode === "function-count"
            ? [{ ok: true }]
            : [{ ok: true }, { ok: mode !== "function-security" }],
      };
    };
    await expect(
      run({
        admin: { query },
        pool: () => ({ connect: async () => connection }),
        assert,
        scope: { appUserId: "fictional" },
        id: "entry",
        record: (r: Record<string, unknown>) => records.push(r),
      }),
    ).rejects.toThrow("FEEDBACK_DATABASE_ASSERTION_FAILED");
    const failure = records.at(-1)!;
    expect(failure.stage).toBe(stage);
    expect(failure.assertionId).toBe(id);
    expect(failure.expected).not.toBeNull();
    expect(failure.actual).not.toBeNull();
    if (mode === "indexes") {
      expect(failure.expected).toBe(2);
      expect(failure.actual).toBe(3);
    }
    if (mode === "sql-error") expect(failure.sqlState).toBe("42501");
    expect(JSON.stringify(records)).not.toMatch(
      /PRIVATE_SQL_PARAMETERS|PRIVATE_CIPHERTEXT/,
    );
  });
  it("state inspection is SELECT-only, counts feedback separately and cannot authorize a migration", async () => {
    const queries: string[] = [];
    const client: Client = {
      query: async (sql) => {
        queries.push(sql);
        if (sql.includes("AS ok FROM pg_roles"))
          return { rows: [{ ok: true }] };
        if (sql.includes("ORDER BY version"))
          return {
            rows: tool.hashes.map(([, checksum], i) => ({
              version: i + 1,
              checksum,
            })),
          };
        if (sql.includes("to_regnamespace") || sql.includes("to_regclass"))
          return { rows: [{ present: true }] };
        if (sql.includes("count(*)")) return { rows: [{ n: 2 }] };
        return { rows: [] };
      },
    };
    const result = await tool.inspect(client, {
      root: process.cwd(),
      stateMode: true,
      record: () => {},
    });
    expect(result.mode).toBe("readonly_state");
    expect(result.status).toBe("state_inspection_complete_review_required");
    expect(result.tableCounts).toEqual(
      expect.arrayContaining([
        { table: "mindtrace_feedback.entries", count: 2 },
      ]),
    );
    for (const sql of queries)
      expect(sql).toMatch(
        /^(BEGIN READ ONLY|SET LOCAL statement_timeout|SELECT|ROLLBACK)/,
      );
    expect(result).toHaveProperty("functionSecurity");
    expect(result).toHaveProperty("effectivePrivileges");
    expect(result).toHaveProperty("constraints");
    expect(result).toHaveProperty("policies");
  });
  it("launcher classifies suite failure explicitly and state mode remains an exclusive read-only branch", () => {
    const source = fs.readFileSync(
      "scripts/run-postgres-session-local.ps1",
      "utf8",
    );
    expect(source).toContain(
      "$result['ErrorCategory']='SESSION_SUITE_FAILED_REVIEW_EVIDENCE'",
    );
    expect(source).toContain("$run inspect-state $FeedbackFixtureRun");
    expect(source).toContain("READ_ONLY_INSPECTION_MUST_BE_EXCLUSIVE");
  });
  it.each([
    "clean",
    "schema",
    "objects",
    "role",
    "residual",
    "nonempty",
    "history",
    "registered",
  ])("read-only catalog inspection: %s", async (mode) => {
    const queries: string[] = [];
    const records: Record<string, unknown>[] = [];
    const client: Client = {
      query: vi.fn(async (sql) => {
        queries.push(sql);
        if (sql.includes("AS ok FROM pg_roles"))
          return { rows: [{ ok: true }] };
        if (sql.includes("ORDER BY version"))
          return {
            rows: tool.hashes
              .slice(0, mode === "registered" ? 4 : 3)
              .map(([, checksum], i) => ({
                version: i + 1,
                checksum: mode === "history" && i === 1 ? "mismatch" : checksum,
              })),
          };
        if (sql.includes("to_regnamespace"))
          return { rows: [{ present: mode === "schema" }] };
        if (sql.includes("'relation' AS kind"))
          return {
            rows:
              mode === "objects"
                ? [
                    {
                      kind: "relation",
                      name: "entries",
                      detail: "r",
                      owner: "mindtrace_feedback_owner",
                    },
                  ]
                : [],
          };
        if (sql.includes("'function' AS kind"))
          return {
            rows:
              mode === "residual"
                ? [{ kind: "trigger", name: "feedback_consent_invalidation" }]
                : [],
          };
        if (sql.includes("SELECT rolname,"))
          return {
            rows: [
              "mindtrace_owner",
              "mindtrace_app",
              "mindtrace_identity",
              "mindtrace_auth_gateway",
              "mindtrace_auth_worker",
              "mindtrace_auth_executor",
              ...(mode === "role" ? ["mindtrace_feedback_owner"] : []),
            ].map((rolname) => ({
              rolname,
              rolcanlogin: false,
              rolsuper: false,
              rolbypassrls: false,
              rolcreatedb: false,
              rolcreaterole: false,
              rolreplication: false,
            })),
          };
        if (sql.includes("count(*)"))
          return { rows: [{ n: mode === "nonempty" ? 1 : 0 }] };
        return { rows: [] };
      }),
    };
    const result = await tool.inspect(client, {
      root: process.cwd(),
      record: (r) => records.push(r),
    });
    expect(result.passed).toBe(mode === "clean");
    expect(result.status).toBe(
      mode === "clean" ? "complete_rollback_confirmed" : "review_required",
    );
    expect(queries[0]).toBe("BEGIN READ ONLY");
    expect(queries.at(-1)).toBe("ROLLBACK");
    for (const sql of queries)
      expect(sql).toMatch(
        /^(BEGIN READ ONLY|SET LOCAL statement_timeout|SELECT|ROLLBACK)/,
      );
    expect(JSON.stringify(records)).not.toMatch(/rolpassword|token|password=/i);
  });
  it("read-only query failure retains a fixed error and rolls back without DDL", async () => {
    const records: Record<string, unknown>[] = [];
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith("SELECT"))
        throw Object.assign(new Error("PRIVATE_CREDENTIAL_VALUE"), {
          code: "42501",
        });
      return { rows: [] };
    });
    await expect(
      tool.inspect(
        { query },
        { root: process.cwd(), record: (r) => records.push(r) },
      ),
    ).rejects.toThrow("READONLY_INSPECTION_FAILED");
    expect(query).toHaveBeenLastCalledWith("ROLLBACK");
    expect(records.at(-1)?.sqlState).toBe("42501");
    expect(JSON.stringify(records)).not.toContain("PRIVATE_CREDENTIAL_VALUE");
  });
  it("all cross-owner grants run as their actual object owner, without membership expansion", () => {
    const sql = fs.readFileSync(
      "db/postgres/migrations/0004_entry_feedback.up.sql",
      "utf8",
    );
    const statements = sql.split(";");
    let role = "administrator";
    for (const statement of statements) {
      const set = /SET LOCAL ROLE (\w+)/.exec(statement);
      if (set) role = set[1];
      if (/RESET ROLE/.test(statement)) role = "administrator";
      if (
        /GRANT .* ON (?:SCHEMA mindtrace_feedback|mindtrace_feedback.entries)/s.test(
          statement,
        )
      )
        expect(role).toBe("mindtrace_feedback_owner");
      if (
        /GRANT .* ON (?:SCHEMA mindtrace TO|TYPE mindtrace.app_user_id|mindtrace.accounts|mindtrace.journal_entries)/s.test(
          statement,
        )
      )
        expect(role).toBe("mindtrace_owner");
    }
    expect(sql).not.toMatch(/GRANT mindtrace_\w+ TO/);
    const down = fs.readFileSync(
      "db/postgres/migrations/0004_entry_feedback.down.sql",
      "utf8",
    );
    for (const text of [
      "REVOKE UPDATE(status)",
      "REVOKE UPDATE(revision),REFERENCES(app_user_id,entry_id)",
      "DROP TABLE mindtrace_feedback.entries RESTRICT",
      "DROP SCHEMA mindtrace_feedback RESTRICT",
      "DROP ROLE mindtrace_feedback_owner",
    ])
      expect(down).toContain(text);
    expect(sql).toContain("SECURITY DEFINER SET search_path=pg_catalog");
  });
  it("read-only launcher skips non-admin passwords, browsers and migration, and gates future apply on a stopped clean inspection", () => {
    const source = fs.readFileSync(
      "scripts/run-postgres-session-local.ps1",
      "utf8",
    );
    for (const marker of [
      "READ_ONLY_INSPECTION_MUST_BE_EXCLUSIVE",
      "$VerifyCredentialsOnly=$true",
      "$InspectFeedbackStorage -and $key -ne 'MINDTRACE_PG_TEST_ADMIN_PASSWORD'",
      "$run inspect",
      "$inspectionLifecycle.Stopped -ne $true",
      "SUCCESSFUL_READONLY_INSPECTION_REQUIRED_FIRST",
    ])
      expect(source).toContain(marker);
  });
  it.each(["second-borrow", "catalog"])(
    "database case failure at %s preserves evidence and releases acquired clients",
    async (mode) => {
      const first = {
        query: vi.fn(async () => ({ rows: [] })),
        release: vi.fn(),
      };
      const second = {
        query: vi.fn(async () => ({ rows: [] })),
        release: vi.fn(),
      };
      let index = 0;
      const records: Record<string, unknown>[] = [];
      const run =
        require("../../scripts/china-feedback-database-tests.cjs") as (
          o: Record<string, unknown>,
        ) => Promise<unknown>;
      await expect(
        run({
          scope: { appUserId: "fictional" },
          id: "entry",
          assert,
          admin: {
            query: async () => {
              throw new Error("PRIVATE_SQL_BODY");
            },
          },
          pool: () => ({
            connect: async () => {
              index++;
              if (mode === "second-borrow" && index === 2)
                throw new Error("PRIVATE_CONNECTION_SECRET");
              return index === 1 ? first : second;
            },
          }),
          record: (r: Record<string, unknown>) => records.push(r),
        }),
      ).rejects.toThrow("FEEDBACK_DATABASE_ASSERTION_FAILED");
      expect(first.release).toHaveBeenCalledOnce();
      expect(first.query).toHaveBeenCalledWith("ROLLBACK");
      expect(second.release).toHaveBeenCalledTimes(mode === "catalog" ? 1 : 0);
      expect(JSON.stringify(records)).not.toMatch(
        /PRIVATE_SQL_BODY|PRIVATE_CONNECTION_SECRET/,
      );
      expect(records.at(-1)?.passed).toBe(false);
    },
  );
  it("applies once and confirms registration", async () => {
    const f = fake();
    expect((await f.run()).passed).toBe(true);
    expect(f.dispatches()).toBe(1);
    expect(f.records.at(-1)?.state).toBe("applied");
  });
  it("skips matching existing migration even when apply is authorized", async () => {
    const f = fake("existing");
    expect((await f.run()).state).toBe("already_applied");
    expect(f.dispatches()).toBe(0);
  });
  it.each(["target", "role", "version", "residue", "nonempty"])(
    "stops before SQL mutation for %s",
    async (mode) => {
      const f = fake(mode);
      await expect(f.run()).rejects.toThrow();
      expect(f.dispatches()).toBe(0);
      expect(f.records.at(-1)?.passed).toBe(false);
    },
  );
  it("requires separate explicit migration authorization", async () => {
    const f = fake();
    await expect(f.run(false)).rejects.toThrow();
    expect(f.dispatches()).toBe(0);
  });
  it("unknown migration commit never retries and records uncertainty", async () => {
    const f = fake("unknown");
    await expect(f.run()).rejects.toThrow("MIGRATION_OUTCOME_REQUIRES_REVIEW");
    expect(f.dispatches()).toBe(1);
    expect(f.records.at(-1)?.state).toBe("outcome_unknown");
    expect(JSON.stringify(f.records)).not.toContain(
      "PRIVATE_CONNECTION_MESSAGE",
    );
  });
  it("source hash mismatch dispatches nothing", async () => {
    const original = fs.readFileSync;
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...args: unknown[]
    ) => {
      if (String(file).endsWith("0004_entry_feedback.up.sql"))
        return "not-reviewed-sql";
      return Reflect.apply(original, fs, [file, ...args]);
    }) as typeof fs.readFileSync);
    try {
      const f = fake();
      await expect(f.run()).rejects.toThrow();
      expect(f.dispatches()).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
  it("database query/connection loss keeps safe evidence and never migrates", async () => {
    const f = fake();
    vi.mocked(f.client.query).mockRejectedValue(new Error("PRIVATE_PASSWORD"));
    await expect(f.run()).rejects.toThrow();
    expect(f.dispatches()).toBe(0);
    expect(JSON.stringify(f.records)).not.toContain("PRIVATE_PASSWORD");
  });
  it("evidence failure stops before dispatch", async () => {
    const f = fake();
    await expect(
      tool.prepare(f.client, {
        root: process.cwd(),
        apply: true,
        record: () => {
          throw new Error("EVIDENCE_UNWRITABLE");
        },
      }),
    ).rejects.toThrow();
    expect(f.dispatches()).toBe(0);
  });
  it("unified mode forbids password changes and retains shutdown guards", () => {
    const s = fs.readFileSync("scripts/run-postgres-session-local.ps1", "utf8");
    for (const marker of [
      "FEEDBACK_NO_PASSWORD_MUTATION_OR_OTHER_MODE",
      "APPLY 0004",
      "FeedbackMigrationExitCode",
      "stop -D $data -m fast",
      "postmaster.pid",
      "$result.Stopped=",
      "finally {",
    ])
      expect(s).toContain(marker);
    expect(s.indexOf("$result['CredentialsVerified']=$true")).toBeLessThan(
      s.indexOf("Save-LocalStage 'feedback_migration_preflight'"),
    );
  });
  it("database cases require actual blocking and bounded waits; browser and cleanup remain fail-closed", () => {
    const sql = fs.readFileSync(
      "scripts/china-feedback-database-tests.cjs",
      "utf8",
    );
    expect(sql).toContain("pg_blocking_pids");
    expect(sql).toContain("lockWaitObserved: true");
    expect(sql).toContain("Date.now() + 2000");
    const browser = fs.readFileSync("scripts/run-china-browser.cjs", "utf8");
    expect(browser.indexOf("await backend.cleanup()")).toBeLessThan(
      browser.indexOf("evidence.passed = true"),
    );
    expect(browser).toContain("evidence.passed = false");
    expect(browser).toContain("await server.close()");
    expect(browser).toContain("await backend.close()");
    expect(
      fs.readFileSync("scripts/china-browser-database.cjs", "utf8"),
    ).toContain("assert.ok(owners.has(row.app_user_id))");
  });
  it("historical migration checksums remain pinned", () => {
    expect(tool.hashes).toHaveLength(4);
    expect(path.basename(tool.hashes[3][0])).toBe("0004_entry_feedback.up.sql");
  });
});
