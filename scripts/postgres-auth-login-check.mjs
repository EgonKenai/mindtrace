import { Client } from "pg";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import profiles from "./postgres-test-targets.cjs";

export const loginChecks = Object.freeze([
  ["postgres", "MINDTRACE_PG_TEST_ADMIN_PASSWORD"],
  ["mindtrace_local_app_test", "MINDTRACE_PG_APP_PASSWORD"],
  ["mindtrace_local_identity_test", "MINDTRACE_PG_IDENTITY_PASSWORD"],
  ["mindtrace_local_auth_gateway_test", "MINDTRACE_PG_AUTH_GATEWAY_PASSWORD"],
  ["mindtrace_local_auth_worker_test", "MINDTRACE_PG_AUTH_WORKER_PASSWORD"],
  ["mindtrace_local_public_test", "MINDTRACE_PG_PUBLIC_PASSWORD"],
]);
const codes = new Set([
  "28P01",
  "28000",
  "42501",
  "53300",
  "57P03",
  "57014",
  "08001",
  "08006",
]);
export const remainingResetRoles = Object.freeze(
  loginChecks.slice(2).map(([role]) => role),
);
export async function diagnoseRemainingLogins(
  env,
  createClient = (config) => new Client(config),
) {
  return verifySelectedLogins(env, createClient, false, "diagnose");
}
export async function diagnoseAllTestLogins(
  env,
  createClient = (config) => new Client(config),
) {
  return verifySelectedLogins(env, createClient, false, "diagnose-all");
}
export async function verifyRemainingLogin(
  env,
  role,
  createClient = (config) => new Client(config),
) {
  if (
    !remainingResetRoles.includes(role) ||
    env.MINDTRACE_PG_REMAINING_RESET_AUTHORIZATION !==
      "RESET_REMAINING_LOCAL_ONLY"
  )
    return {
      passed: false,
      rows: [],
      failure: "REMAINING_RESET_SCOPE_REJECTED",
    };
  return verifySelectedLogins(env, createClient, false, role);
}
export async function verifyLocalAuthLogins(
  env,
  createClient = (config) => new Client(config),
) {
  return verifySelectedLogins(env, createClient, false);
}
export async function verifyLocalAppLogin(
  env,
  createClient = (config) => new Client(config),
) {
  return verifySelectedLogins(env, createClient, true);
}
async function verifySelectedLogins(env, createClient, appOnly, mode) {
  let target;
  try {
    target = profiles.selected(env);
  } catch {
    return {
      passed: false,
      rows: [],
      failure: "LOCAL_LOGIN_GATES_REQUIRED_NO_CONNECTION",
    };
  }
  const v2 = target.id === "feedback-v2";
  if (v2 && (appOnly || mode))
    return {
      passed: false,
      rows: [],
      failure: "V2_REPAIR_OR_DIAGNOSE_MODE_REJECTED",
    };
  const checks = remainingResetRoles.includes(mode)
    ? loginChecks.filter(([role]) => role === mode)
    : appOnly
      ? loginChecks.filter(([role]) => role === "mindtrace_local_app_test")
      : v2
        ? loginChecks.map(([, key], i) => [profiles.v2Logins[i], key])
        : loginChecks;
  const rows = checks.map(([role]) => ({
    role,
    status: "not_attempted",
    sqlState: null,
  }));
  const report = { passed: false, rows };
  if (
    env.MINDTRACE_PG_AUTH_TEST_AUTHORIZATION !== "LOCAL_AUTH_BEHAVIOR_ONLY" ||
    env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
    env.MINDTRACE_PG_PORT !== String(target.port) ||
    env.MINDTRACE_PG_DATABASE !== target.database ||
    checks.some(([, key]) => !env[key]) ||
    (appOnly &&
      env.MINDTRACE_PG_APP_RESET_AUTHORIZATION !== "RESET_LOCAL_APP_ONLY") ||
    ["PGSERVICE", "PGSERVICEFILE", "PGOPTIONS", "PGPASSWORD", "PGSSLMODE"].some(
      (key) => env[key],
    )
  ) {
    return { ...report, failure: "LOCAL_LOGIN_GATES_REQUIRED_NO_CONNECTION" };
  }
  for (const [index, [role, key]] of checks.entries()) {
    let connection;
    let failed = false;
    try {
      connection = createClient({
        host: "127.0.0.1",
        port: target.port,
        database: target.database,
        user: role,
        password: env[key],
        ssl: false,
        connectionTimeoutMillis: 3000,
        statement_timeout: 5000,
        query_timeout: 6000,
        options: "-c timezone=UTC -c search_path=pg_catalog",
        application_name: "mindtrace_auth_password_precheck",
      });
      connection.on("error", () => {});
      await connection.connect();
      const result = await connection.query(
        "SELECT current_user AS role, current_database()=$1 AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=$2 AND current_setting('server_version_num')::int=160016 AS target, rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication FROM pg_roles WHERE rolname=current_user",
        [target.database, target.port],
      );
      const row = result.rows[0];
      if (
        !row ||
        row.role !== role ||
        row.target !== true ||
        (role === "postgres"
          ? row.rolsuper !== true
          : [
              row.rolsuper,
              row.rolbypassrls,
              row.rolcreatedb,
              row.rolcreaterole,
              row.rolreplication,
            ].some((value) => value !== false))
      ) {
        throw { code: "ROLE_OR_TARGET_REJECTED" };
      }
      if (role === "postgres") {
        const hba = await connection.query(
          "SELECT current_setting('data_directory')=$1 AS directory_ok, count(*) FILTER (WHERE type LIKE 'host%')>0 AND coalesce(bool_and(error IS NULL AND (type NOT LIKE 'host%' OR auth_method IN ('scram-sha-256','reject'))),false) AS password_policy_ok FROM pg_hba_file_rules",
          [target.dataDirectory],
        );
        if (
          hba.rows[0]?.directory_ok !== true ||
          hba.rows[0]?.password_policy_ok !== true
        )
          throw { code: "PASSWORD_POLICY_REJECTED" };
      }
      rows[index].status = "passed";
    } catch (error) {
      rows[index].status = "failed";
      rows[index].sqlState = codes.has(error?.code) ? error.code : "OTHER";
      failed = true;
    } finally {
      if (connection) {
        try {
          await connection.end();
        } catch {
          rows[index].status = "failed";
          rows[index].sqlState = "OTHER";
          failed = true;
        }
      }
    }
    // Only an explicitly authorized diagnosis continues past password failures
    // for the four remaining roles; it never retries the failed login.
    if (
      failed &&
      !(
        ((mode === "diagnose" && remainingResetRoles.includes(role)) ||
          (mode === "diagnose-all" && role !== "postgres")) &&
        rows[index].sqlState === "28P01"
      )
    )
      return report;
  }
  report.passed = rows.every((row) => row.status === "passed");
  return report;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const run = process.argv[2];
  const appOnly = process.argv[3] === "--app-only";
  const diagnose = process.argv[3] === "--diagnose-remaining";
  const diagnoseAll = process.argv[3] === "--diagnose-all-tests";
  const remaining =
    process.argv[3] === "--check-remaining" &&
    remainingResetRoles.includes(process.argv[4])
      ? process.argv[4]
      : null;
  if (
    !/^[a-f0-9]{32}$/.test(run ?? "") ||
    resolve(process.cwd()) !== "D:\\Projects\\AI-Mood-Journal" ||
    (process.argv[3] !== undefined &&
      !appOnly &&
      !diagnose &&
      !diagnoseAll &&
      !remaining)
  ) {
    process.stderr.write("LOCAL_LOGIN_RUN_ID_AND_ROOT_REQUIRED\n");
    process.exitCode = 1;
  } else {
    try {
      const report = await (diagnoseAll
        ? diagnoseAllTestLogins(process.env)
        : diagnose
          ? diagnoseRemainingLogins(process.env)
          : remaining
            ? verifyRemainingLogin(process.env, remaining)
            : appOnly
              ? verifyLocalAppLogin(process.env)
              : verifyLocalAuthLogins(process.env));
      writeFileSync(
        resolve(
          ".tmp",
          `postgres-auth-launch-${run}`,
          diagnose
            ? "login-diagnosis.json"
            : remaining
              ? `reset-verification-${remaining}.json`
              : appOnly
                ? "app-reset-verification.json"
                : "login-verification.json",
        ),
        JSON.stringify(report, null, 2),
      );
      for (const row of report.rows)
        process.stdout.write(
          `[Local auth login] ${row.role}: ${row.status}${row.sqlState ? ` (${row.sqlState})` : ""}\n`,
        );
      process.exitCode = report.passed
        ? 0
        : (diagnose || diagnoseAll) &&
            report.rows.length === 6 &&
            report.rows.every(
              (row) =>
                row.status === "passed" ||
                (((diagnoseAll && row.role !== "postgres") ||
                  remainingResetRoles.includes(row.role)) &&
                  row.sqlState === "28P01"),
            )
          ? 2
          : 1;
    } catch {
      process.stderr.write("LOCAL_LOGIN_VERIFICATION_FAILED\n");
      process.exitCode = 1;
    }
  }
}
