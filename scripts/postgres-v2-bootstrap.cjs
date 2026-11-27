/* eslint-disable @typescript-eslint/no-require-imports -- Explicit local V2 harness. */
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const profiles = require("./postgres-test-targets.cjs");
const profile = profiles.target("feedback-v2");
const { hashes } = require("./postgres-feedback-migration.cjs");
const extendedHashes = [
  [
    "0005_account_deletion.up.sql",
    "bb04b456bb2cd7bd921fd190dbdc38f67346c02496e2d85d4c4fa271c2e8eef0",
  ],
  [
    "0006_account_export_readonly.up.sql",
    "a3cb3d7abd2f0375bd7f5ae5668a092cdd11a2a8befe90ef88f60edc55293bd9",
  ],
  [
    "0007_feedback_outcomes_and_safety_events.up.sql",
    "3b27bc55b04ae53bb5a174a5cbfe3c45f209a1302674c5ba296c1941022aa097",
  ],
  [
    "0008_long_term_insights_and_plans.up.sql",
    "643cf02adbc0fccb538eff382120d808d8cc9b1dd7669b48097238a256d71751",
  ],
  [
    "0009_reports_entitlements_feature_flags.up.sql",
    "b9d45e1894050ab41b3d8997de68c98cec50b4e4431f2625560fc44c44a6aec3",
  ],
];
const allHashes = [...hashes, ...extendedHashes];
const passwordKeys = [
  "MINDTRACE_PG_TEST_ADMIN_PASSWORD",
  "MINDTRACE_PG_APP_PASSWORD",
  "MINDTRACE_PG_IDENTITY_PASSWORD",
  "MINDTRACE_PG_AUTH_GATEWAY_PASSWORD",
  "MINDTRACE_PG_AUTH_WORKER_PASSWORD",
  "MINDTRACE_PG_PUBLIC_PASSWORD",
];
function resolveTargetVersion(targetVersion = 4) {
  if (
    targetVersion !== 4 &&
    targetVersion !== 6 &&
    targetVersion !== 7 &&
    targetVersion !== 8 &&
    targetVersion !== 9
  ) {
    throw new Error("V2_TARGET_VERSION_REJECTED");
  }
  return targetVersion;
}
function verifySources(root, { targetVersion = 4 } = {}) {
  const count = resolveTargetVersion(targetVersion);
  return allHashes.slice(0, count).map(([file, hash]) => {
    const text = fs.readFileSync(
      path.join(root, "db/postgres/migrations", file),
      "utf8",
    );
    if (crypto.createHash("sha256").update(text).digest("hex") !== hash)
      throw new Error("V2_HASH_MISMATCH");
    return text;
  });
}
function buildV2BrowserEnv(
  baseEnv,
  { targetVersion = 4, includeDeletion = false, includeExport = false } = {},
) {
  const version = resolveTargetVersion(targetVersion);
  if (includeExport && !includeDeletion) {
    throw new Error("V2_EXPORT_REQUIRES_DELETION");
  }
  if ((includeDeletion || includeExport) && version < 6) {
    throw new Error("V2_SCHEMA_VERSION_6_REQUIRED");
  }
  const env = {
    ...baseEnv,
    MINDTRACE_PG_CHINA_BROWSER_AUTHORIZATION: "LOCAL_BROWSER_ONLY",
    MINDTRACE_PG_FEEDBACK_AUTHORIZATION: "LOCAL_FEEDBACK_ONLY",
  };
  if (includeDeletion) {
    env.MINDTRACE_PG_DELETION_AUTHORIZATION = "LOCAL_DELETION_ONLY";
  } else {
    delete env.MINDTRACE_PG_DELETION_AUTHORIZATION;
  }
  if (includeExport) {
    env.MINDTRACE_PG_EXPORT_AUTHORIZATION = "LOCAL_EXPORT_ONLY";
  } else {
    delete env.MINDTRACE_PG_EXPORT_AUTHORIZATION;
  }
  return env;
}
async function bootstrap(
  createClient,
  {
    fresh,
    secrets,
    clusterId,
    root,
    report = () => {},
    resume = false,
    targetVersion = 4,
    applyPending = false,
  },
) {
  let stage = "validate",
    client,
    unknown = false;
  try {
    const versionTarget = resolveTargetVersion(targetVersion);
    if (
      applyPending &&
      (fresh ||
        (versionTarget !== 6 &&
          versionTarget !== 7 &&
          versionTarget !== 8 &&
          versionTarget !== 9))
    ) {
      throw new Error("V2_UPGRADE_MODE_REJECTED");
    }
    if (resume && (!fresh || (clusterId !== null && clusterId !== undefined)))
      throw new Error("V2_RESUME_STATE_REJECTED");
    let observedClusterId = clusterId;
    if (
      !Array.isArray(secrets) ||
      secrets.length !== 6 ||
      secrets.some(
        (s) => typeof s !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(s),
      )
    )
      throw new Error("V2_CREDENTIAL_PAYLOAD_REJECTED");
    const sql = verifySources(root, { targetVersion: versionTarget });
    const connect = async (database) => {
      const c = createClient({
        host: profile.host,
        port: profile.port,
        database,
        user: "postgres",
        password: secrets[0],
        ssl: false,
        connectionTimeoutMillis: 3000,
        statement_timeout: 30000,
        query_timeout: 35000,
      });
      client = c;
      c.on?.("error", () => {});
      await c.connect();
      const row = (
        await c.query(
          "SELECT current_database() AS database,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('data_directory') AS \"dataDirectory\",current_setting('server_version_num')::int AS \"versionNumber\",current_setting('server_encoding') AS \"serverEncoding\",current_user='postgres' AND r.rolsuper AS admin FROM pg_roles r WHERE rolname=current_user",
        )
      ).rows[0];
      profiles.verifyServer(row, "feedback-v2", database === "postgres");
      if (row.database !== database || row.admin !== true)
        throw new Error("V2_SERVER_REJECTED");
      const id = (
        await c.query(
          "SELECT system_identifier::text AS id FROM pg_control_system()",
        )
      ).rows[0]?.id;
      if (
        !/^[0-9]+$/.test(id ?? "") ||
        ((!fresh || observedClusterId != null) && id !== observedClusterId)
      )
        throw new Error("V2_CLUSTER_BINDING_REJECTED");
      observedClusterId = id;
      if (
        (
          await c.query(
            "SELECT count(*)::int AS n FROM pg_hba_file_rules WHERE error IS NOT NULL OR auth_method NOT IN ('scram-sha-256','reject')",
          )
        ).rows[0]?.n !== 0
      )
        throw new Error("V2_HBA_REJECTED");
      return { c, id };
    };
    stage = "connect";
    report({ stage });
    let bound;
    if (fresh) {
      bound = await connect("postgres");
      if (resume) {
        stage = "resume_catalog_preflight";
        report({ stage });
        const row = (
          await bound.c.query(
            "SELECT ((SELECT count(*) FROM pg_database WHERE datname NOT IN ('postgres','template0','template1')) + (SELECT count(*) FROM pg_roles WHERE rolname <> 'postgres' AND left(rolname,3) <> 'pg_') + (SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND left(nspname,3) <> 'pg_') + (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'))::int AS unexpected",
          )
        ).rows[0];
        if (row?.unexpected !== 0)
          throw new Error("V2_RESUME_CATALOG_NOT_CLEAN");
        report({ stage, passed: true });
      }
      if (
        (
          await bound.c.query(
            "SELECT EXISTS(SELECT FROM pg_database WHERE datname=$1) AS present",
            [profile.database],
          )
        ).rows[0].present
      )
        throw new Error("V2_DATABASE_EXISTS");
      stage = "create_database";
      report({ stage });
      unknown = true;
      await bound.c.query(
        "CREATE DATABASE mindtrace_cn_feedback_test TEMPLATE template0 ENCODING 'UTF8'",
      );
      unknown = false;
      report({ stage, passed: true });
      await bound.c.end();
      client = undefined;
    }
    bound = await connect(profile.database);
    if (fresh) {
      stage = "bootstrap_roles";
      report({ stage });
      unknown = true;
      await bound.c.query(
        fs.readFileSync(
          path.join(root, "db/postgres/bootstrap/roles.sql"),
          "utf8",
        ),
      );
      unknown = false;
      report({ stage, passed: true });
      for (let i = 0; i < versionTarget; i++) {
        stage = `migration_${i + 1}`;
        report({ stage, attempts: 1 });
        unknown = true;
        await bound.c.query(
          sql[i]
            .replace(":'migration_sha256'", `'${allHashes[i][1]}'`)
            .replace(":'core_sha256'", `'${allHashes[0][1]}'`),
        );
        const row = (
          await bound.c.query(
            "SELECT checksum FROM mindtrace_meta.schema_migrations WHERE version=$1",
            [i + 1],
          )
        ).rows[0];
        if (row?.checksum !== allHashes[i][1])
          throw new Error("V2_REGISTRATION_REJECTED");
        unknown = false;
        report({ stage, passed: true, registered: true });
      }
      stage = "create_logins";
      report({ stage });
      const { scramVerifier } =
        await import("./initialize-postgres-test-passwords.mjs");
      const groups = [
        "mindtrace_app",
        "mindtrace_identity",
        "mindtrace_auth_gateway",
        "mindtrace_auth_worker",
        null,
      ];
      unknown = true;
      await bound.c.query("BEGIN");
      for (let i = 1; i < 6; i++) {
        const role = profiles.v2Logins[i];
        await bound.c.query(
          `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${scramVerifier(secrets[i])}'`,
        );
        if (groups[i - 1])
          await bound.c.query(`GRANT ${groups[i - 1]} TO ${role}`);
      }
      unknown = true;
      await bound.c.query("COMMIT");
      unknown = false;
    } else if (applyPending) {
      stage = "upgrade_preflight";
      report({ stage });
      const existing = (
        await bound.c.query(
          "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
        )
      ).rows;
      if (
        existing.length < 4 ||
        existing.length > versionTarget ||
        existing.some(
          (v, i) => v.version !== i + 1 || v.checksum !== allHashes[i][1],
        )
      )
        throw new Error("V2_REGISTRATION_REJECTED");
      const existingTables = require("./postgres-feedback-migration.cjs")
        .tables.concat("mindtrace_feedback.entries")
        .concat(existing.length >= 5 ? ["mindtrace_deletion.tasks"] : [])
        .concat(
          existing.length >= 7
            ? [
                "mindtrace_feedback.suggestion_outcomes",
                "mindtrace_feedback.safety_events",
              ]
            : [],
        )
        .concat(
          existing.length >= 8
            ? [
                "mindtrace.action_plans",
                "mindtrace.plan_actions",
                "mindtrace.plan_suggestions",
                "mindtrace.long_term_insights",
              ]
            : [],
        )
        .concat(
          existing.length >= 9
            ? [
                "mindtrace.feature_flags",
                "mindtrace.entitlements",
                "mindtrace.monthly_reports",
              ]
            : [],
        );
      for (const table of existingTables)
        if (
          (await bound.c.query(`SELECT count(*)::int AS n FROM ${table}`))
            .rows[0]?.n !== 0
        )
          throw new Error("V2_TABLE_NOT_EMPTY");
      for (let i = existing.length; i < versionTarget; i++) {
        stage = `migration_${i + 1}`;
        report({ stage, attempts: 1 });
        unknown = true;
        await bound.c.query(
          sql[i].replace(":'migration_sha256'", `'${allHashes[i][1]}'`),
        );
        const row = (
          await bound.c.query(
            "SELECT checksum FROM mindtrace_meta.schema_migrations WHERE version=$1",
            [i + 1],
          )
        ).rows[0];
        if (row?.checksum !== allHashes[i][1])
          throw new Error("V2_REGISTRATION_REJECTED");
        unknown = false;
        report({ stage, passed: true, registered: true });
      }
    }
    stage = "validate_versions";
    report({ stage });
    const versions = (
      await bound.c.query(
        "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
      )
    ).rows;
    if (
      versions.length !== versionTarget ||
      versions.some(
        (v, i) => v.version !== i + 1 || v.checksum !== allHashes[i][1],
      )
    )
      throw new Error("V2_REGISTRATION_REJECTED");
    const tables = require("./postgres-feedback-migration.cjs")
      .tables.concat("mindtrace_feedback.entries")
      .concat(versionTarget >= 6 ? ["mindtrace_deletion.tasks"] : [])
      .concat(
        versionTarget >= 7
          ? [
              "mindtrace_feedback.suggestion_outcomes",
              "mindtrace_feedback.safety_events",
            ]
          : [],
      )
      .concat(
        versionTarget >= 8
          ? [
              "mindtrace.action_plans",
              "mindtrace.plan_actions",
              "mindtrace.plan_suggestions",
              "mindtrace.long_term_insights",
            ]
          : [],
      )
      .concat(
        versionTarget >= 9
          ? [
              "mindtrace.feature_flags",
              "mindtrace.entitlements",
              "mindtrace.monthly_reports",
            ]
          : [],
      );
    for (const table of tables)
      if (
        (await bound.c.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]
          ?.n !== 0
      )
        throw new Error("V2_TABLE_NOT_EMPTY");
    return {
      clusterId: bound.id,
      stage: "bootstrap_verified",
      schemaVersion: versionTarget,
    };
  } catch {
    report({
      stage,
      passed: false,
      failure: unknown ? "V2_DATABASE_OUTCOME_UNKNOWN" : "V2_BOOTSTRAP_FAILED",
      retryAllowed: false,
    });
    throw new Error("V2_BOOTSTRAP_FAILED");
  } finally {
    if (client) await client.end().catch(() => {});
  }
}
module.exports = {
  bootstrap,
  buildV2BrowserEnv,
  extendedHashes,
  allHashes,
  passwordKeys,
  verifySources,
};
if (require.main === module) {
  const { safeEnvironment } = require("./china-browser-build.cjs");
  const root = path.resolve(__dirname, "..");
  if (process.argv[2] === "--check-sources") {
    try {
      const targetVersion = process.argv.includes("--target-version=9")
        ? 9
        : process.argv.includes("--target-version=8")
          ? 8
          : process.argv.includes("--target-version=7")
            ? 7
            : process.argv.includes("--target-version=6")
              ? 6
              : 4;
      verifySources(root, { targetVersion });
      process.stdout.write("V2_SOURCES_VERIFIED\n");
    } catch {
      process.exitCode = 1;
    }
    return;
  }
  if (process.cwd() !== root || process.argv[2] !== "--v2-authorized")
    throw new Error("V2_ENTRY_REQUIRED");
  const safe = safeEnvironment();
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, safe);
  process.env.MINDTRACE_PG_TEST_PROFILE = "feedback-v2";
  process.env.MINDTRACE_PG_V2_AUTHORIZATION = "LOCAL_FEEDBACK_V2_ONLY";
  process.env.MINDTRACE_PG_HOST = profile.host;
  process.env.MINDTRACE_PG_PORT = String(profile.port);
  process.env.MINDTRACE_PG_DATABASE = profile.database;
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    text += chunk;
    if (text.length > 8192) process.exit(1);
  });
  process.stdin.on(
    "end",
    () =>
      void (async () => {
        let packet;
        let journal;
        let diagnostic;
        let executionStage = "payload_validation";
        const report = (r) => {
          if (journal) journal(r);
          process.stdout.write(JSON.stringify(r) + "\n");
        };
        try {
          packet = JSON.parse(text);
          text = "";
          journal = require("./postgres-v2-evidence.cjs").journal(
            root,
            packet.evidenceDirectory,
            packet.mode,
          );
          report({ stage: "node_started" });
          diagnostic = require("./postgres-v2-diagnostics.cjs").tracker(report);
          const { Client, inspect } = await diagnostic.step(
            "module_load",
            async () => ({
              ...require("pg"),
              inspect: require("./postgres-v2-inspect.cjs").inspect,
            }),
          );
          if (packet.mode === "inspect") {
            report(
              await inspect(
                (c) => new Client(c),
                packet.secrets,
                packet.clusterId,
                diagnostic,
              ),
            );
            return;
          }
          executionStage = "test_preflight";
          const targetVersion = packet.targetVersion ?? 4;
          const applyPending = packet.applyPending === true;
          if (
            packet.mode === "upgrade" &&
            (packet.fresh ||
              !applyPending ||
              (targetVersion !== 6 &&
                targetVersion !== 7 &&
                targetVersion !== 8 &&
                targetVersion !== 9))
          ) {
            throw new Error("V2_UPGRADE_MODE_REJECTED");
          }
          const result = await bootstrap((c) => new Client(c), {
            ...packet,
            targetVersion,
            applyPending,
            root,
            report,
          });
          if (packet.mode === "bootstrap" || packet.mode === "upgrade") {
            report(result);
            return;
          }
          if (packet.mode !== "test" || packet.fresh)
            throw new Error("V2_TEST_REUSE_ONLY");
          passwordKeys.forEach((k, i) => {
            process.env[k] = packet.secrets[i];
          });
          process.env.MINDTRACE_PG_AUTH_TEST_AUTHORIZATION =
            "LOCAL_AUTH_BEHAVIOR_ONLY";
          const { verifyLocalAuthLogins } =
            await import("./postgres-auth-login-check.mjs");
          executionStage = "six_logins";
          const logins = await verifyLocalAuthLogins(process.env);
          report({
            stage: "six_logins",
            passed: logins.passed,
            rows: logins.rows,
          });
          if (!logins.passed) throw new Error("V2_LOGIN_FAILED");
          if (packet.verify0007 === true) {
            if (
              targetVersion !== 7 ||
              packet.includeDeletion === true ||
              packet.includeExport === true
            ) {
              throw new Error("V2_VERIFY_0007_REJECTED");
            }
            executionStage = "verify_0007";
            const {
              verifyP2aFeedback0007,
            } = require("./postgres-v2-verify-0007.cjs");
            await verifyP2aFeedback0007({
              createClient: (c) => new Client(c),
              secrets: packet.secrets,
              profile,
              report,
            });
            report({ stage: "suite", passed: true });
            return;
          }
          if (packet.verify0008 === true) {
            if (
              targetVersion !== 8 ||
              packet.includeDeletion === true ||
              packet.includeExport === true
            ) {
              throw new Error("V2_VERIFY_0008_REJECTED");
            }
            executionStage = "verify_0008";
            const {
              verifyP2bLongTermPlans0008,
            } = require("./postgres-v2-verify-0008.cjs");
            await verifyP2bLongTermPlans0008({
              createClient: (c) => new Client(c),
              secrets: packet.secrets,
              profile,
              report,
            });
            report({ stage: "suite", passed: true });
            return;
          }
          if (packet.verify0009 === true) {
            if (
              targetVersion !== 9 ||
              packet.includeDeletion === true ||
              packet.includeExport === true
            ) {
              throw new Error("V2_VERIFY_0009_REJECTED");
            }
            executionStage = "verify_0009";
            const {
              verifyP2cReportsBilling0009,
            } = require("./postgres-v2-verify-0009.cjs");
            await verifyP2cReportsBilling0009({
              createClient: (c) => new Client(c),
              secrets: packet.secrets,
              profile,
              report,
            });
            report({ stage: "suite", passed: true });
            return;
          }
          const browserEnv = buildV2BrowserEnv(process.env, {
            targetVersion,
            includeDeletion: packet.includeDeletion === true,
            includeExport: packet.includeExport === true,
          });
          const { spawnSync } = require("node:child_process");
          executionStage = "browser_dispatch";
          browserEnv.MINDTRACE_PG_PARENT_RUN = path
            .basename(packet.evidenceDirectory)
            .replace(/^postgres-v2-/, "");
          if (!/^[a-f0-9]{32}$/.test(browserEnv.MINDTRACE_PG_PARENT_RUN))
            throw new Error("PARENT_RUN_REJECTED");
          report({ stage: "browser_started" });
          const child = spawnSync(
            process.execPath,
            [path.join(__dirname, "run-china-browser.cjs")],
            {
              cwd: root,
              env: browserEnv,
              stdio: "inherit",
              windowsHide: true,
              timeout: 600000,
            },
          );
          executionStage = "browser_result";
          report({
            stage: executionStage,
            passed: child.status === 0,
            exitCode: child.status === 0 ? 0 : 1,
            childExitCode: Number.isInteger(child.status) ? child.status : null,
            childTimedOut: child.error?.code === "ETIMEDOUT",
            childSpawnFailed: !!child.error,
          });
          if (child.status !== 0) throw new Error("V2_BROWSER_FAILED");
          report({ stage: "suite", passed: true });
        } catch {
          report({
            stage: "entry",
            passed: false,
            failure: "V2_ENTRY_FAILED",
            ...(diagnostic?.failure ?? {
              status: "failed",
              failureStage: executionStage,
              errorCategory:
                executionStage === "browser_result" ||
                executionStage === "browser_dispatch"
                  ? "browser_failed"
                  : executionStage === "six_logins"
                    ? "test_login_failed"
                    : executionStage === "test_preflight"
                      ? "test_preflight_failed"
                      : "communication_failed",
            }),
            exitCode: 1,
          });
          process.exitCode = 1;
        } finally {
          passwordKeys.forEach((k) => delete process.env[k]);
          text = "";
          packet = undefined;
          delete process.env.MINDTRACE_PG_PARENT_RUN;
        }
      })(),
  );
}
