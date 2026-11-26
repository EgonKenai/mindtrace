import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const script = readFileSync("scripts/run-postgres-session-local.ps1", "utf8");
const integration = readFileSync(
  "tests/postgres/session.integration.test.ts",
  "utf8",
);
it("local launcher has fixed target, original role provenance and hidden existing passwords only", () => {
  for (const text of [
    "AuthorizeLocalDatabase",
    "D:\\MindTraceLocal\\postgres16-test",
    "postmaster.pid",
    "55432",
    "cb4af76bd2824feb8d9e495e5d2f6d65",
    "Read-Host",
    "-AsSecureString",
    "Get-MindTraceAuthPasswordRoles",
    "postgres-auth-login-check.mjs",
    "stop -D $data -m fast -w",
  ])
    expect(script).toContain(text);
  expect(script).not.toContain("\\password");
  expect(script).not.toContain("ALTER ROLE");
  expect(script).not.toContain("CREATE ROLE");
  expect(script.indexOf("postgres-auth-login-check.mjs")).toBeLessThan(
    script.indexOf("vitest run"),
  );
  expect(script).toContain(
    "[Environment]::SetEnvironmentVariable([string]$name,$null,'Process')",
  );
});
it("database authorization gates precede pool construction and migration is guarded", () => {
  expect(
    integration.indexOf("LOCAL_SESSION_GATES_REQUIRED_NO_CONNECTION"),
  ).toBeLessThan(integration.indexOf("new Pool("));
  for (const text of [
    "160016",
    "mindtrace_schema_test",
    "D:/MindTraceLocal/postgres16-test/data",
    "await empty()",
    "migrations.length === 2",
    "checksum: hash",
    "pg_try_advisory_lock",
    "evidence.migrationApplied = true",
  ])
    expect(integration).toContain(text);
  expect(integration).not.toContain("DROP SCHEMA");
  expect(integration).not.toMatch(/\bTRUNCATE\s+(?:TABLE\s+)?mindtrace/);
});
it("contention evidence requires distinct backend PIDs and actual blocker observation", () => {
  for (const text of [
    "expect(ap).not.toBe(bp)",
    "pg_blocking_pids",
    "expect(observed).toBe(true)",
    "claim_vs_claim",
    "delete_vs_read",
    "c.release()",
    "DELETE FROM mindtrace.accounts WHERE app_user_id=$1",
  ]) {
    // Release belongs to the explicit connection named a/b, not an implicit pool.
    if (text !== "c.release()") expect(integration).toContain(text);
  }
  expect(integration).toContain("a.release()");
  expect(integration).toContain("b.release()");
  expect(integration).not.toContain("pg_sleep");
});
it("records explicit preflight and migration progress instead of assuming migration success", () => {
  for (const text of [
    "no_direct_auth_table_access",
    "role,",
    "expected: false",
    "evidence.preflight.actual = actual",
    "observedVersions",
    "evidence.migration.attempts++",
    "failed_or_unknown",
    "migration_0003_registration",
    "evidence.migration.registrationVerified = true",
  ])
    expect(integration).toContain(text);
  expect(integration).toContain("hasDirectAuthTableAccess(");
  expect(integration).not.toContain(
    "SELECT has_table_privilege(current_user,$1,",
  );
  expect(integration.indexOf("evidence.migration.attempts++")).toBeLessThan(
    integration.indexOf("await c.query(file.replace"),
  );
});
