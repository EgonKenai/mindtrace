import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { validatePostgresConfig } from "@/server/data/postgres/config";
import { createPostgresPool } from "@/server/data/postgres/connection";
import {
  classifyDatabaseError,
  PostgresError,
} from "@/server/data/postgres/errors";
import {
  createUserTransactions,
  createIdentityTransactions,
} from "@/server/data/postgres/transaction";
import { userScopeSchema } from "@/server/data/contracts/shared";

// All gates execute before even constructing a pool. Never read .env files or pgpass.
if (
  process.env.MINDTRACE_PG_TEST_AUTHORIZATION !== "LOCAL_ONLY" ||
  process.env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
  process.env.MINDTRACE_PG_PORT !== "55432" ||
  process.env.MINDTRACE_PG_DATABASE !== "mindtrace_schema_test" ||
  process.env.MINDTRACE_PG_TLS !== "false" ||
  process.env.MINDTRACE_PG_APP_USER !== "mindtrace_local_app_test" ||
  process.env.MINDTRACE_PG_IDENTITY_USER !== "mindtrace_local_identity_test" ||
  !process.env.MINDTRACE_PG_TEST_ADMIN_PASSWORD
) {
  throw new Error(
    "LOCAL_POSTGRES_POOL_AUTHORIZATION_AND_FIXED_TARGET_REQUIRED_NO_CONNECTION",
  );
}

const base = {
  host: "127.0.0.1",
  port: 55432,
  database: "mindtrace_schema_test",
  tls: false,
  max: 1,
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

it("real pg pool isolation, rollback, timeout, abort, parallel borrowing and shutdown", async () => {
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
    application_name: "mindtrace_pool_test_preflight",
  });
  admin.on("error", () => {});
  const pools: ReturnType<typeof createPostgresPool>[] = [];
  const make = (config: typeof appConfig) => {
    const p = createPostgresPool(config);
    pools.push(p);
    return p;
  };
  let passed = false;
  const ids = [
    `fictional-pool-${randomUUID()}`,
    `fictional-pool-${randomUUID()}`,
  ];
  try {
    const target = await admin.query(
      "SELECT current_database()='mindtrace_schema_test' AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=55432 AND current_setting('server_version_num')::int/10000=16 AND current_setting('server_encoding')='UTF8' AND (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS allowed",
    );
    expect(target.rows[0].allowed).toBe(true);
    const checksum = createHash("sha256")
      .update(
        readFileSync(
          "db/postgres/migrations/0001_accounts_identity_journal.up.sql",
        ),
      )
      .digest("hex");
    const migration = await admin.query(
      "SELECT checksum FROM mindtrace_meta.schema_migrations WHERE version=1",
    );
    expect(migration.rows[0]?.checksum).toBe(checksum);
    for (const table of [
      "accounts",
      "auth_identities",
      "product_consents",
      "ai_processing_consents",
      "journal_entries",
    ]) {
      const empty = await admin.query(
        `SELECT NOT EXISTS(SELECT FROM mindtrace.${table}) AS empty`,
      );
      expect(empty.rows[0].empty).toBe(true);
    }
    const identity = createIdentityTransactions(make(identityConfig));
    await identity.run(async (tx) => {
      for (const id of ids)
        await tx.query(
          "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ($1,'en','UTC')",
          [id],
        );
    });
    const appPool = make(appConfig);
    const app = createUserTransactions(appPool);
    const scopes = ids.map((appUserId) => userScopeSchema.parse({ appUserId }));
    const first = await app.run(scopes[0], (tx) =>
      tx.query(
        "SELECT pg_backend_pid() AS pid, mindtrace.current_app_user_id() AS owner",
      ),
    );
    const second = await app.run(scopes[1], (tx) =>
      tx.query(
        "SELECT pg_backend_pid() AS pid, mindtrace.current_app_user_id() AS owner",
      ),
    );
    expect(first.rows[0].pid).toBe(second.rows[0].pid);
    expect(
      first.rows[0].owner === ids[0] && second.rows[0].owner === ids[1],
    ).toBe(true);
    // Direct checkout only for this test: prove no context without a transaction.
    const raw = await appPool.acquire();
    try {
      const empty = await raw.query(
        "SELECT mindtrace.current_app_user_id() IS NULL AS cleared, NOT EXISTS(SELECT FROM mindtrace.accounts) AS hidden",
      );
      expect(empty.rows[0]).toEqual({ cleared: true, hidden: true });
    } finally {
      raw.release();
    }
    console.info("PG_POOL_CONTEXT_REUSE_PASSED");
    await expect(
      app.run(scopes[0], async (tx) => {
        await tx.query(
          "UPDATE mindtrace.accounts SET display_name='Synthetic pool fixture' WHERE app_user_id=$1",
          [ids[0]],
        );
        throw new PostgresError("invalid_data");
      }),
    ).rejects.toMatchObject({ category: "invalid_data" });
    const rolledBack = await app.run(scopes[0], (tx) =>
      tx.query("SELECT display_name FROM mindtrace.accounts"),
    );
    expect(rolledBack.rows[0].display_name).toBeNull();
    const isolated = await app.run(scopes[1], (tx) =>
      tx.query("SELECT app_user_id FROM mindtrace.accounts"),
    );
    expect(
      isolated.rows.length === 1 && isolated.rows[0].app_user_id === ids[1],
    ).toBe(true);
    console.info("PG_POOL_ROLLBACK_RLS_PASSED");
    const slow = createUserTransactions(
      make({ ...appConfig, statementTimeoutMs: 100 }),
    );
    await expect(
      slow.run(scopes[0], (tx) => tx.query("SELECT pg_sleep(2)")),
    ).rejects.toMatchObject({ category: "timeout" });
    await slow.run(scopes[1], (tx) => tx.query("SELECT 1"));
    const controller = new AbortController();
    await expect(
      app.run(
        scopes[0],
        async (tx) => {
          const query = tx.query("SELECT pg_sleep(2)");
          controller.abort();
          return query;
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ category: "cancelled" });
    await app.run(scopes[1], (tx) => tx.query("SELECT 1"));
    console.info("PG_POOL_TIMEOUT_CANCEL_RECOVERY_PASSED");
    const parallel = createUserTransactions(make({ ...appConfig, max: 2 }));
    let arrived = 0;
    let proceed!: () => void;
    const gate = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    const simultaneous = await Promise.all(
      scopes.map((scope) =>
        parallel.run(scope, async (tx) => {
          const result = await tx.query(
            "SELECT pg_backend_pid() AS pid, mindtrace.current_app_user_id() AS owner",
          );
          if (++arrived === 2) proceed();
          await gate;
          return result;
        }),
      ),
    );
    expect(simultaneous[0].rows[0].pid).not.toBe(simultaneous[1].rows[0].pid);
    expect(
      simultaneous.every(
        (result, index) => result.rows[0].owner === ids[index],
      ),
    ).toBe(true);
    console.info("PG_POOL_PARALLEL_CLIENTS_PASSED");
    await appPool.close();
    await appPool.close();
    await expect(app.run(scopes[0], async () => 0)).rejects.toMatchObject({
      category: "closed",
    });
    await admin.query(
      "DELETE FROM mindtrace.accounts WHERE app_user_id=ANY($1::text[])",
      [ids],
    );
    const cleanup = await admin.query(
      "SELECT NOT EXISTS(SELECT FROM mindtrace.accounts WHERE app_user_id=ANY($1::text[])) AS cleaned",
      [ids],
    );
    expect(cleanup.rows[0].cleaned).toBe(true);
    passed = true;
    console.info("PG_POOL_SHUTDOWN_CLEANUP_PASSED");
  } catch (error) {
    // Vitest must not render pg messages, SQL parameters, row values or credentials.
    if (error instanceof PostgresError) throw error;
    throw classifyDatabaseError(error);
  } finally {
    await Promise.allSettled(pools.map((pool) => pool.close()));
    await admin.end().catch(() => {});
    if (!passed)
      console.info("PG_POOL_FAILED_SYNTHETIC_FIXTURES_RETAINED_NO_RETRY");
  }
});
