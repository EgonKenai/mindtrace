import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { evaluateConsentAccess } from "@/server/data/contracts/account";
import { userScopeSchema } from "@/server/data/contracts/shared";
import { PostgresAccountRepository } from "@/server/data/postgres/account-repository";
import { PostgresIdentityRepository } from "@/server/data/postgres/identity-repository";
import {
  createPostgresPool,
  PostgresPool,
  type DriverClient,
} from "@/server/data/postgres/connection";
import {
  validatePostgresConfig,
  type PostgresConfig,
} from "@/server/data/postgres/config";
import {
  classifyDatabaseError,
  PostgresError,
} from "@/server/data/postgres/errors";
import {
  createUserTransactions,
  createIdentityTransactions,
} from "@/server/data/postgres/transaction";

if (
  process.env.MINDTRACE_PG_TEST_AUTHORIZATION !== "LOCAL_ONLY" ||
  process.env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
  process.env.MINDTRACE_PG_PORT !== "55432" ||
  process.env.MINDTRACE_PG_DATABASE !== "mindtrace_schema_test" ||
  process.env.MINDTRACE_PG_TLS !== "false" ||
  process.env.MINDTRACE_PG_APP_USER !== "mindtrace_local_app_test" ||
  process.env.MINDTRACE_PG_IDENTITY_USER !== "mindtrace_local_identity_test" ||
  !process.env.MINDTRACE_PG_TEST_ADMIN_PASSWORD
)
  throw new Error("LOCAL_REPOSITORY_TEST_AUTHORIZATION_REQUIRED_NO_CONNECTION");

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

it("real identity/account/consent repositories, unique race, rollback, RLS and deletion protection", async () => {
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
    application_name: "mindtrace_repository_preflight",
  });
  admin.on("error", () => {});
  const pools: PostgresPool[] = [];
  const cleanupIds = new Set<string>();
  let passed = false;
  const run = randomUUID();
  const defaults = { locale: "zh-CN" as const, timeZone: "Asia/Shanghai" };
  const make = (config: PostgresConfig) => {
    const pool = createPostgresPool(config);
    pools.push(pool);
    return pool;
  };
  const wrap = (
    native: PostgresPool,
    config: PostgresConfig,
    hook: (client: DriverClient) => DriverClient,
  ) => {
    const pool = new PostgresPool(config, {
      async connect() {
        return hook(await native.acquire());
      },
      end: () => native.close(),
    });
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
      expect(
        (
          await admin.query(
            `SELECT NOT EXISTS(SELECT FROM mindtrace.${table}) AS empty`,
          )
        ).rows[0].empty,
      ).toBe(true);
    }
    // Check both real logins before any fixture write, not by superuser SET ROLE.
    const appPool = make(appConfig);
    const identityPool = make(identityConfig);
    const appTransactions = createUserTransactions(appPool);
    await appTransactions.run(
      userScopeSchema.parse({ appUserId: `fictional-preflight-${run}` }),
      (tx) => tx.query("SELECT 1"),
    );
    await createIdentityTransactions(identityPool).run((tx) =>
      tx.query("SELECT 1"),
    );
    console.info("PG_REPOSITORY_PREFLIGHT_PASSED");
    const identities = new PostgresIdentityRepository(identityPool);
    const accounts = new PostgresAccountRepository(appPool);
    const firebase = {
      provider: "firebase" as const,
      issuer: `fictional-project-${run}`,
      subject: `fictional-${run}`,
    };
    const a = await identities.registerLegacyFirebase(firebase, defaults);
    cleanupIds.add(a.appUserId);
    expect(a.appUserId === firebase.subject).toBe(true);
    expect(
      (
        await identities.registerLegacyFirebase(firebase, {
          locale: "en",
          timeZone: "UTC",
        })
      ).appUserId === a.appUserId,
    ).toBe(true);
    await expect(
      identities.registerLegacyFirebase(
        { ...firebase, issuer: `other-fictional-${run}` },
        defaults,
      ),
    ).rejects.toMatchObject({ code: "IDENTITY_CONFLICT" });
    const b = await identities.provisionChina(
      {
        provider: "cloudbase",
        issuer: `fictional-environment-${run}`,
        subject: "fictional-b",
      },
      defaults,
    );
    cleanupIds.add(b.appUserId);
    expect(/^cn_[0-9a-f-]{36}$/.test(b.appUserId)).toBe(true);
    const sa = userScopeSchema.parse({ appUserId: a.appUserId });
    const sb = userScopeSchema.parse({ appUserId: b.appUserId });
    expect(
      (await identities.resolve(firebase))?.appUserId === a.appUserId,
    ).toBe(true);
    console.info("PG_REPOSITORY_IDENTITY_COMPATIBILITY_PASSED");
    let arrived = 0;
    let open!: () => void;
    let uniqueConflicts = 0;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const candidates: string[] = [];
    const raceIdentity = {
      provider: "cloudbase" as const,
      issuer: `fictional-race-${run}`,
      subject: "same-identity",
    };
    const racePool = wrap(make(identityConfig), identityConfig, (client) => ({
      async query(sql, parameters = []) {
        if (sql.startsWith("INSERT INTO mindtrace.accounts"))
          candidates.push(String(parameters[0]));
        try {
          const result = await client.query(sql, parameters);
          // Barrier forces BOTH initial exact-key reads to finish empty before either INSERT.
          if (
            sql.startsWith("SELECT") &&
            sql.includes("FROM mindtrace.auth_identities") &&
            parameters[1] === raceIdentity.issuer &&
            result.rows.length === 0
          ) {
            if (++arrived === 2) open();
            await gate;
          }
          return result;
        } catch (error) {
          if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "23505"
          )
            uniqueConflicts++;
          throw error;
        }
      },
      release: (destroy) => client.release(destroy),
    }));
    const racing = new PostgresIdentityRepository(racePool);
    const winners = await Promise.all([
      racing.provisionChina(raceIdentity, defaults),
      racing.provisionChina(raceIdentity, defaults),
    ]);
    for (const id of candidates) cleanupIds.add(id);
    expect(arrived).toBe(2);
    expect(uniqueConflicts).toBe(1);
    expect(candidates.length === 2 && candidates[0] !== candidates[1]).toBe(
      true,
    );
    expect(winners[0].appUserId === winners[1].appUserId).toBe(true);
    const survivor = await admin.query(
      "SELECT count(*)::int AS count FROM mindtrace.accounts WHERE app_user_id=ANY($1::text[])",
      [candidates],
    );
    expect(survivor.rows[0].count).toBe(1);
    console.info("PG_REPOSITORY_UNIQUE_RACE_NO_ORPHAN_PASSED");
    const basic = {
      adultConfirmed: true as const,
      privacyAccepted: true as const,
      productBoundaryAccepted: true as const,
      aiProcessingAccepted: false,
      ...defaults,
    };
    await accounts.recordConsent(sa, basic);
    let snapshot = await accounts.getAccessSnapshot(sa);
    expect(evaluateConsentAccess(snapshot)).toEqual({
      hasProductAccess: true,
      hasAiAccess: false,
    });
    expect((snapshot.account?.adultConfirmedAt?.seconds ?? 0) > 0).toBe(true);
    const before = snapshot;
    await accounts.ensure(sa, { locale: "en", timeZone: "UTC" });
    expect(await accounts.get(sa)).toEqual(before.account);
    await accounts.recordAiProcessingConsent(sa, {
      accepted: true,
      locale: "en",
    });
    expect(evaluateConsentAccess(await accounts.getAccessSnapshot(sa))).toEqual(
      { hasProductAccess: true, hasAiAccess: true },
    );
    await accounts.recordAiProcessingConsent(sa, {
      accepted: false,
      locale: "en",
    });
    snapshot = await accounts.getAccessSnapshot(sa);
    expect(evaluateConsentAccess(snapshot)).toEqual({
      hasProductAccess: true,
      hasAiAccess: false,
    });
    console.info("PG_REPOSITORY_CONSENT_BOUNDARIES_PASSED");
    const faultPool = wrap(make(appConfig), appConfig, (client) => ({
      query(sql, parameters = []) {
        if (sql.startsWith("INSERT INTO mindtrace.ai_processing_consents")) {
          const invalid = [...parameters];
          invalid[4] = "invalid-fixture-locale";
          return client.query(sql, invalid); // Actual PostgreSQL CHECK failure, synthetic rows only.
        }
        return client.query(sql, parameters);
      },
      release: (destroy) => client.release(destroy),
    }));
    await expect(
      new PostgresAccountRepository(faultPool).recordConsent(sa, {
        ...basic,
        locale: "en",
        timeZone: "UTC",
        aiProcessingAccepted: true,
      }),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(await accounts.getAccessSnapshot(sa)).toEqual(snapshot);
    console.info("PG_REPOSITORY_CONSENT_ATOMIC_ROLLBACK_PASSED");
    await appTransactions.run(sa, async (tx) => {
      expect(
        (
          await tx.query(
            "SELECT app_user_id FROM mindtrace.accounts WHERE app_user_id=$1",
            [b.appUserId],
          )
        ).rows,
      ).toHaveLength(0);
    });
    await appTransactions.run(sb, async (tx) => {
      expect(
        (
          await tx.query(
            "SELECT consent_id FROM mindtrace.product_consents WHERE app_user_id=$1",
            [a.appUserId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await tx.query(
            "SELECT consent_id FROM mindtrace.ai_processing_consents WHERE app_user_id=$1",
            [a.appUserId],
          )
        ).rows,
      ).toHaveLength(0);
    });
    await expect(
      appTransactions.run(sa, (tx) =>
        tx.query(
          "INSERT INTO mindtrace.auth_identities(app_user_id,provider,issuer,subject) VALUES ($1,'cloudbase','fictional','unauthorized')",
          [a.appUserId],
        ),
      ),
    ).rejects.toMatchObject({ category: "permission" });
    await expect(
      appTransactions.run(sa, (tx) =>
        tx.query(
          "UPDATE mindtrace.auth_identities SET subject='unauthorized' WHERE app_user_id=$1",
          [a.appUserId],
        ),
      ),
    ).rejects.toMatchObject({ category: "permission" });
    expect((await accounts.getAccessSnapshot(sb)).productConsent).toBeNull();
    await appTransactions.run(sa, (tx) =>
      tx.query(
        "UPDATE mindtrace.accounts SET status='deletion_requested' WHERE app_user_id=$1",
        [a.appUserId],
      ),
    );
    const deleted = await accounts.getAccessSnapshot(sa);
    expect((await accounts.ensure(sa, defaults)).status).toBe(
      "deletion_requested",
    );
    await expect(accounts.recordConsent(sa, basic)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      accounts.recordAiProcessingConsent(sa, { accepted: true, locale: "en" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await accounts.getAccessSnapshot(sa)).toEqual(deleted);
    expect(evaluateConsentAccess(deleted)).toEqual({
      hasProductAccess: false,
      hasAiAccess: false,
    });
    console.info("PG_REPOSITORY_RLS_DELETION_PROTECTION_PASSED");
    await admin.query(
      "DELETE FROM mindtrace.accounts WHERE app_user_id=ANY($1::text[])",
      [[...cleanupIds]],
    );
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
    console.info("PG_REPOSITORY_CLEANUP_CONFIRMED");
  } catch (error) {
    if (error instanceof PostgresError) throw error;
    throw classifyDatabaseError(error);
  } finally {
    const closed = await Promise.allSettled(pools.map((pool) => pool.close()));
    await admin.end().catch(() => {
      throw new PostgresError("connection");
    });
    if (!passed)
      console.info("PG_REPOSITORY_FAILED_FIXTURES_RETAINED_NO_RETRY");
    if (closed.some((result) => result.status === "rejected"))
      throw new PostgresError("connection");
  }
});
