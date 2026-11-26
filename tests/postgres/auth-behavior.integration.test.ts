import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { Pool, type PoolClient } from "pg";
import { it } from "vitest";
import { classifyAuthTestSqlState as state } from "./auth-test-diagnostics";

// Fail before constructing ANY driver/pool. No dotenv, external service or migrations.
const roles = {
  admin: "postgres",
  gateway: "mindtrace_local_auth_gateway_test",
  worker: "mindtrace_local_auth_worker_test",
  app: "mindtrace_local_app_test",
  identity: "mindtrace_local_identity_test",
  public: "mindtrace_local_public_test",
} as const;
type Role = keyof typeof roles;
const passwordKeys: Record<Role, string> = {
  admin: "MINDTRACE_PG_TEST_ADMIN_PASSWORD",
  gateway: "MINDTRACE_PG_AUTH_GATEWAY_PASSWORD",
  worker: "MINDTRACE_PG_AUTH_WORKER_PASSWORD",
  app: "MINDTRACE_PG_APP_PASSWORD",
  identity: "MINDTRACE_PG_IDENTITY_PASSWORD",
  public: "MINDTRACE_PG_PUBLIC_PASSWORD",
};
if (
  process.env.MINDTRACE_PG_AUTH_TEST_AUTHORIZATION !==
    "LOCAL_AUTH_BEHAVIOR_ONLY" ||
  process.env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
  process.env.MINDTRACE_PG_PORT !== "55432" ||
  process.env.MINDTRACE_PG_DATABASE !== "mindtrace_schema_test" ||
  Object.values(passwordKeys).some((key) => !process.env[key]) ||
  ["PGSERVICE", "PGOPTIONS", "PGPASSWORD", "PGSSLMODE"].some(
    (key) => process.env[key],
  )
)
  throw new Error("LOCAL_AUTH_TEST_GATES_REQUIRED_NO_CONNECTION");

const labels = [
  "preflight",
  "session_crud_binding",
  "identity_owner_rejection",
  "expiry",
  "secret_permissions",
  "rollback",
  "deletion_revocation",
  "create_then_delete_lock",
  "delete_then_create_lock",
  "refresh_single_winner",
  "refresh_fences_uncertainty",
  "challenge_state_binding_attempts",
  "challenge_double_consumer",
  "rate_atomic_denial",
  "rolling_idle_touch",
];
type Evidence = {
  label: string;
  status: "passed" | "failed" | "not_covered";
  sqlState?: string;
};
function check(value: unknown): asserts value {
  if (!value) throw new Error("ASSERTION_FAILED");
}
async function rejected(action: () => Promise<unknown>, codes: string[]) {
  let actual = "SUCCESS";
  try {
    await action();
  } catch (error) {
    actual = state(error);
  }
  check(codes.includes(actual));
}
const hash = () => randomBytes(32);
const env = "fictional-auth-test";
const client = "fictional-client";

it("real local auth behavior and observed two-connection contention; no retries", async () => {
  const results: Evidence[] = labels.map((label) => ({
    label,
    status: "not_covered",
  }));
  const locks: string[] = [];
  const pools = new Map<Role, Pool>();
  const owners: string[] = [];
  const challengeHashes: Buffer[] = [];
  const bucketHashes: Buffer[] = [];
  let passed = false;
  let cleanupConfirmed = false;
  let current = "preflight";
  let preflightCheck = "fixed_target";
  const suiteStarted = performance.now();
  const run = randomUUID();
  // JSON contains fixed labels/statuses only, never SQL, hashes, credentials or exception text.
  mkdirSync(".tmp", { recursive: true });
  const evidencePath = `.tmp/postgres-auth-behavior-${run}.json`;
  const pool = (role: Role) => {
    let result = pools.get(role);
    if (!result) {
      result = new Pool({
        host: "127.0.0.1",
        port: 55432,
        database: "mindtrace_schema_test",
        user: roles[role],
        password: process.env[passwordKeys[role]],
        ssl: false,
        max: 2,
        connectionTimeoutMillis: 3000,
        statement_timeout: 6000,
        lock_timeout: 5000,
        query_timeout: 7000,
        application_name: "mindtrace_auth_behavior_test",
        options: "-c timezone=UTC -c search_path=pg_catalog",
      });
      result.on("error", () => {});
      pools.set(role, result);
    }
    return result;
  };
  const admin = pool("admin");
  async function test(label: string, action: () => Promise<void>) {
    current = label;
    if (performance.now() - suiteStarted > 90000)
      throw new Error("AUTH_SUITE_DEADLINE_EXCEEDED");
    await action();
    results.find((result) => result.label === label)!.status = "passed";
  }
  async function seed() {
    const user = `fictional-auth-${randomUUID()}`;
    await admin.query(
      "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES($1,'zh-CN','Asia/Shanghai')",
      [user],
    );
    owners.push(user);
    const id = randomUUID();
    await admin.query(
      "INSERT INTO mindtrace.auth_identities(identity_id,app_user_id,provider,issuer,subject) VALUES($1,$2,'cloudbase',$3,$4)",
      [id, user, `cloudbase:ap-shanghai:${env}`, randomUUID()],
    );
    return { user, id };
  }
  const createSql =
    "SELECT mindtrace_auth.create_session($1,$2,$3,$4,'ap-shanghai',$5,clock_timestamp()-interval '1 second',clock_timestamp()+interval '2 days',clock_timestamp()+interval '1 hour') AS id";
  const params = (owner: { user: string; id: string }, h: Buffer) => [
    h,
    owner.user,
    owner.id,
    env,
    client,
  ];
  async function session() {
    const owner = await seed();
    const h = hash();
    await pool("gateway").query(createSql, params(owner, h));
    return { owner, h };
  }
  const read = (h: Buffer) =>
    pool("gateway").query("SELECT * FROM mindtrace_auth.read_session($1)", [h]);
  const claim = "SELECT * FROM mindtrace_auth.claim_refresh($1,$2)";
  const store =
    "SELECT mindtrace_auth.store_credentials($1,$2,$3,$4,$5,$6,'fictional-session-key',$7,clock_timestamp()+interval '1 hour')";
  const envelope = () => [
    Buffer.from("synthetic-ciphertext-not-real-encryption"),
    randomBytes(12),
    randomBytes(16),
  ];
  async function install(h: Buffer) {
    await pool("worker").query(store, [h, null, 0, ...envelope(), hash()]);
  }
  async function challenge() {
    const h = hash(),
      p = hash();
    challengeHashes.push(h);
    await pool("gateway").query(
      "SELECT mindtrace_auth.create_challenge($1,$2,$3,$4,$5,'signin',$6,$7,$8,'fictional-challenge-key',clock_timestamp()+interval '5 minutes')",
      [h, p, hash(), env, client, ...envelope()],
    );
    return { h, p };
  }
  const advanceSql =
    "SELECT mindtrace_auth.advance_challenge($1,$2,$3,$4,$5,$6) AS v";
  async function advance(
    h: Buffer,
    p: Buffer,
    v: number,
    from: string,
    to: string,
    op: string,
  ) {
    return Number(
      (await pool("gateway").query(advanceSql, [h, p, v, from, to, op])).rows[0]
        .v,
    );
  }
  // No pg_sleep: observe actual pg_blocking_pids before releasing the first transaction.
  async function race(
    label: string,
    aRole: Role,
    bRole: Role,
    first: (a: PoolClient) => Promise<unknown>,
    second: (b: PoolClient) => Promise<unknown>,
    expected: string,
  ) {
    const a = await pool(aRole).connect();
    const b = await pool(bRole).connect();
    let pending: Promise<string> | undefined;
    try {
      await a.query("BEGIN");
      await b.query("BEGIN");
      const aPid = Number(
        (await a.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
      );
      const bPid = Number(
        (await b.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
      );
      check(aPid !== bPid);
      await first(a);
      pending = second(b).then(
        () => "SUCCESS",
        (error) => state(error),
      );
      const deadline = performance.now() + 2500;
      let observed = false;
      while (performance.now() < deadline) {
        const row = await admin.query(
          "SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked",
          [aPid, bPid],
        );
        if (row.rows[0].blocked === true) {
          observed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      check(observed);
      locks.push(label);
      await a.query("COMMIT");
      check((await pending) === expected);
      await b.query(expected === "SUCCESS" ? "COMMIT" : "ROLLBACK");
    } finally {
      await a.query("ROLLBACK").catch(() => {});
      await b.query("ROLLBACK").catch(() => {});
      if (pending) await pending;
      a.release();
      b.release();
    }
  }
  try {
    await test("preflight", async () => {
      const target = await admin.query(
        "SELECT current_database()='mindtrace_schema_test' AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=55432 AND current_setting('server_version_num')::int=160016 AND current_setting('data_directory')=$1 AND (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS ok",
        ["D:/MindTraceLocal/postgres16-test/data"],
      );
      check(target.rows[0].ok === true);
      preflightCheck = "migration_checksums";
      const versions = await admin.query(
        "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
      );
      check(versions.rows.length === 2);
      for (const [i, file] of [
        "0001_accounts_identity_journal.up.sql",
        "0002_auth_storage.up.sql",
      ].entries()) {
        check(versions.rows[i].version === i + 1);
        check(
          versions.rows[i].checksum ===
            createHash("sha256")
              .update(readFileSync(`db/postgres/migrations/${file}`))
              .digest("hex"),
        );
      }
      for (const table of [
        "mindtrace.accounts",
        "mindtrace.auth_identities",
        "mindtrace.product_consents",
        "mindtrace.ai_processing_consents",
        "mindtrace.journal_entries",
        "mindtrace_auth.sessions",
        "mindtrace_auth.session_credentials",
        "mindtrace_auth.verification_challenges",
        "mindtrace_auth.rate_limit_buckets",
      ]) {
        preflightCheck = `empty:${table}`;
        check(
          (
            await admin.query(
              `SELECT NOT EXISTS(SELECT FROM ${table}) AS empty`,
            )
          ).rows[0].empty === true,
        );
      }
      for (const role of [
        "gateway",
        "worker",
        "app",
        "identity",
        "public",
      ] as const) {
        preflightCheck = `login:${role}`;
        const row = await pool(role).query(
          "SELECT current_user AS name,rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication AS unsafe FROM pg_roles WHERE rolname=current_user",
        );
        check(row.rows[0].name === roles[role] && row.rows[0].unsafe === false);
        preflightCheck = `membership:${role}`;
        const group =
          role === "gateway"
            ? "mindtrace_auth_gateway"
            : role === "worker"
              ? "mindtrace_auth_worker"
              : role === "app"
                ? "mindtrace_app"
                : role === "identity"
                  ? "mindtrace_identity"
                  : null;
        const memberships = await admin.query(
          "SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE m.member=(SELECT oid FROM pg_roles WHERE rolname=$1)",
          [roles[role]],
        );
        check(memberships.rows.length === (group ? 1 : 0));
        if (group) check(memberships.rows[0].rolname === group);
      }
    });
    await test("session_crud_binding", async () => {
      const { h, owner } = await session();
      const result = await read(h);
      check(
        result.rows[0].app_user_id === owner.user &&
          result.rows[0].environment_id === env &&
          result.rows[0].client_id === client,
      );
      await pool("gateway").query("SELECT mindtrace_auth.revoke_session($1)", [
        h,
      ]);
      await rejected(() => read(h), ["28000"]);
      await rejected(
        () =>
          pool("gateway").query("SELECT mindtrace_auth.touch_session($1)", [h]),
        ["28000"],
      );
    });
    await test("identity_owner_rejection", async () => {
      const a = await seed(),
        b = await seed();
      await rejected(
        () =>
          pool("gateway").query(
            createSql,
            params({ user: a.user, id: b.id }, hash()),
          ),
        ["23503"],
      );
      const values = params(a, hash());
      values[3] = "forged-environment";
      await rejected(() => pool("gateway").query(createSql, values), ["23503"]);
      // client_id is NOT independently authenticated in SQL: trusted gateway boundary.
      await rejected(
        () => pool("app").query(createSql, params(a, hash())),
        ["42501"],
      );
    });
    await test("expiry", async () => {
      for (const field of ["absolute_expires_at", "idle_expires_at"]) {
        const { h } = await session();
        await admin.query(
          `UPDATE mindtrace_auth.sessions SET created_at=clock_timestamp()-interval '3 hours',authenticated_at=clock_timestamp()-interval '4 hours',last_seen_at=clock_timestamp()-interval '2 hours',idle_expires_at=clock_timestamp()-interval '1 hour',absolute_expires_at=clock_timestamp()+interval '1 hour' WHERE handle_hash=$1`,
          [h],
        );
        if (field === "absolute_expires_at")
          await admin.query(
            "UPDATE mindtrace_auth.sessions SET absolute_expires_at=clock_timestamp()-interval '30 minutes' WHERE handle_hash=$1",
            [h],
          );
        await rejected(() => read(h), ["28000"]);
        await rejected(
          () =>
            pool("gateway").query("SELECT mindtrace_auth.touch_session($1)", [
              h,
            ]),
          ["28000"],
        );
      }
    });
    await test("secret_permissions", async () => {
      const usage = await admin.query(
        "SELECT has_schema_privilege('mindtrace_auth_gateway','mindtrace','USAGE') AS gateway_core, has_type_privilege('mindtrace_auth_gateway','mindtrace.app_user_id','USAGE') AS gateway_type, has_schema_privilege('mindtrace_auth_worker','mindtrace','USAGE') AS worker_core",
      );
      check(
        usage.rows[0].gateway_core === true &&
          usage.rows[0].gateway_type === true &&
          usage.rows[0].worker_core === false,
      );
      await rejected(
        () => pool("gateway").query(claim, [hash(), randomUUID()]),
        ["42501"],
      );
      await rejected(
        () =>
          pool("worker").query(
            "SELECT * FROM mindtrace_auth.read_session($1)",
            [hash()],
          ),
        ["42501"],
      );
      for (const role of [
        "app",
        "identity",
        "public",
        "gateway",
        "worker",
      ] as const)
        for (const table of [
          "sessions",
          "session_credentials",
          "verification_challenges",
          "rate_limit_buckets",
        ]) {
          await rejected(
            () => pool(role).query(`SELECT * FROM mindtrace_auth.${table}`),
            ["42501"],
          );
          await rejected(
            () =>
              pool(role).query(
                `UPDATE mindtrace_auth.${table} SET ${table === "sessions" ? "version=version" : table === "session_credentials" ? "generation=generation" : table === "verification_challenges" ? "version=version" : "count=count"}`,
              ),
            ["42501"],
          );
        }
      const c = await pool("gateway").connect();
      try {
        await rejected(
          () => c.query("SET ROLE mindtrace_auth_executor"),
          ["42501"],
        );
      } finally {
        c.release(true);
      }
    });
    await test("rollback", async () => {
      const owner = await seed(),
        h = hash();
      const c = await pool("gateway").connect();
      try {
        await c.query("BEGIN");
        await c.query(createSql, params(owner, h));
        await c.query("ROLLBACK");
      } finally {
        c.release();
      }
      await rejected(() => read(h), ["28000"]);
    });
    await test("deletion_revocation", async () => {
      const { owner, h } = await session();
      await install(h);
      await admin.query(
        "UPDATE mindtrace.accounts SET status='deletion_requested' WHERE app_user_id=$1",
        [owner.user],
      );
      await rejected(
        () =>
          pool("gateway").query("SELECT mindtrace_auth.touch_session($1)", [h]),
        ["28000"],
      );
      await rejected(() => read(h), ["28000"]);
      await rejected(
        () => pool("gateway").query(createSql, params(owner, hash())),
        ["28000"],
      );
      check(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM mindtrace_auth.session_credentials c JOIN mindtrace_auth.sessions s USING(session_id) WHERE s.handle_hash=$1",
            [h],
          )
        ).rows[0].n === 0,
      );
    });
    await test("create_then_delete_lock", async () => {
      const owner = await seed(),
        h = hash();
      await race(
        current,
        "gateway",
        "admin",
        (a) => a.query(createSql, params(owner, h)),
        (b) =>
          b.query(
            "UPDATE mindtrace.accounts SET status='deletion_requested' WHERE app_user_id=$1",
            [owner.user],
          ),
        "SUCCESS",
      );
      await rejected(() => read(h), ["28000"]);
    });
    await test("delete_then_create_lock", async () => {
      const owner = await seed();
      await race(
        current,
        "admin",
        "gateway",
        (a) =>
          a.query(
            "UPDATE mindtrace.accounts SET status='deletion_requested' WHERE app_user_id=$1",
            [owner.user],
          ),
        (b) => b.query(createSql, params(owner, hash())),
        "28000",
      );
    });
    await test("refresh_single_winner", async () => {
      const { h } = await session();
      await install(h);
      await race(
        current,
        "worker",
        "worker",
        (a) => a.query(claim, [h, randomUUID()]),
        (b) => b.query(claim, [h, randomUUID()]),
        "40001",
      );
    });
    await test("refresh_fences_uncertainty", async () => {
      const { h } = await session();
      await install(h);
      const op = randomUUID();
      await pool("worker").query(claim, [h, op]);
      await rejected(
        () =>
          pool("worker").query(store, [
            h,
            randomUUID(),
            0,
            ...envelope(),
            hash(),
          ]),
        ["40001"],
      );
      await rejected(
        () => pool("worker").query(store, [h, op, 1, ...envelope(), hash()]),
        ["40001"],
      );
      await pool("worker").query(store, [h, op, 0, ...envelope(), hash()]);
      const next = randomUUID();
      await pool("worker").query(claim, [h, next]);
      await pool("worker").query(
        "SELECT mindtrace_auth.mark_refresh_uncertain($1,$2)",
        [h, next],
      );
      await rejected(() => read(h), ["28000"]);
      await rejected(() => pool("worker").query(claim, [h, next]), ["28000"]);
    });
    await test("challenge_state_binding_attempts", async () => {
      const { h, p } = await challenge();
      let v = 1;
      let op = randomUUID();
      await rejected(
        () => advance(h, hash(), v, "created", "sending", op),
        ["40001"],
      );
      v = await advance(h, p, v, "created", "sending", op);
      v = await advance(h, p, v, "sending", "sent", op);
      for (let i = 0; i < 5; i++) {
        op = randomUUID();
        v = await advance(h, p, v, "sent", "verifying", op);
        v = await advance(h, p, v, "verifying", "sent", op);
      }
      await rejected(
        () => advance(h, p, v, "sent", "verifying", randomUUID()),
        ["40001"],
      );
      const c = await challenge();
      op = randomUUID();
      v = await advance(c.h, c.p, 1, "created", "sending", op);
      v = await advance(c.h, c.p, v, "sending", "sent", op);
      op = randomUUID();
      v = await advance(c.h, c.p, v, "sent", "verifying", op);
      await rejected(
        () => advance(c.h, c.p, v, "verifying", "authenticating", randomUUID()),
        ["40001"],
      );
      v = await advance(c.h, c.p, v, "verifying", "authenticating", op);
      v = await advance(c.h, c.p, v, "authenticating", "consumed", op);
      await rejected(
        () => advance(c.h, c.p, v, "consumed", "sent", op),
        ["22023"],
      );
    });
    await test("challenge_double_consumer", async () => {
      const { h, p } = await challenge();
      const op = randomUUID();
      let v = await advance(h, p, 1, "created", "sending", op);
      v = await advance(h, p, v, "sending", "sent", op);
      await race(
        current,
        "gateway",
        "gateway",
        (a) =>
          a.query(advanceSql, [h, p, v, "sent", "verifying", randomUUID()]),
        (b) =>
          b.query(advanceSql, [h, p, v, "sent", "verifying", randomUUID()]),
        "40001",
      );
    });
    await test("rate_atomic_denial", async () => {
      const h = hash();
      bucketHashes.push(h);
      // A 24h fixed window minimizes rollover. Crossing it is a failure, never retried.
      const q =
        "SELECT mindtrace_auth.consume_limit($1,'global',86400,1) AS allowed";
      await race(
        current,
        "gateway",
        "gateway",
        async (a) => {
          check((await a.query(q, [h])).rows[0].allowed === true);
        },
        async (b) => {
          check((await b.query(q, [h])).rows[0].allowed === false);
        },
        "SUCCESS",
      );
      const r = await admin.query(
        "SELECT count FROM mindtrace_auth.rate_limit_buckets WHERE bucket_hmac=$1",
        [h],
      );
      check(r.rows.length === 1 && r.rows[0].count === 2);
    });
    await test("rolling_idle_touch", async () => {
      const { h } = await session();
      // Backdate a synthetic fixture rather than sleeping; prove rolling renewal.
      await admin.query(
        "UPDATE mindtrace_auth.sessions SET created_at=clock_timestamp()-interval '1 hour',authenticated_at=clock_timestamp()-interval '2 hours',last_seen_at=clock_timestamp()-interval '1 hour' WHERE handle_hash=$1",
        [h],
      );
      await pool("gateway").query("SELECT mindtrace_auth.touch_session($1)", [
        h,
      ]);
      const renewed = await admin.query(
        "SELECT idle_expires_at>created_at+interval '24 hours' AND idle_expires_at<=last_seen_at+interval '24 hours' AND idle_expires_at<=absolute_expires_at AND version=2 AS ok FROM mindtrace_auth.sessions WHERE handle_hash=$1",
        [h],
      );
      check(renewed.rows[0].ok === true);
      await admin.query(
        "UPDATE mindtrace_auth.sessions SET idle_expires_at=clock_timestamp()+interval '30 minutes',absolute_expires_at=clock_timestamp()+interval '2 hours' WHERE handle_hash=$1",
        [h],
      );
      await pool("gateway").query("SELECT mindtrace_auth.touch_session($1)", [
        h,
      ]);
      check(
        (
          await admin.query(
            "SELECT idle_expires_at=absolute_expires_at AS capped FROM mindtrace_auth.sessions WHERE handle_hash=$1",
            [h],
          )
        ).rows[0].capped === true,
      );
      const owner = await seed();
      await rejected(
        () =>
          pool("gateway").query(
            "SELECT mindtrace_auth.create_session($1,$2,$3,$4,'ap-shanghai',$5,clock_timestamp()-interval '1 second',clock_timestamp()+interval '3 days',clock_timestamp()+interval '25 hours')",
            params(owner, hash()),
          ),
        ["22023"],
      );
      await pool("gateway").query("SELECT mindtrace_auth.revoke_session($1)", [
        h,
      ]);
      await rejected(
        () =>
          pool("gateway").query("SELECT mindtrace_auth.touch_session($1)", [h]),
        ["28000"],
      );
    });
    passed = true;
  } catch (error) {
    const row = results.find((result) => result.label === current)!;
    row.status = "failed";
    row.sqlState = state(error);
    throw new Error(`AUTH_BEHAVIOR_FAILED_${current}`);
  } finally {
    try {
      if (passed) {
        for (const h of challengeHashes)
          await admin.query(
            "DELETE FROM mindtrace_auth.verification_challenges WHERE handle_hash=$1",
            [h],
          );
        for (const h of bucketHashes)
          await admin.query(
            "DELETE FROM mindtrace_auth.rate_limit_buckets WHERE bucket_hmac=$1",
            [h],
          );
        for (const user of owners)
          await admin.query(
            "DELETE FROM mindtrace.accounts WHERE app_user_id=$1",
            [user],
          );
        for (const table of [
          "mindtrace.accounts",
          "mindtrace.auth_identities",
          "mindtrace.product_consents",
          "mindtrace.ai_processing_consents",
          "mindtrace.journal_entries",
          "mindtrace_auth.sessions",
          "mindtrace_auth.session_credentials",
          "mindtrace_auth.verification_challenges",
          "mindtrace_auth.rate_limit_buckets",
        ]) {
          check(
            (
              await admin.query(
                `SELECT NOT EXISTS(SELECT FROM ${table}) AS empty`,
              )
            ).rows[0].empty === true,
          );
        }
        cleanupConfirmed = true;
      }
    } catch {
      cleanupConfirmed = false;
      passed = false;
    } finally {
      await Promise.all(
        [...pools.values()].map((p) =>
          p.end().catch(() => {
            passed = false;
          }),
        ),
      );
      writeFileSync(
        evidencePath,
        JSON.stringify(
          {
            passed,
            cleanupConfirmed,
            cases: results,
            observedLocks: locks,
            failedPreflightCheck:
              results[0].status === "failed" ? preflightCheck : null,
            notCovered: [
              "cloudbase_http",
              "cookie",
              "encryption",
              "migration_reapply_down",
              "unknown_commit_fault_injection",
              "trusted_gateway_client_binding",
            ],
          },
          null,
          2,
        ),
      );
    }
    if (!passed && results.every((result) => result.status !== "failed"))
      throw new Error("AUTH_BEHAVIOR_CLEANUP_OR_CLOSE_FAILED");
  }
});
