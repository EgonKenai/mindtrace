const stages = new Set([
  "module_load",
  "payload_validation",
  "connection_open",
  "readonly_transaction_start",
  "instance_identity",
  "target_database_check",
  "migration_registry_check",
  "table_count_check",
  "connection_close",
  "test_preflight",
  "six_logins",
  "browser_dispatch",
  "browser_result",
]);
const identityFields = [
  "hostMatch",
  "portMatch",
  "databaseMatch",
  "dataDirectoryMatch",
  "versionMatch",
  "encodingMatch",
  "systemIdentifierChecked",
  "systemIdentifierMatch",
];
function identityDetails(record) {
  return Object.fromEntries(
    identityFields
      .filter((k) => typeof record[k] === "boolean")
      .map((k) => [k, record[k]]),
  );
}
const states = new Set([
  "28P01",
  "28000",
  "08000",
  "08001",
  "08003",
  "08006",
  "08004",
  "08007",
  "08P01",
  "3D000",
  "42501",
  "42601",
  "42703",
  "42P01",
  "57014",
  "53300",
  "57P03",
  "25006",
  "25P02",
]);
const kinds = new Set([
  "module_load_failed",
  "payload_invalid",
  "authentication_failed",
  "connection_failed",
  "sql_failed",
  "identity_mismatch",
  "communication_failed",
  "tool_failed",
  "browser_failed",
  "test_preflight_failed",
  "test_login_failed",
]);
function classify(error, stage) {
  const code = states.has(error?.code) ? error.code : null;
  const kind =
    code === "28P01" || code === "28000"
      ? "authentication_failed"
      : stage === "module_load"
        ? "module_load_failed"
        : stage === "payload_validation"
          ? "payload_invalid"
          : error?.message === "LOCAL_TEST_SERVER_MISMATCH" ||
              error?.message === "V2_CLUSTER_BINDING_REJECTED"
            ? "identity_mismatch"
            : stage === "connection_open" ||
                code?.startsWith("08") ||
                [
                  "ECONNREFUSED",
                  "ETIMEDOUT",
                  "ECONNRESET",
                  "ENOTFOUND",
                ].includes(error?.code)
              ? "connection_failed"
              : code
                ? "sql_failed"
                : "tool_failed";
  return { errorCategory: kind, sqlState: code };
}
function sanitize(r) {
  const safe = identityDetails(r);
  for (const k of ["lastSuccessfulStage", "failureStage"])
    if (r[k] === null || stages.has(r[k])) safe[k] = r[k];
  if (["start", "success", "failed"].includes(r.status)) safe.status = r.status;
  if (kinds.has(r.errorCategory)) safe.errorCategory = r.errorCategory;
  if (states.has(r.sqlState)) safe.sqlState = r.sqlState;
  if (r.exitCode === 0 || r.exitCode === 1) safe.exitCode = r.exitCode;
  if (
    r.childExitCode === null ||
    (Number.isInteger(r.childExitCode) && Math.abs(r.childExitCode) <= 255)
  )
    safe.childExitCode = r.childExitCode;
  for (const k of ["childTimedOut", "childSpawnFailed"])
    if (typeof r[k] === "boolean") safe[k] = r[k];
  if (typeof r.identityPassed === "boolean")
    safe.identityPassed = r.identityPassed;
  return safe;
}
function tracker(report = () => {}) {
  let last = null,
    failure = null;
  return {
    get failure() {
      return failure;
    },
    async step(stage, action) {
      if (!stages.has(stage)) throw new Error("V2_DIAGNOSTIC_STAGE_REJECTED");
      report({ stage, status: "start", lastSuccessfulStage: last });
      const fields = {};
      try {
        const value = await action(fields);
        last = stage;
        report({
          stage,
          status: "success",
          lastSuccessfulStage: last,
          ...(stage === "instance_identity" ? { identityPassed: true } : {}),
          ...identityDetails(fields),
        });
        return value;
      } catch (error) {
        const record = {
          stage,
          status: "failed",
          lastSuccessfulStage: last,
          failureStage: stage,
          ...classify(error, stage),
          exitCode: 1,
          ...(stage === "instance_identity" ? { identityPassed: false } : {}),
          ...identityDetails(fields),
        };
        failure ??= record;
        report(record);
        throw error;
      }
    },
  };
}
module.exports = { tracker, sanitize, classify };
