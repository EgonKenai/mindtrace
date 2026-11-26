import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const runner = readFileSync("scripts/test-postgres-deletion.ps1", "utf8");
const sqlSuite = readFileSync("tests/postgres/deletion.test.sql", "utf8");

// Static safeguards only. Never launches PostgreSQL, initdb, or psql.
describe("0005 account deletion PostgreSQL test harness static safeguards", () => {
  it("requires explicit authorization and isolates port/cluster from old 55432 and V2 55433", () => {
    const gate = runner.indexOf("if (-not $AuthorizeLocalDeletionTest)");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(runner.indexOf("initdb.exe"));
    expect(runner).toContain("55434");
    expect(runner).toContain("mindtrace_deletion_test");
    expect(runner).not.toMatch(/\b55432\b|\b55433\b/);
    expect(runner).not.toContain("postgres16-feedback-v2");
    expect(runner).not.toContain("mindtrace_cn_feedback_test");
    expect(runner).not.toContain("mindtrace_schema_test");
    expect(runner).not.toContain("credentials.dpapi");
  });

  it("uses ephemeral private-ACL passwords, real non-privileged logins, and real pg_blocking_pids lock waits", () => {
    expect(runner).toContain("Set-PrivateAcl");
    expect(runner).toContain("scram-sha-256");
    expect(runner).toContain("mindtrace_del_app_test");
    expect(runner).toContain("mindtrace_del_gateway_test");
    expect(runner).toContain("mindtrace_del_worker_test");
    expect(runner).toContain("pg_blocking_pids");
    expect(runner).toContain(
      "Wait-Blocked $admin $appConn $gwConn 'FREEZE_BARRIER'",
    );
    expect(runner).toContain(
      "Wait-Blocked $admin $w1Conn $gwConn 'CANCEL_VS_CLAIM'",
    );
    expect(runner).toContain("STALE_WORKER_FENCED_40001");
    expect(runner).toContain("DOWN_MIGRATION_GATE_NOT_ENFORCED");
    expect(runner).not.toContain("pg_sleep");
  });

  it("verifies all 8 cascaded tables, FORCE RLS, trigger guards, and zero collateral damage in deletion.test.sql", () => {
    for (const marker of [
      "deletion_roles_least_privilege",
      "deletion_tasks_force_rls",
      "deletion_functions_security_definer_and_no_public_exec",
      "deletion_privilege_matrix",
      "deletion_function_execute_boundaries",
      "app_status_update_denied",
      "direct_reactivation_blocked",
      "forged_guc_reactivation_blocked",
      "cascade_1_accounts_a_gone",
      "cascade_2_identities_a_gone",
      "cascade_3_product_consents_a_gone",
      "cascade_4_ai_consents_a_gone",
      "cascade_5_journals_a_gone",
      "cascade_6_feedback_a_gone",
      "cascade_7_sessions_a_gone",
      "cascade_8_credentials_only_b_left",
      "task_on_delete_set_null",
      "b_accounts_intact",
      "b_sessions_intact",
      "DELETION_SQL_TESTS_PASSED",
    ]) {
      expect(sqlSuite).toContain(marker);
    }
  });
});
