/* eslint-disable @typescript-eslint/no-require-imports -- Explicit local read-only tool. */
const profiles = require("./postgres-test-targets.cjs");
const { tables } = require("./postgres-feedback-migration.cjs");
const { allHashes } = require("./postgres-v2-bootstrap.cjs");
async function inspect(
  createClient,
  secrets,
  expectedClusterId = null,
  diagnostic = require("./postgres-v2-diagnostics.cjs").tracker(),
) {
  await diagnostic.step("payload_validation", async () => {
    if (
      !Array.isArray(secrets) ||
      secrets.length !== 6 ||
      secrets.some(
        (s) => typeof s !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(s),
      )
    )
      throw new Error("V2_INSPECTION_CREDENTIALS_REJECTED");
  });
  let c;
  const open = async (database) => {
    c = createClient({
      host: "127.0.0.1",
      port: 55433,
      database,
      user: "postgres",
      password: secrets[0],
      ssl: false,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
      query_timeout: 6000,
    });
    c.on?.("error", () => {});
    await diagnostic.step("connection_open", () => c.connect());
    await diagnostic.step("readonly_transaction_start", () =>
      c.query("BEGIN READ ONLY"),
    );
    await diagnostic.step("instance_identity", async (fields) => {
      const r = (
        await c.query(
          "SELECT current_database() AS database,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('data_directory') AS \"dataDirectory\",current_setting('server_version_num')::int AS \"versionNumber\",current_setting('server_encoding') AS \"serverEncoding\" ",
        )
      ).rows[0];
      Object.assign(
        fields,
        profiles.serverMatches(r, "feedback-v2", database === "postgres"),
        { systemIdentifierChecked: false },
      );
      profiles.verifyServer(r, "feedback-v2", database === "postgres");
      if (expectedClusterId !== null && expectedClusterId !== undefined) {
        fields.systemIdentifierChecked = true;
        const actual = (
          await c.query(
            "SELECT system_identifier::text AS id FROM pg_control_system()",
          )
        ).rows[0]?.id;
        fields.systemIdentifierMatch = actual === expectedClusterId;
        if (!fields.systemIdentifierMatch)
          throw new Error("V2_CLUSTER_BINDING_REJECTED");
      }
    });
  };
  try {
    await open("postgres");
    const exists = await diagnostic.step(
      "target_database_check",
      async () =>
        (
          await c.query(
            "SELECT EXISTS(SELECT FROM pg_database WHERE datname='mindtrace_cn_feedback_test') AS present",
          )
        ).rows[0]?.present === true,
    );
    await diagnostic.step("readonly_transaction_start", () =>
      c.query("COMMIT"),
    );
    await diagnostic.step("connection_close", () => c.end());
    c = undefined;
    const result = {
      stage: "readonly_inspection",
      databaseExists: exists,
      registrations: [],
      counts: {},
      credentialState: "not_modified",
      migrationAction: "none",
      clusterBinding: expectedClusterId ? "verified" : "prepared_not_bound",
    };
    if (!exists) return result;
    await open("mindtrace_cn_feedback_test");
    await diagnostic.step("migration_registry_check", async () => {
      const meta = (
        await c.query(
          "SELECT to_regclass('mindtrace_meta.schema_migrations') IS NOT NULL AS present",
        )
      ).rows[0]?.present;
      if (meta)
        result.registrations = (
          await c.query(
            "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
          )
        ).rows.map((r) => ({
          version: r.version,
          checksumMatches: allHashes[r.version - 1]?.[1] === r.checksum,
        }));
    });
    for (const table of [
      ...tables,
      "mindtrace_feedback.entries",
      "mindtrace_deletion.tasks",
    ]) {
      await diagnostic.step("table_count_check", async () => {
        const present = (
          await c.query("SELECT to_regclass($1) IS NOT NULL AS present", [
            table,
          ])
        ).rows[0]?.present;
        result.counts[table] = present
          ? (await c.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n
          : null;
      });
    }
    await diagnostic.step("readonly_transaction_start", () =>
      c.query("COMMIT"),
    );
    return result;
  } finally {
    if (c) {
      try {
        await diagnostic.step("connection_close", () => c.end());
      } catch (error) {
        if (
          !diagnostic.failure ||
          diagnostic.failure.failureStage === "connection_close"
        )
          throw error;
      }
    }
  }
}
module.exports = { inspect };
