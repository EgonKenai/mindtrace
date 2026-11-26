import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Pool, type PoolClient } from "pg";
import { expect, it } from "vitest";
import { createIsolatedChinaAuth } from "@/server/auth/china/factory";
import { sessionCookie } from "@/server/auth/china/security";
import { AuthConnectionPool } from "@/server/auth/storage/pool";
import type { AuthSql } from "@/server/auth/storage/model";
import {
  createPostgresPool,
  type PostgresPool,
} from "@/server/data/postgres/connection";
import { validatePostgresConfig } from "@/server/data/postgres/config";
import { PostgresIdentityRepository } from "@/server/data/postgres/identity-repository";
import { PostgresAccountRepository } from "@/server/data/postgres/account-repository";
import { userScopeSchema } from "@/server/data/contracts/shared";
import { chinaFixture, chinaConfig, origin } from "../fixtures/china-auth";
import { classifyAuthTestSqlState } from "./auth-test-diagnostics";
const roles = [
  ["postgres", "MINDTRACE_PG_TEST_ADMIN_PASSWORD", null],
  ["mindtrace_local_app_test", "MINDTRACE_PG_APP_PASSWORD", "mindtrace_app"],
  [
    "mindtrace_local_identity_test",
    "MINDTRACE_PG_IDENTITY_PASSWORD",
    "mindtrace_identity",
  ],
  [
    "mindtrace_local_auth_gateway_test",
    "MINDTRACE_PG_AUTH_GATEWAY_PASSWORD",
    "mindtrace_auth_gateway",
  ],
  [
    "mindtrace_local_auth_worker_test",
    "MINDTRACE_PG_AUTH_WORKER_PASSWORD",
    "mindtrace_auth_worker",
  ],
  ["mindtrace_local_public_test", "MINDTRACE_PG_PUBLIC_PASSWORD", null],
] as const;
if (
  process.env.MINDTRACE_PG_CHINA_AUTH_AUTHORIZATION !==
    "LOCAL_CHINA_AUTH_ONLY" ||
  process.env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
  process.env.MINDTRACE_PG_PORT !== "55432" ||
  process.env.MINDTRACE_PG_DATABASE !== "mindtrace_schema_test" ||
  roles.some(([, key]) => !process.env[key]) ||
  Object.keys(process.env).some((k) => k.startsWith("PG") && process.env[k])
)
  throw new Error("LOCAL_CHINA_AUTH_GATES_REQUIRED_NO_CONNECTION");
const files = [
  [
    "0001_accounts_identity_journal.up.sql",
    "18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d",
  ],
  [
    "0002_auth_storage.up.sql",
    "16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693",
  ],
  [
    "0003_session_repository.up.sql",
    "05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa",
  ],
] as const;
const tables = [
  "mindtrace.accounts",
  "mindtrace.auth_identities",
  "mindtrace.product_consents",
  "mindtrace.ai_processing_consents",
  "mindtrace.journal_entries",
  "mindtrace_auth.sessions",
  "mindtrace_auth.session_credentials",
  "mindtrace_auth.verification_challenges",
  "mindtrace_auth.rate_limit_buckets",
] as const;
it("real local PostgreSQL email orchestration with mock CloudBase; no cloud or email", async () => {
  const run = randomUUID(),
    labels = [
      "preflight",
      "signup_cookie_and_consent",
      "existing_signin",
      "concurrent_otp_consumption",
      "stored_failed_attempts",
      "shared_limit_and_denial_persistence",
      "cross_subject_mapping",
      "logout_and_isolation",
      "secret_permissions",
      "cleanup",
    ];
  const evidence = {
    passed: false,
    cleanupConfirmed: false,
    realCloudBaseCalls: 0,
    lockWaitObserved: false,
    cases: labels.map((label) => ({ label, status: "not_covered", code: "" })),
  };
  const base = {
    host: "127.0.0.1",
    port: 55432,
    database: "mindtrace_schema_test",
    tls: false,
  };
  const admins: Pool[] = [];
  let auth: AuthConnectionPool | undefined, lease: PoolClient | undefined;
  const core: PostgresPool[] = [];
  const owners = new Set<string>(),
    challengeHashes = new Set<string>(),
    bucketHashes = new Set<string>();
  let current = "preflight";
  const admin = new Pool({
    ...base,
    user: "postgres",
    password: process.env.MINDTRACE_PG_TEST_ADMIN_PASSWORD,
    ssl: false,
    max: 3,
    connectionTimeoutMillis: 3000,
    statement_timeout: 6000,
    query_timeout: 7000,
    options: "-c timezone=UTC -c search_path=pg_catalog",
  });
  admin.on("error", () => {});
  admins.push(admin);
  const step = async (label: string, action: () => Promise<void>) => {
    current = label;
    await action();
    evidence.cases.find((c) => c.label === label)!.status = "passed";
  };
  const empty = async () => {
    for (const t of tables)
      expect(
        (await admin.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n,
      ).toBe(0);
  };
  try {
    await step("preflight", async () => {
      lease = await admin.connect();
      expect(
        (await lease.query("SELECT pg_try_advisory_lock(682104004) AS ok"))
          .rows[0].ok,
      ).toBe(true);
      expect(
        (
          await admin.query(
            "SELECT current_database()='mindtrace_schema_test' AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=55432 AND current_setting('server_version_num')::int=160016 AND current_setting('data_directory')='D:/MindTraceLocal/postgres16-test/data' AS ok",
          )
        ).rows[0].ok,
      ).toBe(true);
      await empty();
      const rows = (
        await admin.query(
          "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
        )
      ).rows;
      expect(rows).toHaveLength(3);
      for (let i = 0; i < files.length; i++) {
        const [file, hash] = files[i];
        expect(
          createHash("sha256")
            .update(readFileSync(`db/postgres/migrations/${file}`))
            .digest("hex"),
        ).toBe(hash);
        expect(rows[i]).toEqual({ version: i + 1, checksum: hash });
      }
      for (const [user, key, group] of roles) {
        const p =
          user === "postgres"
            ? admin
            : new Pool({
                ...base,
                user,
                password: process.env[key],
                ssl: false,
                max: 1,
                connectionTimeoutMillis: 3000,
                statement_timeout: 5000,
                query_timeout: 6000,
              });
        if (p !== admin) {
          p.on("error", () => {});
          admins.push(p);
        }
        const r = (
          await p.query(
            "SELECT current_user AS name,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,coalesce((SELECT array_agg(r.rolname::text ORDER BY r.rolname) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE m.member=p.oid),ARRAY[]::text[]) AS groups FROM pg_roles p WHERE rolname=current_user",
          )
        ).rows[0];
        expect(r.name).toBe(user);
        if (user === "postgres") expect(r.rolsuper).toBe(true);
        else {
          expect([
            r.rolsuper,
            r.rolbypassrls,
            r.rolcreatedb,
            r.rolcreaterole,
            r.rolreplication,
          ]).toEqual([false, false, false, false, false]);
          expect(r.groups).toEqual(group ? [group] : []);
        }
      }
    });
    auth = new AuthConnectionPool({
      gateway: {
        ...base,
        user: "mindtrace_local_auth_gateway_test",
        password: process.env.MINDTRACE_PG_AUTH_GATEWAY_PASSWORD!,
      },
      worker: {
        ...base,
        user: "mindtrace_local_auth_worker_test",
        password: process.env.MINDTRACE_PG_AUTH_WORKER_PASSWORD!,
      },
    });
    const sql: AuthSql = {
      call: async (role, fn, values, signal) => {
        if (fn === "create_challenge" && Buffer.isBuffer(values[0]))
          challengeHashes.add(values[0].toString("hex"));
        if (fn === "consume_limit" && Buffer.isBuffer(values[0]))
          bucketHashes.add(values[0].toString("hex"));
        return auth!.call(role, fn, values, signal);
      },
    };
    const makeCore = (role: "application" | "identity") => {
      const p = createPostgresPool(
        validatePostgresConfig({
          ...base,
          role,
          user:
            role === "application"
              ? "mindtrace_local_app_test"
              : "mindtrace_local_identity_test",
          password:
            process.env[
              role === "application"
                ? "MINDTRACE_PG_APP_PASSWORD"
                : "MINDTRACE_PG_IDENTITY_PASSWORD"
            ],
        }),
        () => {},
      );
      core.push(p);
      return p;
    };
    const actualIdentity = new PostgresIdentityRepository(makeCore("identity")),
      accounts = new PostgresAccountRepository(makeCore("application"));
    const fake = chinaFixture();
    const flow = createIsolatedChinaAuth({
      config: chinaConfig,
      origin,
      sql,
      accounts,
      identities: {
        provisionChina: async (identity, defaults) => {
          const m = await actualIdentity.provisionChina(identity, defaults);
          owners.add(m.appUserId);
          return m;
        },
      },
      transport: fake.transport,
      network: fake.network,
      keys: {
        version: "fictional-integration-v1",
        session: randomBytes(32),
        challenge: randomBytes(32),
        hmac: randomBytes(32),
      },
    });
    const headers: string[] = [];
    async function send(intent: "signin" | "signup") {
      const initial = await flow.handlers.begin(fake.req("begin")),
        csrf = ((await initial.json()) as { csrf: string }).csrf,
        cookie = initial.headers.getSetCookie()[0].split(";")[0];
      const sent = await flow.handlers.send(
        fake.req(
          "send",
          {
            email: "fictional@example.invalid",
            intent,
            defaults: { locale: "zh-CN", timeZone: "Asia/Shanghai" },
          },
          cookie,
          csrf,
        ),
      );
      expect(sent.status).toBe(200);
      return {
        csrf,
        cookie,
        challenge: ((await sent.json()) as { challenge: string }).challenge,
      };
    }
    async function verify(s: Awaited<ReturnType<typeof send>>) {
      return flow.handlers.verify(
        fake.req(
          "verify",
          { challenge: s.challenge, code: "123456" },
          s.cookie,
          s.csrf,
        ),
      );
    }
    const header = (r: Response) =>
      r.headers
        .getSetCookie()
        .find((v) => v.startsWith(sessionCookie + "="))!
        .split(";")[0];
    await step("signup_cookie_and_consent", async () => {
      const result = await verify(await send("signup"));
      expect(result.status).toBe(200);
      headers.push(header(result));
      const status = await flow.handlers.session(
        fake.req("session", undefined, headers[0]),
      );
      expect(await status.json()).toMatchObject({
        hasProductAccess: false,
        hasAiAccess: false,
      });
      const owner = [...owners][0];
      await accounts.recordConsent(
        userScopeSchema.parse({ appUserId: owner }),
        {
          adultConfirmed: true,
          privacyAccepted: true,
          productBoundaryAccepted: true,
          aiProcessingAccepted: false,
          locale: "zh-CN",
          timeZone: "Asia/Shanghai",
        },
      );
      const next = await flow.handlers.session(
        fake.req("session", undefined, headers[0]),
      );
      expect(await next.json()).toMatchObject({
        hasProductAccess: true,
        hasAiAccess: false,
      });
    });
    await step("existing_signin", async () => {
      const result = await verify(await send("signin"));
      expect(result.status).toBe(200);
      headers.push(header(result));
      expect(owners.size).toBe(1);
    });
    await step("concurrent_otp_consumption", async () => {
      const s = await send("signin"),
        before = fake.transport.mock.calls.filter(([r]) =>
          r.url.includes("/verification/verify"),
        ).length;
      const results = await Promise.all([verify(s), verify(s)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
      expect(
        fake.transport.mock.calls.filter(([r]) =>
          r.url.includes("/verification/verify"),
        ).length - before,
      ).toBe(1);
      expect((await verify(s)).status).toBe(400);
    });
    await step("stored_failed_attempts", async () => {
      const s = await send("signin"),
        original = fake.transport.getMockImplementation()!;
      fake.transport.mockImplementation(async (r) =>
        r.url.includes("/verification/verify")
          ? new Response(
              JSON.stringify({ error: "invalid_verification_code" }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            )
          : original(r),
      );
      for (let i = 0; i < 6; i++) expect((await verify(s)).status).toBe(400);
      fake.transport.mockImplementation(original);
      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM mindtrace_auth.verification_challenges WHERE failed_attempts=5 AND state='sent'",
          )
        ).rows[0].n,
      ).toBe(1);
    });
    await step("shared_limit_and_denial_persistence", async () => {
      const key = randomBytes(32);
      bucketHashes.add(key.toString("hex"));
      expect(
        await sql.call("gateway", "consume_limit", [key, "network", 3600, 1]),
      ).toBe(true);
      const values = await Promise.all([
        sql.call("gateway", "consume_limit", [key, "network", 3600, 1]),
        sql.call("gateway", "consume_limit", [key, "network", 3600, 1]),
      ]);
      expect(values).toEqual([false, false]);
      expect(
        (
          await admin.query(
            "SELECT count FROM mindtrace_auth.rate_limit_buckets WHERE bucket_hmac=$1",
            [key],
          )
        ).rows[0].count,
      ).toBe(2);
    });
    await step("cross_subject_mapping", async () => {
      fake.setSubject("fictional-second-subject");
      const result = await verify(await send("signin"));
      expect(result.status).toBe(200);
      headers.push(header(result));
      expect(owners.size).toBe(2);
      const a = await flow.sessions.read(
          headers[0].slice(headers[0].indexOf("=") + 1),
        ),
        b = await flow.sessions.read(
          headers[2].slice(headers[2].indexOf("=") + 1),
        );
      expect(a?.appUserId).not.toBe(b?.appUserId);
      const status = await flow.handlers.session(
        fake.req("session", undefined, headers[2]),
      );
      expect(await status.json()).toMatchObject({
        hasProductAccess: false,
        hasAiAccess: false,
      });
    });
    await step("logout_and_isolation", async () => {
      const status = await flow.handlers.session(
          fake.req("session", undefined, headers[0]),
        ),
        csrf = ((await status.json()) as { csrf: string }).csrf;
      expect(
        (
          await flow.handlers.logout(
            fake.req("logout", undefined, headers[0], csrf),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await flow.handlers.session(
            fake.req("session", undefined, headers[0]),
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await flow.handlers.session(
            fake.req("session", undefined, headers[1]),
          )
        ).status,
      ).toBe(200);
    });
    await step("secret_permissions", async () => {
      for (const p of admins.filter((p) => p !== admin)) {
        let state = "SUCCESS";
        try {
          await p.query(
            "SELECT ciphertext FROM mindtrace_auth.session_credentials",
          );
        } catch (error) {
          state = classifyAuthTestSqlState(error);
        }
        expect(state).toBe("42501");
      }
    });
    await step("cleanup", async () => {
      for (const owner of owners)
        await admin.query(
          "DELETE FROM mindtrace.accounts WHERE app_user_id=$1",
          [owner],
        );
      for (const hash of challengeHashes)
        await admin.query(
          "DELETE FROM mindtrace_auth.verification_challenges WHERE handle_hash=$1",
          [Buffer.from(hash, "hex")],
        );
      for (const hash of bucketHashes)
        await admin.query(
          "DELETE FROM mindtrace_auth.rate_limit_buckets WHERE bucket_hmac=$1",
          [Buffer.from(hash, "hex")],
        );
      await empty();
      evidence.cleanupConfirmed = true;
    });
    evidence.passed = true;
  } catch (error) {
    Object.assign(evidence.cases.find((c) => c.label === current)!, {
      status: "failed",
      code: classifyAuthTestSqlState(error),
    });
    throw new Error(
      `CHINA_AUTH_INTEGRATION_FAILED_${current}_REVIEW_SAFE_EVIDENCE`,
    );
  } finally {
    await auth?.close().catch(() => {});
    await Promise.all(core.map((p) => p.close().catch(() => {})));
    if (lease) {
      await lease.query("SELECT pg_advisory_unlock(682104004)").catch(() => {});
      lease.release();
    }
    await Promise.all(admins.map((p) => p.end().catch(() => {})));
    mkdirSync(".tmp", { recursive: true });
    writeFileSync(
      `.tmp/postgres-china-auth-${run}.json`,
      JSON.stringify(evidence, null, 2),
    );
  }
});
