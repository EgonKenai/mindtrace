/* eslint-disable @typescript-eslint/no-require-imports -- Isolated local friend-preview PostgreSQL bootstrapper. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");

const FRIEND_PREVIEW_TARGET = Object.freeze({
  host: "127.0.0.1",
  port: 55439,
  database: "mindtrace_cn_friend_preview",
  dataDirectory: "d:/mindtracelocal/postgres16-friend-preview/data",
});

const FORBIDDEN_PORTS = new Set([55432, 55433]);

const MIGRATIONS = Object.freeze([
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
  [
    "0004_entry_feedback.up.sql",
    "f7c24deba075a1051554493f59e75c967e01da9cf60d33173d281329b58f2300",
  ],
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
  [
    "0010_draft_delete_grants.up.sql",
    "8ecdf3871e9dfcc10e19caf9bf0c350e836bd1082f208679e5d5c08001fbdb8b",
  ],
]);

// Six distinct least-privilege runtime login roles required by China runtime config.
const RUNTIME_ROLES = Object.freeze([
  { key: "app", role: "mindtrace_fp_app", group: "mindtrace_app" },
  {
    key: "identity",
    role: "mindtrace_fp_identity",
    group: "mindtrace_identity",
  },
  {
    key: "authGateway",
    role: "mindtrace_fp_auth_gateway",
    group: "mindtrace_auth_gateway",
  },
  {
    key: "authWorker",
    role: "mindtrace_fp_auth_worker",
    group: "mindtrace_auth_worker",
  },
  {
    key: "deletionGateway",
    role: "mindtrace_fp_deletion_gateway",
    group: "mindtrace_auth_gateway",
  },
  {
    key: "deletionWorker",
    role: "mindtrace_fp_deletion_worker",
    group: "mindtrace_deletion_worker",
  },
]);

function emit(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function normalizePath(value) {
  return String(value ?? "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function scramVerifier(password) {
  if (!/^[\x21-\x7e]{16,128}$/.test(password)) {
    throw new Error("FP_PASSWORD_FORMAT_REJECTED");
  }
  const salt = crypto.randomBytes(16);
  const salted = crypto.pbkdf2Sync(password, salt, 4096, 32, "sha256");
  try {
    const clientKey = crypto
      .createHmac("sha256", salted)
      .update("Client Key")
      .digest();
    const storedKey = crypto
      .createHash("sha256")
      .update(clientKey)
      .digest("base64");
    const serverKey = crypto
      .createHmac("sha256", salted)
      .update("Server Key")
      .digest("base64");
    clientKey.fill(0);
    return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${storedKey}:${serverKey}`;
  } finally {
    salted.fill(0);
  }
}

function loadAndVerifyMigrations(rootDir) {
  return MIGRATIONS.map(([file, expectedHash], index) => {
    const filePath = path.join(rootDir, "db", "postgres", "migrations", file);
    const sql = fs.readFileSync(filePath, "utf8");
    const actualHash = crypto.createHash("sha256").update(sql).digest("hex");
    if (actualHash !== expectedHash) {
      throw new Error(`FP_MIGRATION_HASH_MISMATCH_${index + 1}`);
    }
    return { version: index + 1, file, hash: expectedHash, sql };
  });
}

function createTlsClient({ database, user, password, caPem }) {
  if (FORBIDDEN_PORTS.has(FRIEND_PREVIEW_TARGET.port)) {
    throw new Error("FP_FORBIDDEN_PORT");
  }
  const client = new Client({
    host: FRIEND_PREVIEW_TARGET.host,
    port: FRIEND_PREVIEW_TARGET.port,
    database,
    user,
    password,
    ssl: {
      ca: caPem,
      rejectUnauthorized: true,
    },
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000,
    query_timeout: 35000,
  });
  client.on("error", () => {});
  return client;
}

async function assertPreviewServerIdentity(client, expectedDatabase) {
  const row = (
    await client.query(
      "SELECT current_database() AS database, host(inet_server_addr()) AS host, inet_server_port() AS port, current_setting('data_directory') AS data_directory, current_setting('server_version_num')::int AS version_num, current_setting('server_encoding') AS encoding, current_setting('ssl') AS ssl_on, current_user = 'postgres' AND r.rolsuper AS is_admin FROM pg_roles r WHERE rolname = current_user",
    )
  ).rows[0];

  if (
    !row ||
    row.database !== expectedDatabase ||
    row.host !== FRIEND_PREVIEW_TARGET.host ||
    Number(row.port) !== FRIEND_PREVIEW_TARGET.port ||
    normalizePath(row.data_directory) !== FRIEND_PREVIEW_TARGET.dataDirectory ||
    Number(row.version_num) < 160000 ||
    row.encoding !== "UTF8" ||
    row.ssl_on !== "on" ||
    row.is_admin !== true
  ) {
    throw new Error("FP_SERVER_IDENTITY_REJECTED");
  }
}

async function verifyRoleLogins(passwords, caPem) {
  const checks = [];
  for (const spec of RUNTIME_ROLES) {
    const client = createTlsClient({
      database: FRIEND_PREVIEW_TARGET.database,
      user: spec.role,
      password: passwords[spec.key],
      caPem,
    });
    try {
      await client.connect();
      const row = (
        await client.query(
          "SELECT current_user = $1 AND current_database() = $2 AND pg_has_role(current_user, $3, 'USAGE') AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication) AS ok FROM pg_roles WHERE rolname = current_user",
          [spec.role, FRIEND_PREVIEW_TARGET.database, spec.group],
        )
      ).rows[0];
      if (row?.ok !== true) {
        throw new Error(`FP_ROLE_CONTRACT_FAILED_${spec.role}`);
      }
      checks.push({ role: spec.role, group: spec.group, ok: true });
    } finally {
      await client.end().catch(() => {});
    }
  }
  return checks;
}

async function runBootstrapOrVerify(packet, rootDir) {
  const mode = packet?.mode;
  if (mode !== "bootstrap" && mode !== "verify") {
    throw new Error("FP_INVALID_MODE");
  }
  const caPath = packet?.caPath;
  if (typeof caPath !== "string" || !fs.existsSync(caPath)) {
    throw new Error("FP_CA_CERT_MISSING");
  }
  const caPem = fs.readFileSync(caPath, "utf8");
  const passwords = packet?.passwords;
  if (!passwords || typeof passwords.admin !== "string") {
    throw new Error("FP_ADMIN_PASSWORD_MISSING");
  }
  for (const spec of RUNTIME_ROLES) {
    if (typeof passwords[spec.key] !== "string") {
      throw new Error(`FP_ROLE_PASSWORD_MISSING_${spec.key}`);
    }
  }

  const migrations = loadAndVerifyMigrations(rootDir);
  emit({ stage: "sources_verified", count: migrations.length });

  // Step 1: Ensure target database exists on 127.0.0.1:55439
  const adminMaintenance = createTlsClient({
    database: "postgres",
    user: "postgres",
    password: passwords.admin,
    caPem,
  });
  try {
    await adminMaintenance.connect();
    await assertPreviewServerIdentity(adminMaintenance, "postgres");
    const dbExists = (
      await adminMaintenance.query(
        "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1) AS present",
        [FRIEND_PREVIEW_TARGET.database],
      )
    ).rows[0]?.present;

    if (!dbExists) {
      if (mode === "verify") {
        throw new Error("FP_DATABASE_MISSING");
      }
      await adminMaintenance.query(
        `CREATE DATABASE ${FRIEND_PREVIEW_TARGET.database} TEMPLATE template0 ENCODING 'UTF8'`,
      );
      emit({
        stage: "database_created",
        database: FRIEND_PREVIEW_TARGET.database,
      });
    } else {
      emit({
        stage: "database_present",
        database: FRIEND_PREVIEW_TARGET.database,
      });
    }
  } finally {
    await adminMaintenance.end().catch(() => {});
  }

  // Step 2: Bootstrap base roles, apply 0001-0009, and ensure 6 runtime login roles
  const adminDb = createTlsClient({
    database: FRIEND_PREVIEW_TARGET.database,
    user: "postgres",
    password: passwords.admin,
    caPem,
  });
  try {
    await adminDb.connect();
    await assertPreviewServerIdentity(adminDb, FRIEND_PREVIEW_TARGET.database);

    const hasOwnerRole = (
      await adminDb.query(
        "SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = 'mindtrace_owner') AS present",
      )
    ).rows[0]?.present;

    if (!hasOwnerRole) {
      if (mode === "verify") {
        throw new Error("FP_BOOTSTRAP_ROLES_MISSING");
      }
      const rolesSql = fs.readFileSync(
        path.join(rootDir, "db", "postgres", "bootstrap", "roles.sql"),
        "utf8",
      );
      await adminDb.query(rolesSql);
      emit({ stage: "bootstrap_roles_applied" });
    }

    const hasMetaTable = (
      await adminDb.query(
        "SELECT to_regclass('mindtrace_meta.schema_migrations') IS NOT NULL AS present",
      )
    ).rows[0]?.present;

    let applied = [];
    if (hasMetaTable) {
      applied = (
        await adminDb.query(
          "SELECT version::int AS version, checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
        )
      ).rows;
    }

    for (let i = 0; i < applied.length; i++) {
      const expected = migrations[i];
      if (
        !expected ||
        applied[i].version !== expected.version ||
        applied[i].checksum !== expected.hash
      ) {
        throw new Error(`FP_MIGRATION_STATE_MISMATCH_${i + 1}`);
      }
    }

    const coreHash = migrations[0].hash;
    if (applied.length < migrations.length) {
      if (mode === "verify") {
        throw new Error(
          `FP_MIGRATIONS_INCOMPLETE_${applied.length}_OF_${migrations.length}`,
        );
      }
      for (let i = applied.length; i < migrations.length; i++) {
        const m = migrations[i];
        const sql = m.sql
          .replace(":'migration_sha256'", `'${m.hash}'`)
          .replace(":'core_sha256'", `'${coreHash}'`);
        await adminDb.query(sql);
        const reg = (
          await adminDb.query(
            "SELECT checksum FROM mindtrace_meta.schema_migrations WHERE version = $1",
            [m.version],
          )
        ).rows[0];
        if (reg?.checksum !== m.hash) {
          throw new Error(`FP_MIGRATION_REGISTRATION_FAILED_${m.version}`);
        }
        emit({ stage: "migration_applied", version: m.version, file: m.file });
      }
    } else {
      emit({ stage: "migrations_verified", count: migrations.length });
    }

    if (mode === "bootstrap") {
      await adminDb.query("BEGIN");
      try {
        for (const spec of RUNTIME_ROLES) {
          const exists = (
            await adminDb.query(
              "SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = $1) AS present",
              [spec.role],
            )
          ).rows[0]?.present;
          const verifier = scramVerifier(passwords[spec.key]);
          if (!exists) {
            await adminDb.query(
              `CREATE ROLE ${spec.role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}'`,
            );
          } else {
            await adminDb.query(
              `ALTER ROLE ${spec.role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}'`,
            );
          }
          await adminDb.query(`GRANT ${spec.group} TO ${spec.role}`);
        }
        await adminDb.query("COMMIT");
      } catch (err) {
        await adminDb.query("ROLLBACK").catch(() => {});
        throw err;
      }
      emit({ stage: "runtime_roles_ready", count: RUNTIME_ROLES.length });
    }
  } finally {
    await adminDb.end().catch(() => {});
  }

  // Step 3: Verify all 6 runtime login roles over TLS
  const roleChecks = await verifyRoleLogins(passwords, caPem);
  emit({
    stage: "completed",
    passed: true,
    schemaVersion: migrations.length,
    rolesVerified: roleChecks.length,
  });
}

if (require.main === module) {
  const rootDir = path.resolve(__dirname, "..");
  if (process.argv.includes("--check-sources")) {
    try {
      const migrations = loadAndVerifyMigrations(rootDir);
      emit({
        stage: "sources_verified",
        passed: true,
        count: migrations.length,
      });
    } catch (error) {
      emit({
        stage: "sources_verified",
        passed: false,
        error: error instanceof Error ? error.message : "UNKNOWN_ERROR",
      });
      process.exitCode = 1;
    }
  } else {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", async () => {
      try {
        const raw = Buffer.concat(chunks)
          .toString("utf8")
          .replace(/^\uFEFF/, "");
        const packet = JSON.parse(raw);
        await runBootstrapOrVerify(packet, rootDir);
      } catch (error) {
        emit({
          stage: "failed",
          passed: false,
          error: error instanceof Error ? error.message : "UNKNOWN_ERROR",
          sqlState:
            typeof error === "object" && error !== null && "code" in error
              ? String(error.code)
              : undefined,
        });
        process.exitCode = 1;
      }
    });
  }
}

module.exports = {
  FRIEND_PREVIEW_TARGET,
  MIGRATIONS,
  RUNTIME_ROLES,
  loadAndVerifyMigrations,
};
