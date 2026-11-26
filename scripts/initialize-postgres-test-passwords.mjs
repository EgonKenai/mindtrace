import { Client } from "pg";
import { randomBytes, pbkdf2Sync, createHmac, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync, renameSync, lstatSync } from "node:fs";
import { loginChecks } from "./postgres-auth-login-check.mjs";
export const testLogins = Object.freeze(loginChecks.slice(1));
export function scramVerifier(password, salt = randomBytes(16)) {
  // Printable ASCII avoids cross-client SASLprep/terminal differences.
  if (
    !/^[\x21-\x7e]{16,128}$/.test(password) ||
    !Buffer.isBuffer(salt) ||
    salt.length !== 16
  )
    throw new Error("PASSWORD_FORMAT_REJECTED");
  const salted = pbkdf2Sync(password, salt, 4096, 32, "sha256");
  try {
    const client = createHmac("sha256", salted).update("Client Key").digest();
    const stored = createHash("sha256").update(client).digest("base64");
    const server = createHmac("sha256", salted)
      .update("Server Key")
      .digest("base64");
    client.fill(0);
    return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${stored}:${server}`;
  } finally {
    salted.fill(0);
  }
}
export async function initializePasswords(
  env,
  guards,
  factory = (config) => new Client(config),
  progress = () => {},
) {
  const password = env.MINDTRACE_PG_APP_PASSWORD;
  if (
    env.MINDTRACE_PG_INITIALIZE_AUTHORIZATION !==
      "INITIALIZE_FIVE_LOCAL_TESTS" ||
    env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
    env.MINDTRACE_PG_PORT !== "55432" ||
    env.MINDTRACE_PG_DATABASE !== "mindtrace_schema_test" ||
    !env.MINDTRACE_PG_TEST_ADMIN_PASSWORD ||
    !/^[\x21-\x7e]{16,128}$/.test(password ?? "") ||
    password === env.MINDTRACE_PG_TEST_ADMIN_PASSWORD ||
    testLogins.some(([, key]) => env[key] !== password) ||
    !Array.isArray(guards) ||
    guards.length !== 5 ||
    Object.keys(env).some(
      (key) => key.startsWith("PG") && env[key] !== undefined,
    )
  )
    return { passed: false, state: "configuration_rejected", rolesChanged: 0 };
  let client,
    begun = false,
    committing = false,
    phase = "connect",
    rolesAttempted = 0,
    rollbackConfirmed = false;
  try {
    progress({ passed: false, state: "pending", phase, rolesAttempted });
    client = factory({
      host: "127.0.0.1",
      port: 55432,
      database: "mindtrace_schema_test",
      user: "postgres",
      password: env.MINDTRACE_PG_TEST_ADMIN_PASSWORD,
      ssl: false,
      connectionTimeoutMillis: 3000,
      statement_timeout: 10000,
      query_timeout: 12000,
      options: "-c timezone=UTC -c search_path=pg_catalog",
      application_name: "mindtrace_local_password_initialization",
    });
    client.on("error", () => {});
    await client.connect();
    await client.query("BEGIN");
    begun = true;
    for (const [index, guard] of guards.entries()) {
      phase = `guard_${index + 1}`;
      progress({ passed: false, state: "pending", phase, rolesAttempted });
      await client.query(guard);
    }
    phase = "logging_policy";
    const logging = await client.query(
      "SELECT current_setting('log_statement')='none' AND current_setting('log_min_error_statement')='panic' AND current_setting('log_parameter_max_length')='0' AND current_setting('log_parameter_max_length_on_error')='0' AND current_setting('log_min_duration_statement')='-1' AND current_setting('log_min_duration_sample')='-1' AND current_setting('log_transaction_sample_rate')::numeric=0 AND current_setting('shared_preload_libraries')='' AND current_setting('debug_print_parse')='off' AND current_setting('debug_print_rewritten')='off' AND current_setting('debug_print_plan')='off' AS safe_logging",
    );
    if (logging.rows[0]?.safe_logging !== true)
      throw new Error("SQL_LOGGING_UNSAFE");
    for (const [index, [role]] of testLogins.entries()) {
      phase = `password_update_${index + 1}`;
      progress({ passed: false, state: "pending", phase, rolesAttempted });
      await client.query(
        `ALTER ROLE "${role}" PASSWORD '${scramVerifier(password)}'`,
      );
      rolesAttempted++;
    }
    phase = "commit";
    progress({ passed: false, state: "pending", phase, rolesAttempted });
    committing = true;
    await client.query("COMMIT");
    begun = false;
    return { passed: true, state: "committed", rolesChanged: 5 };
  } catch (error) {
    if (begun && client) {
      try {
        await client.query("ROLLBACK");
        rollbackConfirmed = !committing;
      } catch {}
    }
    return {
      passed: false,
      state: committing ? "outcome_unknown" : "failed",
      rolesChanged: null,
      phase,
      rolesAttempted,
      rollbackConfirmed,
      sqlState: [
        "28P01",
        "28000",
        "42501",
        "42P01",
        "57014",
        "55P03",
        "08006",
      ].includes(error?.code)
        ? error.code
        : null,
    };
  } finally {
    if (client) await client.end().catch(() => {});
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  let save;
  try {
    const root = resolve("D:/Projects/AI-Mood-Journal");
    if (
      resolve(process.cwd()) !== root ||
      process.argv.length !== 3 ||
      !/^[a-f0-9]{32}$/.test(process.argv[2] ?? "") ||
      process.env.MINDTRACE_PG_INITIALIZE_AUTHORIZATION !==
        "INITIALIZE_FIVE_LOCAL_TESTS"
    )
      throw new Error("ENTRY_REJECTED");
    const directory = resolve(
      root,
      ".tmp",
      `postgres-auth-launch-${process.argv[2]}`,
    );
    if (
      lstatSync(resolve(root, ".tmp")).isSymbolicLink() ||
      lstatSync(directory).isSymbolicLink()
    )
      throw new Error("EVIDENCE_PATH_REJECTED");
    const destination = resolve(directory, "credential-initialization.json");
    save = (record) => {
      const temporary = destination + ".pending";
      writeFileSync(temporary, JSON.stringify(record));
      renameSync(temporary, destination);
    };
    save({
      passed: false,
      state: "pending",
      phase: "guard_generation",
      rolesAttempted: 0,
    });
    // Trusted checked-in pure SQL generators only; no arbitrary SQL/paths from stdin or arguments.
    const ps = `. './scripts/postgres-auth-launch-config.ps1'; . './scripts/postgres-session-app-repair.ps1'; $g=@((Get-MindTraceSessionAppRepairGuardSql)); foreach($r in @('mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')){$g += Get-MindTraceRemainingResetSql $r}; ConvertTo-Json -InputObject $g -Compress`;
    const safeEnv = {};
    for (const key of ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP"])
      if (process.env[key]) safeEnv[key] = process.env[key];
    const guards = JSON.parse(
      execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", ps],
        {
          cwd: root,
          env: safeEnv,
          encoding: "utf8",
          timeout: 15000,
          maxBuffer: 65536,
        },
      ).replace(/^\uFEFF/, ""),
    );
    const report = await initializePasswords(
      process.env,
      guards,
      undefined,
      save,
    );
    save(report);
    process.stdout.write(
      "[Local test credential initialization] " + JSON.stringify(report) + "\n",
    );
    process.exitCode = report.passed ? 0 : 1;
  } catch {
    if (save) {
      try {
        save({
          passed: false,
          state: "setup_or_evidence_failure_unknown",
          rolesChanged: null,
        });
      } catch {}
    }
    process.stdout.write(
      '[Local test credential initialization] {"passed":false,"state":"setup_rejected"}\n',
    );
    process.exitCode = 1;
  }
}
