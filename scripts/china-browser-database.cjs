/* eslint-disable @typescript-eslint/no-require-imports -- Closed Node test harness uses CommonJS. */
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const { Pool } = require("pg");
module.exports = async (root, load, stage, run, passwordKeys) => {
  const profiles = require("./postgres-test-targets.cjs"),
    target = profiles.selected(process.env);
  if (
    process.env.MINDTRACE_PG_CHINA_BROWSER_AUTHORIZATION !==
      "LOCAL_BROWSER_ONLY" ||
    passwordKeys.some((k) => !process.env[k])
  )
    throw new Error("LOCAL_DATABASE_GATE_REQUIRED");
  const base = {
    host: "127.0.0.1",
    port: target.port,
    database: target.database,
    tls: false,
  };
  const roles = [
    ["postgres", null],
    ["mindtrace_local_app_test", "mindtrace_app"],
    ["mindtrace_local_identity_test", "mindtrace_identity"],
    ["mindtrace_local_auth_gateway_test", "mindtrace_auth_gateway"],
    ["mindtrace_local_auth_worker_test", "mindtrace_auth_worker"],
    ["mindtrace_local_public_test", null],
  ];
  if (target.id === "feedback-v2")
    roles.forEach((r, i) => {
      r[0] = profiles.v2Logins[i];
    });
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
  ];
  const migrations = [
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
  ];
  const feedbackMode =
    process.env.MINDTRACE_PG_FEEDBACK_AUTHORIZATION === "LOCAL_FEEDBACK_ONLY";
  const deletionMode =
    process.env.MINDTRACE_PG_DELETION_AUTHORIZATION === "LOCAL_DELETION_ONLY";
  const exportMode =
    process.env.MINDTRACE_PG_EXPORT_AUTHORIZATION === "LOCAL_EXPORT_ONLY";
  if (deletionMode && !feedbackMode) {
    throw new Error("DELETION_REQUIRES_FEEDBACK_MODE");
  }
  if (exportMode && !deletionMode) {
    throw new Error("EXPORT_REQUIRES_DELETION_MODE");
  }
  if (feedbackMode) {
    migrations.push([
      "0004_entry_feedback.up.sql",
      require("./postgres-feedback-migration.cjs").hashes[3][1],
    ]);
    tables.push("mindtrace_feedback.entries");
  }
  if (deletionMode) {
    const deletionSqlHash = crypto
      .createHash("sha256")
      .update(
        fs.readFileSync(
          path.join(
            root,
            "db/postgres/migrations/0005_account_deletion.up.sql",
          ),
        ),
      )
      .digest("hex");
    migrations.push(["0005_account_deletion.up.sql", deletionSqlHash]);
    tables.push("mindtrace_deletion.tasks");
  }
  if (exportMode) {
    const exportSqlHash = crypto
      .createHash("sha256")
      .update(
        fs.readFileSync(
          path.join(
            root,
            "db/postgres/migrations/0006_account_export_readonly.up.sql",
          ),
        ),
      )
      .digest("hex");
    migrations.push(["0006_account_export_readonly.up.sql", exportSqlHash]);
  }
  const pools = [];
  let auth, lease;
  const core = [];
  const owners = new Set(),
    challenges = new Set(),
    buckets = new Set();
  const pool = (i) => {
    const p = new Pool({
      ...base,
      user: roles[i][0],
      password: process.env[passwordKeys[i]],
      ssl: false,
      max: 3,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
      query_timeout: 6000,
      options: "-c timezone=UTC -c search_path=pg_catalog",
    });
    p.on("error", () => {});
    pools.push(p);
    return p;
  };
  const admin = pool(0);
  async function close() {
    if (auth) await auth.close();
    await Promise.all(core.map((p) => p.close()));
    if (lease) {
      await lease.query("SELECT pg_advisory_unlock(682104004)").catch(() => {});
      lease.release();
      lease = undefined;
    }
    await Promise.all(pools.map((p) => p.end()));
  }
  try {
    lease = await admin.connect();
    assert.equal(
      (await lease.query("SELECT pg_try_advisory_lock(682104004) AS ok"))
        .rows[0].ok,
      true,
    );
    assert.equal(
      (
        await admin.query(
          "SELECT current_database()=$1 AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=$2 AND current_setting('server_version_num')::int=160016 AND current_setting('data_directory')=$3 AS ok",
          [target.database, target.port, target.dataDirectory],
        )
      ).rows[0].ok,
      true,
    );
    for (const table of tables)
      assert.equal(
        (await admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]
          .n,
        0,
      );
    const versions = (
      await admin.query(
        "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
      )
    ).rows;
    assert.equal(versions.length, migrations.length);
    for (let i = 0; i < migrations.length; i++) {
      const [file, hash] = migrations[i];
      assert.equal(
        crypto
          .createHash("sha256")
          .update(
            fs.readFileSync(path.join(root, "db/postgres/migrations", file)),
          )
          .digest("hex"),
        hash,
      );
      assert.deepEqual(versions[i], { version: i + 1, checksum: hash });
    }
    for (let i = 0; i < roles.length; i++) {
      const p = i === 0 ? admin : pool(i);
      const r = (
        await p.query(
          "SELECT current_user AS name,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,coalesce((SELECT array_agg(r.rolname::text ORDER BY r.rolname) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE m.member=p.oid),ARRAY[]::text[]) AS groups FROM pg_roles p WHERE rolname=current_user",
        )
      ).rows[0];
      assert.equal(r.name, roles[i][0]);
      if (i === 0) assert.equal(r.rolsuper, true);
      else {
        assert.deepEqual(
          [
            r.rolsuper,
            r.rolbypassrls,
            r.rolcreatedb,
            r.rolcreaterole,
            r.rolreplication,
          ],
          [false, false, false, false, false],
        );
        assert.deepEqual(r.groups, roles[i][1] ? [roles[i][1]] : []);
      }
    }
    const src = (file) => load(path.join(stage, "src", file));
    const { AuthConnectionPool } = src("server/auth/storage/pool.ts");
    auth = new AuthConnectionPool({
      gateway: {
        ...base,
        user: roles[3][0],
        password: process.env[passwordKeys[3]],
      },
      worker: {
        ...base,
        user: roles[4][0],
        password: process.env[passwordKeys[4]],
      },
    });
    const sql = {
      call: async (role, fn, values, signal) => {
        if (fn === "create_challenge")
          challenges.add(values[0].toString("hex"));
        if (fn === "consume_limit") buckets.add(values[0].toString("hex"));
        return auth.call(role, fn, values, signal);
      },
    };
    const { createPostgresPool } = src("server/data/postgres/connection.ts"),
      { validatePostgresConfig } = src("server/data/postgres/config.ts");
    const corePool = (role, i) => {
      const p = createPostgresPool(
        validatePostgresConfig({
          ...base,
          role,
          user: roles[i][0],
          password: process.env[passwordKeys[i]],
        }),
        () => {},
      );
      core.push(p);
      return p;
    };
    const accounts = new (src(
      "server/data/postgres/account-repository.ts",
    ).PostgresAccountRepository)(corePool("application", 1));
    const identities = new (src(
      "server/data/postgres/identity-repository.ts",
    ).PostgresIdentityRepository)(corePool("identity", 2));
    const journals = new (src(
      "server/data/postgres/journal-repository.ts",
    ).PostgresJournalRepository)(corePool("application", 1));
    const feedbackRepository = feedbackMode
      ? new (src(
          "server/data/postgres/feedback-repository.ts",
        ).PostgresFeedbackRepository)(corePool("application", 1))
      : null;
    const deletionGateway = deletionMode
      ? new (src(
          "server/deletion/postgres-deletion-repository.ts",
        ).PostgresAccountDeletionGatewayRepository)(pools[3])
      : null;
    const exportService = exportMode
      ? new (src("server/export/china-export-service.ts").ChinaExportService)({
          repository: new (src(
            "server/export/postgres-export-repository.ts",
          ).PostgresExportRepository)(corePool("application", 1)),
        })
      : null;
    const journalIds = new Set();
    let journalUnavailable = false;
    const journalRepository = {};
    for (const method of [
      "create",
      "get",
      "list",
      "update",
      "delete",
      "listTrendRecords",
      "listSummaryRecords",
    ]) {
      journalRepository[method] = async (...args) => {
        if (journalUnavailable)
          throw new Error("FICTIONAL_DATABASE_UNAVAILABLE");
        const value = await journals[method](...args);
        if (method === "create") journalIds.add(value.id);
        return value;
      };
    }
    return {
      ...(feedbackMode
        ? {
            createFeedback: (flow) => {
              let calls = 0,
                fail = false;
              const provider = {
                providerType: "mock-qwen",
                generateFeedback: async () => {
                  calls++;
                  if (fail) throw new Error("FICTIONAL_PROVIDER_FAILURE");
                  return {
                    reflection: "这条记录可能反映了今天的状态变化。",
                    suggestions: ["如果愿意，可以考虑做一次短暂休息。"],
                  };
                },
              };
              const Service = src(
                "server/journal/china-feedback.ts",
              ).ChinaFeedbackService;
              return {
                service: new Service(
                  journalRepository,
                  feedbackRepository,
                  provider,
                  (h) => flow.service.authorize(h, true),
                  {
                    source: "mock-qwen",
                    modelVersion: "mock-v1",
                    promptVersion: "1",
                    safetyPolicyVersion: "1",
                  },
                ),
                calls: () => calls,
                fail: (v) => {
                  fail = v;
                },
              };
            },
            feedbackRepository,
            feedbackIntegration: async (scope, id) => {
              assert.ok(owners.has(scope.appUserId) && journalIds.has(id));
              return require("./china-feedback-database-tests.cjs")({
                admin,
                pool,
                scope,
                id,
                repository: feedbackRepository,
                journals,
                accounts,
                assert,
                exportMode,
                roleNames: roles.map((r) => r[0]),
                record: (value) =>
                  fs.writeFileSync(
                    path.join(
                      root,
                      ".tmp",
                      `china-feedback-database-${run}.json`,
                    ),
                    JSON.stringify(value),
                  ),
              });
            },
          }
        : {}),
      journal: { repository: journalRepository, accounts },
      ...(deletionGateway ? { deletion: { gateway: deletionGateway } } : {}),
      ...(exportService ? { export: { service: exportService } } : {}),
      journalFailure: (enabled) => {
        journalUnavailable = enabled;
      },
      expireOwnedSession: async (snapshot) => {
        assert.ok(owners.has(snapshot.appUserId));
        // Owned fixture only: preserve relative CHECKs while putting its entire lifetime in the past.
        const changed = await admin.query(
          "UPDATE mindtrace_auth.sessions SET authenticated_at=authenticated_at-interval '8 days',created_at=created_at-interval '8 days',absolute_expires_at=absolute_expires_at-interval '8 days',idle_expires_at=idle_expires_at-interval '8 days',last_seen_at=last_seen_at-interval '8 days' WHERE session_id=$1 AND app_user_id=$2 AND revoked_at IS NULL RETURNING session_id",
          [snapshot.sessionId, snapshot.appUserId],
        );
        assert.equal(changed.rowCount, 1);
      },
      preciseJournal: async (scope, id) => {
        assert.ok(owners.has(scope.appUserId) && journalIds.has(id));
        const entry = await journals.get(scope, id);
        assert.ok(entry);
        return journals.update(scope, id, {
          occurredAt: { ...entry.occurredAt, nanoseconds: 987654321 },
          localDate: entry.localDate,
          timeZone: entry.timeZone,
        });
      },
      options: {
        sql,
        accounts,
        identities: {
          provisionChina: async (identity, defaults) => {
            assert.ok(identity.subject.startsWith(`fictional-browser-${run}-`));
            const mapping = await identities.provisionChina(identity, defaults);
            owners.add(mapping.appUserId);
            return mapping;
          },
        },
        recordConsent: accounts.recordConsent.bind(accounts),
      },
      close,
      deleteOwner: async (owner) => {
        assert.ok(owners.has(owner));
        await admin.query(
          "UPDATE mindtrace.accounts SET status='deletion_requested' WHERE app_user_id=$1",
          [owner],
        );
      },
      failedAttempts: async (challenge) => {
        const hash = crypto
          .createHash("sha256")
          .update(Buffer.from(challenge, "base64url"))
          .digest();
        return (
          await admin.query(
            "SELECT failed_attempts FROM mindtrace_auth.verification_challenges WHERE handle_hash=$1",
            [hash],
          )
        ).rows[0]?.failed_attempts;
      },
      cleanup: async () => {
        // Prove all remaining rows belong to this invocation before destructive cleanup.
        if (feedbackMode)
          for (const row of (
            await admin.query(
              "SELECT app_user_id FROM mindtrace_feedback.entries",
            )
          ).rows)
            assert.ok(owners.has(row.app_user_id));
        if (deletionMode) {
          for (const row of (
            await admin.query(
              "SELECT app_user_id FROM mindtrace_deletion.tasks",
            )
          ).rows)
            assert.ok(row.app_user_id && owners.has(row.app_user_id));
        }
        for (const table of tables.slice(0, 6)) {
          if (table === "mindtrace.journal_entries") {
            assert.equal(
              (await admin.query(`SELECT count(*)::int AS n FROM ${table}`))
                .rows[0].n,
              0,
            );
            continue;
          }
          for (const row of (
            await admin.query(`SELECT app_user_id FROM ${table}`)
          ).rows)
            assert.ok(owners.has(row.app_user_id));
        }
        for (const row of (
          await admin.query(
            "SELECT handle_hash FROM mindtrace_auth.verification_challenges",
          )
        ).rows)
          assert.ok(challenges.has(row.handle_hash.toString("hex")));
        for (const row of (
          await admin.query(
            "SELECT bucket_hmac FROM mindtrace_auth.rate_limit_buckets",
          )
        ).rows)
          assert.ok(buckets.has(row.bucket_hmac.toString("hex")));
        if (deletionMode) {
          for (const owner of owners)
            await admin.query(
              "DELETE FROM mindtrace_deletion.tasks WHERE app_user_id=$1",
              [owner],
            );
        }
        for (const owner of owners)
          await admin.query(
            "DELETE FROM mindtrace.accounts WHERE app_user_id=$1",
            [owner],
          );
        for (const h of challenges)
          await admin.query(
            "DELETE FROM mindtrace_auth.verification_challenges WHERE handle_hash=$1",
            [Buffer.from(h, "hex")],
          );
        for (const h of buckets)
          await admin.query(
            "DELETE FROM mindtrace_auth.rate_limit_buckets WHERE bucket_hmac=$1",
            [Buffer.from(h, "hex")],
          );
        for (const table of tables)
          assert.equal(
            (await admin.query(`SELECT count(*)::int AS n FROM ${table}`))
              .rows[0].n,
            0,
          );
      },
    };
  } catch {
    await close();
    throw new Error("BROWSER_DATABASE_PREFLIGHT_FAILED");
  }
};
