import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Pool, type PoolClient } from "pg";
import { expect, it } from "vitest";
import { CredentialCipher } from "@/server/auth/crypto/credentials";
import { verifiedAuthIdentitySchema } from "@/server/auth/providers/contracts";
import { AuthConnectionPool } from "@/server/auth/storage/pool";
import {
  PostgresSessionRepository,
  sessionHandleHash,
} from "@/server/auth/storage/session-repository";
import { RefreshCoordinator } from "@/server/auth/refresh/coordinator";
import { SessionStorageError } from "@/server/auth/storage/model";
import { identityMappingSchema } from "@/server/data/contracts/identity";
import { classifyAuthTestSqlState } from "./auth-test-diagnostics";
import {
  authTables,
  resolveAuthTableOids,
  hasDirectAuthTableAccess,
} from "./session-preflight";

const logins = {
  admin: ["postgres", "MINDTRACE_PG_TEST_ADMIN_PASSWORD"],
  gateway: [
    "mindtrace_local_auth_gateway_test",
    "MINDTRACE_PG_AUTH_GATEWAY_PASSWORD",
  ],
  worker: [
    "mindtrace_local_auth_worker_test",
    "MINDTRACE_PG_AUTH_WORKER_PASSWORD",
  ],
  app: ["mindtrace_local_app_test", "MINDTRACE_PG_APP_PASSWORD"],
  identity: ["mindtrace_local_identity_test", "MINDTRACE_PG_IDENTITY_PASSWORD"],
  public: ["mindtrace_local_public_test", "MINDTRACE_PG_PUBLIC_PASSWORD"],
} as const;
if (
  process.env.MINDTRACE_PG_SESSION_AUTHORIZATION !== "LOCAL_SESSION_ONLY" ||
  process.env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
  process.env.MINDTRACE_PG_PORT !== "55432" ||
  process.env.MINDTRACE_PG_DATABASE !== "mindtrace_schema_test" ||
  Object.values(logins).some(([, key]) => !process.env[key]) ||
  Object.keys(process.env).some((k) => k.startsWith("PG") && process.env[k])
)
  throw new Error("LOCAL_SESSION_GATES_REQUIRED_NO_CONNECTION");

const historical = [
  [
    "0001_accounts_identity_journal.up.sql",
    "18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d",
  ],
  [
    "0002_auth_storage.up.sql",
    "16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693",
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
const config = {
  provider: "cloudbase",
  dataBackend: "postgres",
  environmentId: "fictional-session",
  region: "ap-shanghai",
  clientId: "fictional-client",
  issuer: "cloudbase:ap-shanghai:fictional-session",
} as const;

const labels = [
  "preflight",
  "fixture_setup",
  "atomic_create_read_touch_rekey",
  "permissions_and_environment_fences",
  "atomic_failure_and_identity_binding",
  "expiry_and_timeout_fail_closed",
  "refresh_single_winner_logout_fence",
  "real_claim_lock_wait",
  "real_delete_lock_wait",
  "successful_fake_refresh_and_revoke_all",
  "commit_receipt_recovery",
  "cleanup",
];
it("guarded local session repository, encrypted envelopes and fake upstream refresh; no real cloud", async () => {
  const run = randomUUID();
  const evidence: {
    passed: boolean;
    cleanupConfirmed: boolean;
    migrationApplied: boolean;
    migration: {
      attempts: number;
      outcome:
        | "not_attempted"
        | "attempting"
        | "completed"
        | "failed_or_unknown";
      observedVersions: number[] | null;
      registrationVerified: boolean;
    };
    preflight: {
      step: string;
      role: keyof typeof logins | null;
      table: (typeof authTables)[number] | null;
      expected: boolean | null;
      actual: boolean | null;
    };
    cases: { label: string; status: string; code?: string }[];
    locks: {
      label: string;
      blocker: number;
      blocked: number;
      observed: boolean;
    }[];
  } = {
    passed: false,
    cleanupConfirmed: false,
    migrationApplied: false,
    migration: {
      attempts: 0,
      outcome: "not_attempted",
      observedVersions: null,
      registrationVerified: false,
    },
    preflight: {
      step: "not_started",
      role: null,
      table: null,
      expected: null,
      actual: null,
    },
    cases: labels.map((label) => ({ label, status: "not_covered" })),
    locks: [],
  };
  mkdirSync(".tmp", { recursive: true });
  const pools: Pool[] = [],
    owners: string[] = [];
  const make = (role: keyof typeof logins) => {
    const [user, key] = logins[role];
    const p = new Pool({
      host: "127.0.0.1",
      port: 55432,
      database: "mindtrace_schema_test",
      user,
      password: process.env[key],
      ssl: false,
      max: 3,
      connectionTimeoutMillis: 3000,
      statement_timeout: 8000,
      query_timeout: 9000,
      lock_timeout: 6000,
      options: "-c timezone=UTC -c search_path=pg_catalog",
      application_name: "mindtrace_session_test",
    });
    p.on("error", () => {});
    pools.push(p);
    return p;
  };
  const admin = make("admin"),
    gateway = make("gateway"),
    worker = make("worker");
  let auth: AuthConnectionPool | undefined;
  let lease: PoolClient | undefined;
  let current = "preflight";
  async function check(label: string, action: () => Promise<void>) {
    current = label;
    await action();
    evidence.cases.find((c) => c.label === label)!.status = "passed";
  }
  async function denied(action: () => Promise<unknown>) {
    let code = "SUCCESS";
    try {
      await action();
    } catch (error) {
      code = classifyAuthTestSqlState(error);
    }
    expect(["28000", "42501", "40001", "23505", "23514", "22023"]).toContain(
      code,
    );
  }
  async function empty() {
    for (const t of tables)
      expect(
        (await admin.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n,
      ).toBe(0);
  }
  async function race(
    label: string,
    aPool: Pool,
    bPool: Pool,
    first: (c: PoolClient) => Promise<unknown>,
    second: (c: PoolClient) => Promise<unknown>,
    expected: string,
  ) {
    const a = await aPool.connect();
    let b: PoolClient | undefined;
    let pending: Promise<string> | undefined;
    try {
      b = await bPool.connect();
      await a.query("BEGIN");
      await b.query("BEGIN");
      const ap = (await a.query("SELECT pg_backend_pid() AS p")).rows[0]
          .p as number,
        bp = (await b.query("SELECT pg_backend_pid() AS p")).rows[0]
          .p as number;
      expect(ap).not.toBe(bp);
      await first(a);
      pending = second(b).then(
        () => "SUCCESS",
        (e) => classifyAuthTestSqlState(e),
      );
      const end = Date.now() + 2500;
      let observed = false;
      while (Date.now() < end) {
        if (
          (
            await admin.query(
              "SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked",
              [ap, bp],
            )
          ).rows[0].blocked
        ) {
          observed = true;
          break;
        }
      }
      evidence.locks.push({ label, blocker: ap, blocked: bp, observed });
      expect(observed).toBe(true);
      await a.query("COMMIT");
      expect(await pending).toBe(expected);
      await b.query(expected === "SUCCESS" ? "COMMIT" : "ROLLBACK");
    } finally {
      await a.query("ROLLBACK").catch(() => {});
      if (pending) await pending;
      if (b) {
        await b.query("ROLLBACK").catch(() => {});
        b.release();
      }
      a.release();
    }
  }
  try {
    await check("preflight", async () => {
      evidence.preflight.step = "suite_lock";
      lease = await admin.connect();
      expect(
        (await lease.query("SELECT pg_try_advisory_lock(682104004) AS ok"))
          .rows[0].ok,
      ).toBe(true);
      evidence.preflight.step = "fixed_target";
      const target = (
        await admin.query(
          "SELECT current_database()='mindtrace_schema_test' AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=55432 AND current_setting('server_version_num')::int=160016 AND current_setting('data_directory')='D:/MindTraceLocal/postgres16-test/data' AS ok",
        )
      ).rows[0];
      expect(target.ok).toBe(true);
      evidence.preflight.step = "nine_empty_tables";
      await empty();
      evidence.preflight.step = "historical_migration_checks";
      const migrations = (
        await admin.query(
          "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
        )
      ).rows;
      expect([2, 3]).toContain(migrations.length);
      evidence.migration.observedVersions = migrations
        .map((row) => row.version)
        .filter((v) => Number.isInteger(v) && v >= 1 && v <= 3);
      for (let i = 0; i < historical.length; i++) {
        const [file, hash] = historical[i];
        expect(
          createHash("sha256")
            .update(readFileSync(`db/postgres/migrations/${file}`))
            .digest("hex"),
        ).toBe(hash);
        expect(migrations[i]).toEqual({ version: i + 1, checksum: hash });
      }
      const expectedGroups = {
        gateway: "mindtrace_auth_gateway",
        worker: "mindtrace_auth_worker",
        app: "mindtrace_app",
        identity: "mindtrace_identity",
        public: null,
      } as const;
      evidence.preflight.step = "resolve_auth_table_oids";
      const tableOids = await resolveAuthTableOids((text, values) =>
        admin.query(text, values),
      );
      for (const role of Object.keys(logins) as (keyof typeof logins)[]) {
        Object.assign(evidence.preflight, {
          step: "role_attributes_and_memberships",
          role,
          table: null,
          expected: null,
          actual: null,
        });
        const p =
          role === "admin"
            ? admin
            : role === "gateway"
              ? gateway
              : role === "worker"
                ? worker
                : make(role);
        const row = (
          await p.query(
            "SELECT current_user AS name,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,coalesce((SELECT array_agg(r.rolname::text ORDER BY r.rolname) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE m.member=p.oid),ARRAY[]::text[]) AS groups FROM pg_roles p WHERE rolname=current_user",
          )
        ).rows[0];
        expect(row.name).toBe(logins[role][0]);
        if (role === "admin") expect(row.rolsuper).toBe(true);
        else {
          expect([
            row.rolsuper,
            row.rolbypassrls,
            row.rolcreatedb,
            row.rolcreaterole,
            row.rolreplication,
          ]).toEqual([false, false, false, false, false]);
          const group = expectedGroups[role];
          expect(row.groups).toEqual(group ? [group] : []);
          for (const table of authTables) {
            Object.assign(evidence.preflight, {
              step: "no_direct_auth_table_access",
              role,
              table,
              expected: false,
              actual: null,
            });
            const actual = await hasDirectAuthTableAccess(
              (text, values) => p.query(text, values),
              tableOids[table],
            );
            evidence.preflight.actual = actual;
            expect(actual).toBe(false);
          }
        }
      }
      Object.assign(evidence.preflight, {
        step: "migration_0003_hash",
        role: "admin",
        table: null,
        expected: null,
        actual: null,
      });
      const file = readFileSync(
          "db/postgres/migrations/0003_session_repository.up.sql",
          "utf8",
        ),
        hash = createHash("sha256").update(Buffer.from(file)).digest("hex");
      expect(hash).toBe(
        "05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa",
      );
      if (migrations.length === 2) {
        evidence.preflight.step = "migration_0003_apply";
        const c = await admin.connect();
        try {
          evidence.migration.attempts++;
          evidence.migration.outcome = "attempting";
          await c.query(file.replace(":'migration_sha256'", `'${hash}'`));
          evidence.migrationApplied = true;
          evidence.migration.outcome = "completed";
        } catch (error) {
          evidence.migration.outcome = "failed_or_unknown";
          await c.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          c.release();
        }
      } else expect(migrations[2]).toEqual({ version: 3, checksum: hash });
      evidence.preflight.step = "migration_0003_registration";
      const registered = (
        await admin.query(
          "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations WHERE version=3",
        )
      ).rows;
      expect(registered).toEqual([{ version: 3, checksum: hash }]);
      evidence.migration.registrationVerified = true;
      evidence.preflight.step = "definer_acl_and_ownership";
      const functions = await admin.query(
        "SELECT p.proname,p.prosecdef,r.rolname,p.proconfig,EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.pronamespace='mindtrace_auth'::regnamespace AND p.proname IN ('bound_session','session_projection','read_bound_session','read_envelope','create_session_envelope','touch_bound_session','revoke_bound_session','revoke_sibling_sessions','claim_bound_refresh','complete_bound_refresh','rotate_envelope')",
      );
      expect(functions.rows).toHaveLength(11);
      for (const row of functions.rows) {
        expect(row.prosecdef).toBe(true);
        expect(row.rolname).toBe("mindtrace_auth_executor");
        expect(row.proconfig).toContain("search_path=pg_catalog");
        expect(row.public_execute).toBe(false);
      }
      for (const table of tables.slice(5)) {
        evidence.preflight.step = "rls_and_table_ownership";
        const rls = (
          await admin.query(
            "SELECT relrowsecurity,relforcerowsecurity,relowner=(SELECT oid FROM pg_roles WHERE rolname='mindtrace_auth_executor') AS executor_owner FROM pg_class WHERE oid=$1::regclass",
            [table],
          )
        ).rows[0];
        expect(rls).toEqual({
          relrowsecurity: true,
          relforcerowsecurity: true,
          executor_owner: false,
        });
      }
      evidence.preflight.step = "passed";
    });
    auth = new AuthConnectionPool(
      Object.fromEntries(
        (["gateway", "worker"] as const).map((role) => [
          role,
          {
            host: "127.0.0.1",
            port: 55432,
            database: "mindtrace_schema_test",
            user: logins[role][0],
            password: process.env[logins[role][1]]!,
            tls: false,
          },
        ]),
      ) as ConstructorParameters<typeof AuthConnectionPool>[0],
    );
    const v1 = randomBytes(32),
      v2 = randomBytes(32);
    const repo = new PostgresSessionRepository(
      auth,
      config,
      new CredentialCipher("v1", { v1 }),
    );
    const next = new PostgresSessionRepository(
      auth,
      config,
      new CredentialCipher("v2", { v1, v2 }),
    );
    async function seed() {
      const appUserId = `cn_${randomUUID()}`,
        subject = randomUUID(),
        now = Math.floor(Date.now() / 1000);
      await admin.query(
        "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES($1,'zh-CN','Asia/Shanghai')",
        [appUserId],
      );
      owners.push(appUserId);
      await admin.query(
        "INSERT INTO mindtrace.auth_identities(identity_id,app_user_id,provider,issuer,subject) VALUES($1,$2,'cloudbase',$3,$4)",
        [randomUUID(), appUserId, config.issuer, subject],
      );
      const identity = verifiedAuthIdentitySchema.parse({
        identity: { provider: "cloudbase", issuer: config.issuer, subject },
        authenticatedAt: now - 1,
        expiresAt: now + 3600,
      });
      const mapping = identityMappingSchema.parse({
        identity: identity.identity,
        appUserId,
        createdAt: { seconds: now, nanoseconds: 0 },
      });
      const tokens = {
        accessToken: `fictional-access-${randomUUID()}`,
        refreshToken: `fictional-refresh-${randomUUID()}`,
      };
      return {
        identity,
        mapping,
        tokens,
        expiry: { seconds: now + 3600, nanoseconds: 0 },
      };
    }
    current = "fixture_setup";
    const fixture = await seed();
    const session = await repo.create(
      fixture.identity,
      fixture.mapping,
      fixture.tokens,
      fixture.expiry,
    );
    const h = Buffer.from(sessionHandleHash(session.handle), "hex"),
      bound = [h, config.environmentId, config.clientId];
    evidence.cases.find((c) => c.label === "fixture_setup")!.status = "passed";
    await check("atomic_create_read_touch_rekey", async () => {
      expect((await repo.read(session.handle))?.appUserId).toBe(
        fixture.mapping.appUserId,
      );
      await repo.touch(session.handle);
      const before = await repo.credentials(session.handle);
      expect(repo.decrypt(session.handle, before)).toEqual(fixture.tokens);
      expect(await repo.credentials(session.handle)).toEqual(before);
      await next.rotate(session.handle);
      const after = await next.credentials(session.handle);
      expect(after.keyVersion).toBe("v2");
      expect(after.generation).toBe(before.generation);
      expect(BigInt(after.envelopeVersion)).toBe(
        BigInt(before.envelopeVersion) + 1n,
      );
      expect(next.decrypt(session.handle, after)).toEqual(fixture.tokens);
    });
    await check("permissions_and_environment_fences", async () => {
      for (const p of pools.filter((p) => p !== admin)) {
        await denied(() =>
          p.query("SELECT ciphertext FROM mindtrace_auth.session_credentials"),
        );
        await denied(() =>
          p.query("UPDATE mindtrace_auth.sessions SET version=version+1"),
        );
      }
      await denied(() =>
        gateway.query("SELECT mindtrace_auth.read_envelope($1,$2,$3)", bound),
      );
      await denied(() =>
        worker.query("SELECT mindtrace_auth.read_envelope($1,'foreign',$2)", [
          h,
          config.clientId,
        ]),
      );
      await denied(() =>
        worker.query("SELECT mindtrace_auth.claim_refresh($1,$2)", [
          h,
          randomUUID(),
        ]),
      );
    });
    await check("atomic_failure_and_identity_binding", async () => {
      const count = (
        await admin.query(
          "SELECT count(*)::int AS n FROM mindtrace_auth.sessions",
        )
      ).rows[0].n;
      await denied(() =>
        worker.query(
          "SELECT mindtrace_auth.create_session_envelope($1,$2,$3,$4,'ap-shanghai',$5,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day',clock_timestamp()+interval '1 hour',$6,$7,$8,'fictional-key',$9,clock_timestamp()+interval '1 hour')",
          [
            randomBytes(32),
            fixture.mapping.appUserId,
            fixture.identity.identity.subject,
            config.environmentId,
            config.clientId,
            randomBytes(20),
            randomBytes(1),
            randomBytes(16),
            randomBytes(32),
          ],
        ),
      );
      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM mindtrace_auth.sessions",
          )
        ).rows[0].n,
      ).toBe(count);
      const other = await seed();
      await expect(
        repo.create(
          fixture.identity,
          { ...fixture.mapping, appUserId: other.mapping.appUserId },
          fixture.tokens,
          fixture.expiry,
        ),
      ).rejects.toMatchObject({ code: "REJECTED" });
      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM mindtrace_auth.sessions",
          )
        ).rows[0].n,
      ).toBe(count);
    });
    await check("expiry_and_timeout_fail_closed", async () => {
      const f = await seed(),
        s = await repo.create(f.identity, f.mapping, f.tokens, f.expiry);
      // Shift a valid interval into the past without relaxing CHECKs or sleeping.
      await admin.query(
        "UPDATE mindtrace_auth.sessions SET created_at=created_at-interval '8 days',authenticated_at=authenticated_at-interval '8 days',last_seen_at=last_seen_at-interval '8 days',absolute_expires_at=absolute_expires_at-interval '8 days',idle_expires_at=idle_expires_at-interval '8 days' WHERE handle_hash=$1",
        [Buffer.from(sessionHandleHash(s.handle), "hex")],
      );
      expect(await repo.read(s.handle)).toBeNull();
      await expect(repo.touch(s.handle)).rejects.toMatchObject({
        code: "REJECTED",
      });
      const t = await repo.create(
        f.identity,
        f.mapping,
        {
          accessToken: `fictional-${randomUUID()}`,
          refreshToken: `fictional-${randomUUID()}`,
        },
        f.expiry,
      );
      let calls = 0;
      await expect(
        new RefreshCoordinator(
          repo,
          {
            refresh: async () => {
              calls++;
              return new Promise(() => {});
            },
          },
          100,
        ).refresh(t.handle),
      ).rejects.toMatchObject({ code: "TIMEOUT" });
      expect(calls).toBe(1);
      expect(await repo.read(t.handle)).toBeNull();
    });
    await check("refresh_single_winner_logout_fence", async () => {
      let release!: () => void, entered!: () => void;
      const called = new Promise<void>((r) => {
          entered = r;
        }),
        barrier = new Promise<void>((r) => {
          release = r;
        });
      let calls = 0;
      const coordinator = new RefreshCoordinator(next, {
        async refresh() {
          calls++;
          entered();
          await barrier;
          return {
            tokens: {
              accessToken: `fictional-next-${randomUUID()}`,
              refreshToken: `fictional-next-${randomUUID()}`,
            },
            subject: fixture.identity.identity.subject,
            issuer: config.issuer,
            clientId: config.clientId,
            accessExpiresAt: fixture.expiry,
          };
        },
      });
      const first = coordinator.refresh(session.handle).then(
        () => "SUCCESS",
        (e) => e.code,
      );
      await called;
      try {
        await expect(coordinator.refresh(session.handle)).rejects.toMatchObject(
          { code: "CONFLICT" },
        );
        await repo.revoke(session.handle);
      } finally {
        release();
      }
      expect(await first).toBe("REJECTED");
      expect(calls).toBe(1);
      expect(await repo.read(session.handle)).toBeNull();
    });
    await check("real_claim_lock_wait", async () => {
      const f = await seed(),
        s = await repo.create(f.identity, f.mapping, f.tokens, f.expiry);
      const args = [
        Buffer.from(sessionHandleHash(s.handle), "hex"),
        config.environmentId,
        config.clientId,
      ];
      await race(
        "claim_vs_claim",
        worker,
        worker,
        (c) =>
          c.query("SELECT mindtrace_auth.claim_bound_refresh($1,$2,$3,$4)", [
            ...args,
            randomUUID(),
          ]),
        (c) =>
          c.query("SELECT mindtrace_auth.claim_bound_refresh($1,$2,$3,$4)", [
            ...args,
            randomUUID(),
          ]),
        "40001",
      );
      await repo.revoke(s.handle);
    });
    await check("real_delete_lock_wait", async () => {
      const f = await seed(),
        s = await repo.create(f.identity, f.mapping, f.tokens, f.expiry);
      const args = [
        Buffer.from(sessionHandleHash(s.handle), "hex"),
        config.environmentId,
        config.clientId,
      ];
      await race(
        "delete_vs_read",
        admin,
        gateway,
        (c) =>
          c.query(
            "UPDATE mindtrace.accounts SET status='deletion_requested' WHERE app_user_id=$1",
            [f.mapping.appUserId],
          ),
        (c) =>
          c.query("SELECT mindtrace_auth.read_bound_session($1,$2,$3)", args),
        "28000",
      );
      expect(await repo.read(s.handle)).toBeNull();
      await expect(
        repo.create(f.identity, f.mapping, f.tokens, f.expiry),
      ).rejects.toMatchObject({ code: "REJECTED" });
    });
    await check("successful_fake_refresh_and_revoke_all", async () => {
      const f = await seed(),
        s = await repo.create(f.identity, f.mapping, f.tokens, f.expiry);
      const sibling = await repo.create(
        f.identity,
        f.mapping,
        {
          accessToken: `fictional-${randomUUID()}`,
          refreshToken: `fictional-${randomUUID()}`,
        },
        f.expiry,
      );
      let calls = 0;
      const coordinator = new RefreshCoordinator(repo, {
        async refresh() {
          calls++;
          return {
            tokens: {
              accessToken: `fictional-${randomUUID()}`,
              refreshToken: `fictional-${randomUUID()}`,
            },
            subject: f.identity.identity.subject,
            issuer: config.issuer,
            clientId: config.clientId,
            accessExpiresAt: f.expiry,
          };
        },
      });
      const row = await coordinator.refresh(s.handle);
      expect(row.generation).toBe("1");
      expect(row.refreshState).toBe("idle");
      expect(calls).toBe(1);
      await repo.revokeAll(s.handle);
      expect(await repo.read(s.handle)).toBeNull();
      expect(await repo.read(sibling.handle)).toBeNull();
    });
    await check("commit_receipt_recovery", async () => {
      const f = await seed(),
        s = await repo.create(f.identity, f.mapping, f.tokens, f.expiry);
      // Inject uncertainty AFTER a committed completion; do not repeat HTTP.
      const injected = new PostgresSessionRepository(
        {
          call: async (role, fn, values, signal) => {
            const value = await auth!.call(role, fn, values, signal);
            if (fn === "complete_bound_refresh")
              throw new SessionStorageError("OUTCOME_UNKNOWN");
            return value;
          },
        },
        config,
        new CredentialCipher("v1", { v1 }),
      );
      let calls = 0;
      const result = await new RefreshCoordinator(injected, {
        refresh: async () => {
          calls++;
          return {
            tokens: {
              accessToken: `fictional-${randomUUID()}`,
              refreshToken: `fictional-${randomUUID()}`,
            },
            subject: f.identity.identity.subject,
            issuer: config.issuer,
            clientId: config.clientId,
            accessExpiresAt: f.expiry,
          };
        },
      }).refresh(s.handle);
      expect(result.generation).toBe("1");
      expect(result.refreshState).toBe("idle");
      expect(calls).toBe(1);
    });
    await check("cleanup", async () => {
      // Delete only owners explicitly created by this invocation, after all checks pass.
      for (const owner of owners) {
        expect(owner.startsWith("cn_")).toBe(true);
        await admin.query(
          "DELETE FROM mindtrace.accounts WHERE app_user_id=$1",
          [owner],
        );
      }
      await empty();
      evidence.cleanupConfirmed = true;
    });
    evidence.passed = true;
  } catch (error) {
    Object.assign(evidence.cases.find((c) => c.label === current)!, {
      status: "failed",
      code:
        error instanceof SessionStorageError
          ? error.code
          : classifyAuthTestSqlState(error),
    });
    throw new Error(
      `SESSION_INTEGRATION_FAILED_${current}_REVIEW_SAFE_EVIDENCE`,
    );
  } finally {
    await auth?.close().catch(() => {});
    if (lease) {
      await lease.query("SELECT pg_advisory_unlock(682104004)").catch(() => {});
      lease.release();
    }
    await Promise.all(pools.map((p) => p.end().catch(() => {})));
    writeFileSync(
      `.tmp/postgres-session-${run}.json`,
      JSON.stringify(evidence, null, 2),
    );
  }
});
