/* Immutable local test profiles only. Never imported by application code. */
const legacy = Object.freeze({
  id: "legacy",
  host: "127.0.0.1",
  port: 55432,
  database: "mindtrace_schema_test",
  dataDirectory: "D:/MindTraceLocal/postgres16-test/data",
});
const feedback = Object.freeze({
  id: "feedback-v2",
  host: "127.0.0.1",
  port: 55433,
  database: "mindtrace_cn_feedback_test",
  dataDirectory: "D:/MindTraceLocal/postgres16-feedback-v2/data",
  credentialFile:
    "D:/MindTraceLocal/postgres16-feedback-v2/secrets/credentials.dpapi",
  binDirectory: "D:/MindTraceLocal/postgres16-test/pgsql/bin",
  versionNumber: 160016,
});
function target(id) {
  if (id === "legacy") return legacy;
  if (id === "feedback-v2") return feedback;
  throw new Error("UNKNOWN_LOCAL_TEST_PROFILE");
}
function verifyServer(snapshot, id, bootstrapDatabase = false) {
  if (
    !Object.values(serverMatches(snapshot, id, bootstrapDatabase)).every(
      Boolean,
    )
  )
    throw new Error("LOCAL_TEST_SERVER_MISMATCH");
  return true;
}
function serverMatches(snapshot, id, bootstrapDatabase = false) {
  const expected = target(id);
  return {
    hostMatch: snapshot?.host === expected.host,
    portMatch: snapshot?.port === expected.port,
    databaseMatch:
      snapshot?.database ===
      (bootstrapDatabase && id === "feedback-v2"
        ? "postgres"
        : expected.database),
    dataDirectoryMatch: snapshot?.dataDirectory === expected.dataDirectory,
    versionMatch: snapshot?.versionNumber === 160016,
    encodingMatch: snapshot?.serverEncoding === "UTF8",
  };
}
function plan() {
  return {
    target: feedback,
    executable: false,
    phases: [
      "verify_binaries_hashes_disk_port_and_paths",
      "authorize_new_cluster_only",
      "generate_process_secrets_and_protect_transport",
      "initdb_utf8_scram",
      "start_loopback_only",
      "verify_real_cluster_identity",
      "create_fresh_database",
      "bootstrap_nologin_roles",
      "apply_0001",
      "apply_0002",
      "apply_0003",
      "apply_0004",
      "create_and_verify_five_test_logins",
      "verify_ten_empty_tables_and_permissions",
      "run_existing_journal_trends_and_feedback_cases",
      "verify_owned_fixture_cleanup",
      "close_https_and_stop_new_cluster",
    ],
    executionTool: "scripts/run-postgres-feedback-v2.ps1",
    blockers: ["real_cluster_initialization_and_e2e_not_authorized_or_run"],
    loginNames: [
      "postgres",
      "mindtrace_cn_feedback_app_test",
      "mindtrace_cn_feedback_identity_test",
      "mindtrace_cn_feedback_gateway_test",
      "mindtrace_cn_feedback_worker_test",
      "mindtrace_cn_feedback_public_test",
    ],
    noAutomaticDown: true,
    noLegacyMutation: true,
    noLegacyCredentialReuse: true,
  };
}
const v2Logins = Object.freeze([
  "postgres",
  "mindtrace_cn_feedback_app_test",
  "mindtrace_cn_feedback_identity_test",
  "mindtrace_cn_feedback_gateway_test",
  "mindtrace_cn_feedback_worker_test",
  "mindtrace_cn_feedback_public_test",
]);
function selected(env = process.env) {
  if (!env.MINDTRACE_PG_TEST_PROFILE) {
    if (
      env.MINDTRACE_PG_V2_AUTHORIZATION ||
      env.MINDTRACE_PG_PORT === "55433" ||
      env.MINDTRACE_PG_DATABASE === feedback.database
    )
      throw new Error("V2_TARGET_ENVIRONMENT_REJECTED");
    return legacy;
  }
  if (
    env.MINDTRACE_PG_TEST_PROFILE !== "feedback-v2" ||
    env.MINDTRACE_PG_V2_AUTHORIZATION !== "LOCAL_FEEDBACK_V2_ONLY" ||
    env.MINDTRACE_PG_HOST !== feedback.host ||
    env.MINDTRACE_PG_PORT !== String(feedback.port) ||
    env.MINDTRACE_PG_DATABASE !== feedback.database
  )
    throw new Error("V2_TARGET_ENVIRONMENT_REJECTED");
  return feedback;
}
module.exports = {
  target,
  verifyServer,
  serverMatches,
  plan,
  selected,
  v2Logins,
};
