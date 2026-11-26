import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, it } from "vitest";
import {
  userScopeSchema,
  compareInstants,
} from "@/server/data/contracts/shared";
import type {
  CreateJournalRecord,
  JournalRecord,
} from "@/server/data/contracts/journal";
import { PostgresIdentityRepository } from "@/server/data/postgres/identity-repository";
import { PostgresJournalRepository } from "@/server/data/postgres/journal-repository";
import {
  createPostgresPool,
  PostgresPool,
} from "@/server/data/postgres/connection";
import {
  validatePostgresConfig,
  type PostgresConfig,
} from "@/server/data/postgres/config";
import { createUserTransactions } from "@/server/data/postgres/transaction";
import {
  classifyDatabaseError,
  PostgresError,
} from "@/server/data/postgres/errors";

// No connection construction before ALL fixed-target and fixture-DDL authorization gates.
if (
  process.env.MINDTRACE_PG_TEST_AUTHORIZATION !== "LOCAL_ONLY" ||
  process.env.MINDTRACE_PG_JOURNAL_FIXTURE_AUTHORIZATION !==
    "LOCAL_DEPENDENT_TABLE" ||
  process.env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
  process.env.MINDTRACE_PG_PORT !== "55432" ||
  process.env.MINDTRACE_PG_DATABASE !== "mindtrace_schema_test" ||
  process.env.MINDTRACE_PG_TLS !== "false" ||
  process.env.MINDTRACE_PG_APP_USER !== "mindtrace_local_app_test" ||
  process.env.MINDTRACE_PG_IDENTITY_USER !== "mindtrace_local_identity_test" ||
  !process.env.MINDTRACE_PG_TEST_ADMIN_PASSWORD
)
  throw new Error(
    "LOCAL_JOURNAL_TEST_AND_FIXTURE_AUTHORIZATION_REQUIRED_NO_CONNECTION",
  );

const base = {
  host: "127.0.0.1",
  port: 55432,
  database: "mindtrace_schema_test",
  tls: false,
  max: 2,
};
const appConfig = validatePostgresConfig({
  ...base,
  role: "application",
  user: "mindtrace_local_app_test",
  password: process.env.MINDTRACE_PG_APP_PASSWORD,
});
const identityConfig = validatePostgresConfig({
  ...base,
  role: "identity",
  user: "mindtrace_local_identity_test",
  password: process.env.MINDTRACE_PG_IDENTITY_PASSWORD,
});

it("real journal CRUD, snapshots, exact keysets, RLS, revision locks and local FK cleanup", async () => {
  const admin = new Pool({
    host: base.host,
    port: base.port,
    database: base.database,
    user: "postgres",
    password: process.env.MINDTRACE_PG_TEST_ADMIN_PASSWORD,
    ssl: false,
    max: 1,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    query_timeout: 6000,
    options: "-c timezone=UTC -c search_path=pg_catalog",
    application_name: "mindtrace_journal_preflight",
  });
  admin.on("error", () => {});
  const pools: PostgresPool[] = [];
  const owners: string[] = [];
  let passed = false;
  const make = (config: PostgresConfig) => {
    const pool = createPostgresPool(config);
    pools.push(pool);
    return pool;
  };
  try {
    const target = await admin.query(
      "SELECT current_database()='mindtrace_schema_test' AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=55432 AND current_setting('server_version_num')::int=160016 AND current_setting('server_encoding')='UTF8' AND current_setting('data_directory')=$1 AND (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS allowed",
      ["D:/MindTraceLocal/postgres16-test/data"],
    );
    expect(target.rows[0].allowed).toBe(true);
    const checksum = createHash("sha256")
      .update(
        readFileSync(
          "db/postgres/migrations/0001_accounts_identity_journal.up.sql",
        ),
      )
      .digest("hex");
    expect(
      (
        await admin.query(
          "SELECT checksum FROM mindtrace_meta.schema_migrations WHERE version=1",
        )
      ).rows[0]?.checksum,
    ).toBe(checksum);
    for (const table of [
      "accounts",
      "auth_identities",
      "product_consents",
      "ai_processing_consents",
      "journal_entries",
    ]) {
      expect(
        (
          await admin.query(
            `SELECT NOT EXISTS(SELECT FROM mindtrace.${table}) AS empty`,
          )
        ).rows[0].empty,
      ).toBe(true);
    }
    expect(
      (
        await admin.query(
          "SELECT to_regnamespace('mindtrace_journal_test') IS NULL AS absent",
        )
      ).rows[0].absent,
    ).toBe(true);
    const appPool = make(appConfig);
    const identityPool = make(identityConfig);
    const txs = createUserTransactions(appPool);
    const repo = new PostgresJournalRepository(appPool);
    await txs.run(
      userScopeSchema.parse({ appUserId: "fictional-preflight" }),
      (tx) => tx.query("SELECT 1"),
    );
    const identities = new PostgresIdentityRepository(identityPool);
    const run = randomUUID();
    expect(
      await identities.resolve({
        provider: "cloudbase",
        issuer: `fictional-${run}`,
        subject: "preflight",
      }),
    ).toBeNull();
    console.info("PG_JOURNAL_PREFLIGHT_PASSED");
    const a = await identities.provisionChina(
      { provider: "cloudbase", issuer: `fictional-${run}`, subject: "a" },
      { locale: "en", timeZone: "UTC" },
    );
    owners.push(a.appUserId);
    const b = await identities.provisionChina(
      { provider: "cloudbase", issuer: `fictional-${run}`, subject: "b" },
      { locale: "en", timeZone: "UTC" },
    );
    owners.push(b.appUserId);
    const sa = userScopeSchema.parse({ appUserId: a.appUserId }),
      sb = userScopeSchema.parse({ appUserId: b.appUserId });
    const draft: CreateJournalRecord = {
      mood: 5,
      stress: 4,
      energy: 6,
      sleepHours: 6.5,
      sleepQuality: 7,
      eventTags: ["study", "sleep"],
      note: "\u{1f331}".repeat(5000),
      occurredAt: { seconds: 1782259200, nanoseconds: 123456789 },
      localDate: "2026-06-24",
      timeZone: "UTC",
    };
    const created = await repo.create(sa, draft);
    const foreign = await repo.create(sb, {
      ...draft,
      note: "Synthetic foreign fixture.",
    });
    expect(created.revision).toBe(1);
    expect(created.note === draft.note).toBe(true);
    expect(created.occurredAt).toEqual(draft.occurredAt);
    expect(await repo.get(sa, created.id)).toEqual(created);
    expect(await repo.get(sb, created.id)).toBeNull();
    expect(await repo.update(sb, created.id, { mood: 7 })).toBeNull();
    expect(await repo.delete(sb, created.id)).toBe(false);
    await txs.run(sb, async (tx) => {
      expect(
        (
          await tx.query(
            "SELECT entry_id FROM mindtrace.journal_entries WHERE app_user_id=$1",
            [a.appUserId],
          )
        ).rows,
      ).toHaveLength(0);
    });
    await txs.run(sa, (tx) =>
      tx.query(
        "UPDATE mindtrace.accounts SET time_zone='Asia/Shanghai' WHERE app_user_id=$1",
        [a.appUserId],
      ),
    );
    const body = await repo.update(sa, created.id, {
      note: "Updated synthetic fixture.",
    });
    expect(body?.revision).toBe(2);
    expect(body?.createdAt).toEqual(created.createdAt);
    expect(body?.timeZone).toBe("UTC");
    expect(body?.localDate).toBe("2026-06-24");
    expect(body?.occurredAt).toEqual(draft.occurredAt);
    const moved = await repo.update(sa, created.id, {
      occurredAt: { seconds: 1782345600, nanoseconds: 987654321 },
      localDate: "2026-06-25",
      timeZone: "Asia/Shanghai",
    });
    expect(moved?.revision).toBe(3);
    expect(moved?.localDate).toBe("2026-06-25");
    expect(moved?.occurredAt.nanoseconds).toBe(987654321);
    await expect(
      repo.create(sa, { ...draft, localDate: "2026-06-23" }),
    ).rejects.toMatchObject({ category: "invalid_data" });
    const dst = await repo.create(sa, {
      ...draft,
      note: "Synthetic DST fixture.",
      occurredAt: {
        seconds: Date.parse("2026-03-08T07:00:00Z") / 1000,
        nanoseconds: 123456789,
      },
      localDate: "2026-03-08",
      timeZone: "America/New_York",
    });
    expect(dst.localDate).toBe("2026-03-08");
    console.info("PG_JOURNAL_CRUD_RLS_SNAPSHOTS_PASSED");
    const low = await repo.create(sa, {
      ...draft,
      note: "Synthetic precision low.",
      occurredAt: { seconds: 1782259200, nanoseconds: 1 },
    });
    const high = await repo.create(sa, {
      ...draft,
      note: "Synthetic precision high.",
      occurredAt: { seconds: 1782259200, nanoseconds: 2 },
    });
    const race = await repo.create(sa, {
      ...draft,
      note: "Synthetic race fixture.",
    });
    const all: JournalRecord[] = [];
    let cursor: string | undefined;
    let pages = 0;
    let firstCursor: string | null = null;
    do {
      const page = await repo.list(sa, { limit: 2, cursor });
      if (pages === 0) firstCursor = page.nextCursor;
      all.push(...page.entries);
      cursor = page.nextCursor ?? undefined;
      if (++pages > 4) throw new PostgresError("transaction");
    } while (cursor);
    const expected = [moved!, dst, low, high, race].sort(
      (x, y) =>
        compareInstants(y.occurredAt, x.occurredAt) ||
        compareInstants(y.createdAt, x.createdAt) ||
        (x.id < y.id ? 1 : -1),
    );
    expect(
      all.map((row) => row.id).join(",") ===
        expected.map((row) => row.id).join(","),
    ).toBe(true);
    expect(new Set(all.map((row) => row.id)).size).toBe(5);
    expect(all.findIndex((row) => row.id === high.id)).toBeLessThan(
      all.findIndex((row) => row.id === low.id),
    );
    await expect(
      Promise.resolve().then(() =>
        repo.list(sb, { limit: 2, cursor: firstCursor! }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_CURSOR" });
    const tie =
      await admin.query(`WITH f(id,s,ns,cs,cns) AS(VALUES('b',1::bigint,2::int,3::bigint,4::int),('a',1::bigint,2::int,3::bigint,4::int))
      SELECT id FROM f WHERE(s,ns,cs,cns,id COLLATE "C")<(1,2,3,4,'b'::text COLLATE "C") ORDER BY s DESC,ns DESC,cs DESC,cns DESC,id COLLATE "C" DESC`);
    expect(tie.rows.map((row) => row.id)).toEqual(["a"]);
    const trends = await repo.listTrendRecords(sa, "2026-03-01", "2026-06-30"),
      summary = await repo.listSummaryRecords(sa, "2026-03-01", "2026-06-30");
    expect(trends).toHaveLength(5);
    expect(summary).toHaveLength(5);
    expect(
      trends.every((row) => !("note" in row) && !("eventTags" in row)),
    ).toBe(true);
    expect(
      summary.every(
        (row) => !("note" in row) && row.eventTags.includes("study"),
      ),
    ).toBe(true);
    console.info("PG_JOURNAL_EXACT_PAGINATION_PROJECTIONS_PASSED");
    let unlock!: () => void,
      lockedResolve!: () => void,
      lockedReject!: (error: unknown) => void,
      sentResolve!: () => void,
      sentReject!: (error: unknown) => void;
    const locked = new Promise<void>((resolve, reject) => {
      lockedResolve = resolve;
      lockedReject = reject;
    });
    const secondSent = new Promise<void>((resolve, reject) => {
      sentResolve = resolve;
      sentReject = reject;
    });
    const hold = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const pids: number[] = [];
    let updates = 0;
    const native = make(appConfig);
    const racePool = new PostgresPool(appConfig, {
      async connect() {
        const client = await native.acquire();
        pids.push(
          Number(
            (await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
          ),
        );
        return {
          async query(sql, values = []) {
            if (sql.startsWith("UPDATE mindtrace.journal_entries")) {
              if (updates++ === 0) {
                const result = await client.query(sql, values);
                lockedResolve();
                await hold;
                return result;
              }
              sentResolve();
              return client.query(sql, values);
            }
            return client.query(sql, values);
          },
          release: (destroy) => client.release(destroy),
        };
      },
      end: () => native.close(),
    });
    pools.push(racePool);
    const concurrent = new PostgresJournalRepository(racePool);
    const first = concurrent.update(sa, race.id, { mood: 6 });
    void first.catch(lockedReject);
    let second: ReturnType<typeof concurrent.update> | undefined;
    let observed = false;
    try {
      await locked;
      second = concurrent.update(sa, race.id, { stress: 7 });
      void second.catch(sentReject);
      await secondSent;
      const start = Date.now();
      do {
        const blocking = await admin.query(
          "SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked",
          [pids[0], pids[1]],
        );
        observed = blocking.rows[0].blocked;
        if (observed) break;
      } while (Date.now() - start < 4000);
    } finally {
      unlock();
    }
    const finished = await Promise.all([first, second]);
    expect(observed).toBe(true);
    expect(finished.map((row) => row?.revision)).toEqual([2, 3]);
    const final = await repo.get(sa, race.id);
    expect(final?.revision).toBe(3);
    expect(final?.mood).toBe(6);
    expect(final?.stress).toBe(7);
    console.info("PG_JOURNAL_REAL_LOCK_REVISION_PASSED");
    // Test-only fixture, not a migrated feedback/safety domain; never grants application access.
    await admin.query("CREATE SCHEMA mindtrace_journal_test");
    await admin.query(
      "CREATE TABLE mindtrace_journal_test.dependents(app_user_id text NOT NULL,entry_id text NOT NULL,PRIMARY KEY(app_user_id,entry_id),FOREIGN KEY(app_user_id,entry_id) REFERENCES mindtrace.journal_entries(app_user_id,entry_id) ON DELETE CASCADE)",
    );
    await admin.query(
      "INSERT INTO mindtrace_journal_test.dependents VALUES($1,$2),($3,$4)",
      [a.appUserId, race.id, b.appUserId, foreign.id],
    );
    await expect(
      admin.query(
        "INSERT INTO mindtrace_journal_test.dependents VALUES($1,$2)",
        [b.appUserId, race.id],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    expect(await repo.delete(sa, race.id)).toBe(true);
    expect(await repo.delete(sa, race.id)).toBe(false);
    expect(await repo.get(sa, race.id)).toBeNull();
    expect((await repo.get(sb, foreign.id))?.id === foreign.id).toBe(true);
    const remaining = await admin.query(
      "SELECT app_user_id FROM mindtrace_journal_test.dependents",
    );
    expect(
      remaining.rows.length === 1 &&
        remaining.rows[0].app_user_id === b.appUserId,
    ).toBe(true);
    console.info("PG_JOURNAL_LOCAL_FK_CLEANUP_PASSED");
    await admin.query(
      "DELETE FROM mindtrace.accounts WHERE app_user_id=ANY($1::text[])",
      [owners],
    );
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM mindtrace_journal_test.dependents",
        )
      ).rows[0].count,
    ).toBe(0);
    await admin.query("DROP TABLE mindtrace_journal_test.dependents");
    await admin.query("DROP SCHEMA mindtrace_journal_test");
    for (const table of [
      "accounts",
      "auth_identities",
      "product_consents",
      "ai_processing_consents",
      "journal_entries",
    ]) {
      expect(
        (
          await admin.query(
            `SELECT NOT EXISTS(SELECT FROM mindtrace.${table}) AS empty`,
          )
        ).rows[0].empty,
      ).toBe(true);
    }
    passed = true;
    console.info("PG_JOURNAL_FIXTURE_CLEANUP_CONFIRMED");
  } catch (error) {
    if (error instanceof PostgresError) throw error;
    throw classifyDatabaseError(error);
  } finally {
    const closed = await Promise.allSettled(pools.map((pool) => pool.close()));
    await admin.end().catch(() => {
      throw new PostgresError("connection");
    });
    if (!passed) console.info("PG_JOURNAL_FAILED_KEEP_FIXTURES_NO_RETRY");
    if (closed.some((result) => result.status === "rejected"))
      throw new PostgresError("connection");
  }
});
