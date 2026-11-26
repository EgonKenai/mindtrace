import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readMigration = (name: string) =>
  readFileSync(`db/postgres/migrations/${name}`, "utf8");

const up = readMigration("0005_account_deletion.up.sql");
const down = readMigration("0005_account_deletion.down.sql");

function extractFunctionBody(sql: string, name: string): string {
  const start = sql.indexOf(`CREATE FUNCTION ${name}(`);
  expect(start, `Function ${name} should exist`).toBeGreaterThan(-1);
  const end = sql.indexOf("$fn$;", start);
  expect(end, `Function ${name} should terminate with $fn$;`).toBeGreaterThan(
    start,
  );
  return sql.slice(start, end + 5);
}

// Source guards only, NOT a SQL parser or real PostgreSQL execution.
describe("0005 account deletion migration static guards", () => {
  it("does not rewrite historical migrations 0001-0004", () => {
    const expectedHashes: ReadonlyArray<readonly [string, string]> = [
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
    ];
    for (const [name, hash] of expectedHashes) {
      expect(
        createHash("sha256")
          .update(readFileSync(`db/postgres/migrations/${name}`))
          .digest("hex"),
      ).toBe(hash);
      expect(up).toContain(hash);
    }
  });

  it("enforces administrator preconditions, advisory lock, and non-login least-privilege roles", () => {
    expect(up).toContain("pg_catalog.pg_advisory_xact_lock(682104001)");
    expect(up).toContain("server_version_num')::integer < 160000");
    expect(up).toContain("server_encoding') <> 'UTF8'");
    expect(up).toContain("IS DISTINCT FROM 4::bigint");
    expect(up).toContain("VALUES (5, '0005_account_deletion'");

    for (const role of [
      "mindtrace_deletion_owner",
      "mindtrace_deletion_worker",
      "mindtrace_deletion_operator",
    ]) {
      expect(up).toMatch(
        new RegExp(
          `CREATE ROLE ${role}\\s+NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;`,
        ),
      );
    }

    expect(up).not.toMatch(/\bBYPASSRLS\b/);
    expect(up).not.toMatch(/GRANT\s+mindtrace_deletion_owner\s+TO\b/);
    expect(up).not.toMatch(/SET\s+ROLE\s+mindtrace_deletion_owner\b/);
  });

  it("enforces the permission matrix across app, identity, gateway, auth worker, deletion worker, and operator", () => {
    // Revokes direct accounts.status updates from mindtrace_app while keeping non-status columns.
    expect(up).toContain(
      "REVOKE UPDATE ON mindtrace.accounts FROM mindtrace_app;",
    );
    const appRegrant = up.match(
      /GRANT UPDATE \([^)]+\)\s+ON mindtrace\.accounts TO mindtrace_app;/,
    );
    expect(appRegrant).not.toBeNull();
    expect(appRegrant?.[0]).not.toMatch(/\bstatus\b/);

    // No direct table privileges on mindtrace_deletion for any caller role.
    expect(up).not.toMatch(
      /GRANT\s+(SELECT|INSERT|UPDATE|DELETE)[^;]*ON\s+mindtrace_deletion\.tasks\s+TO\b/,
    );
    // mindtrace_app, mindtrace_identity, mindtrace_auth_worker, mindtrace_auth_executor, mindtrace_feedback_owner receive no deletion grants.
    expect(up).not.toMatch(
      /GRANT\s+(USAGE|EXECUTE)[^;]*mindtrace_deletion[^;]*TO[^;]*(mindtrace_app|mindtrace_identity|mindtrace_auth_worker|mindtrace_auth_executor|mindtrace_feedback_owner)/,
    );

    // Explicit schema/table/function revocations from PUBLIC and non-owner roles.
    expect(up).toContain(
      "ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace_deletion REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;",
    );
    expect(up).toContain(
      "ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace_deletion REVOKE ALL ON TABLES FROM PUBLIC;",
    );
    expect(up).toContain(
      "REVOKE ALL ON ALL TABLES IN SCHEMA mindtrace_deletion",
    );
    expect(up).toContain(
      "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mindtrace_deletion",
    );

    // Deletion owner never selects auth credential secrets, journal notes, or feedback results.
    const ownerTableGrants = [
      ...up.matchAll(/GRANT\s+SELECT[^;]*TO\s+mindtrace_deletion_owner;/g),
    ].map((match) => match[0]);
    expect(ownerTableGrants.length).toBeGreaterThanOrEqual(8);
    for (const grant of ownerTableGrants) {
      expect(grant).not.toMatch(
        /\b(ciphertext|nonce|auth_tag|token_fingerprint|note|result|metadata)\b/,
      );
    }
  });

  it("declares FORCE RLS and explicit mindtrace_deletion_owner policies on all 8 cascaded business tables plus tasks", () => {
    expect(up).toContain(
      "ALTER TABLE mindtrace_deletion.tasks ENABLE ROW LEVEL SECURITY;",
    );
    expect(up).toContain(
      "ALTER TABLE mindtrace_deletion.tasks FORCE ROW LEVEL SECURITY;",
    );
    expect(up).toContain(
      "CREATE POLICY deletion_tasks_owner ON mindtrace_deletion.tasks",
    );

    const cascadedTables = [
      "mindtrace.accounts",
      "mindtrace.auth_identities",
      "mindtrace.product_consents",
      "mindtrace.ai_processing_consents",
      "mindtrace.journal_entries",
      "mindtrace_feedback.entries",
      "mindtrace_auth.sessions",
      "mindtrace_auth.session_credentials",
    ];
    for (const table of cascadedTables) {
      expect(up).toMatch(
        new RegExp(
          `CREATE POLICY deletion_\\w+ ON ${table.replace(".", "\\.")} FOR SELECT TO mindtrace_deletion_owner`,
        ),
      );
      expect(up).toMatch(
        new RegExp(
          `CREATE POLICY deletion_\\w+ ON ${table.replace(".", "\\.")} FOR DELETE TO mindtrace_deletion_owner`,
        ),
      );
    }
  });

  it("defines mindtrace_deletion.tasks with zero PII, 30d/14d constraints, partial unique index, and whitelist error categories", () => {
    const tableBlock = up.slice(
      up.indexOf("CREATE TABLE mindtrace_deletion.tasks"),
      up.indexOf(
        "CREATE UNIQUE INDEX deletion_tasks_one_unresolved_per_account_idx",
      ),
    );
    expect(tableBlock).toContain(
      "REFERENCES mindtrace.accounts(app_user_id) ON DELETE SET NULL",
    );
    expect(tableBlock).toContain(
      "scheduled_at = requested_at + interval '30 days'",
    );
    expect(tableBlock).toContain(
      "retry_deadline >= scheduled_at + interval '14 days'",
    );
    expect(tableBlock).toContain("upstream_status = 'verified_deleted'");
    expect(tableBlock).toContain("app_user_id IS NULL");
    expect(tableBlock).not.toMatch(
      /\b(email|subject|note|ciphertext|nonce|auth_tag|error_message|raw_error)\b/,
    );

    expect(up).toContain(
      "CREATE UNIQUE INDEX deletion_tasks_one_unresolved_per_account_idx",
    );
    expect(up).toContain(
      "WHERE state IN ('requested', 'processing', 'retry_wait', 'reconciliation_required', 'failed')",
    );
  });

  it("makes every mindtrace_deletion function SECURITY DEFINER with fixed pg_catalog search_path and role isolation", () => {
    const deletionFunctions = [
      "mindtrace_deletion.request_deletion",
      "mindtrace_deletion.cancel_deletion",
      "mindtrace_deletion.get_account_deletion_status",
      "mindtrace_deletion.list_due_candidates",
      "mindtrace_deletion.claim_task",
      "mindtrace_deletion.mark_upstream_dispatched",
      "mindtrace_deletion.mark_reconciliation_required",
      "mindtrace_deletion.schedule_retry",
      "mindtrace_deletion.mark_failed",
      "mindtrace_deletion.finalize_local_deletion",
      "mindtrace_deletion.inspect_task_audit",
      "mindtrace_deletion.requeue_for_audited_retry",
    ];
    expect(up.match(/CREATE FUNCTION mindtrace_deletion\./g)).toHaveLength(
      deletionFunctions.length,
    );
    expect(
      up.match(/SECURITY DEFINER SET search_path = pg_catalog/g),
    ).toHaveLength(deletionFunctions.length);

    // Read-only functions must never mutate state.
    for (const fnName of [
      "mindtrace_deletion.get_account_deletion_status",
      "mindtrace_deletion.list_due_candidates",
      "mindtrace_deletion.inspect_task_audit",
    ]) {
      const body = extractFunctionBody(up, fnName);
      expect(body).not.toMatch(
        /\b(INSERT\s+INTO|UPDATE\s+mindtrace|DELETE\s+FROM)\b/,
      );
    }

    // Worker functions never accept app_user_id as an input parameter.
    for (const fnName of [
      "mindtrace_deletion.list_due_candidates",
      "mindtrace_deletion.claim_task",
      "mindtrace_deletion.mark_upstream_dispatched",
      "mindtrace_deletion.mark_reconciliation_required",
      "mindtrace_deletion.schedule_retry",
      "mindtrace_deletion.mark_failed",
      "mindtrace_deletion.finalize_local_deletion",
    ]) {
      const sigStart = up.indexOf(`CREATE FUNCTION ${fnName}(`);
      const sigEnd = up.indexOf("RETURNS", sigStart);
      const signature = up.slice(sigStart, sigEnd);
      expect(signature).not.toMatch(/app_user_id/i);
    }
  });

  it("enforces global lock order (accounts before tasks) and CAS fencing in worker transitions", () => {
    const lockCheckedFunctions = [
      "mindtrace_deletion.cancel_deletion",
      "mindtrace_deletion.claim_task",
      "mindtrace_deletion.mark_upstream_dispatched",
      "mindtrace_deletion.mark_reconciliation_required",
      "mindtrace_deletion.schedule_retry",
      "mindtrace_deletion.mark_failed",
      "mindtrace_deletion.finalize_local_deletion",
      "mindtrace_deletion.requeue_for_audited_retry",
    ];
    for (const fnName of lockCheckedFunctions) {
      const body = extractFunctionBody(up, fnName);
      const accountLockPos = body.search(
        /FROM mindtrace\.accounts WHERE app_user_id = [^;]+FOR UPDATE/,
      );
      expect(
        accountLockPos,
        `${fnName} must lock mindtrace.accounts FOR UPDATE`,
      ).toBeGreaterThan(-1);

      const taskMutationOrLockPos = body.search(
        /(UPDATE mindtrace_deletion\.tasks|FROM mindtrace_deletion\.tasks[^;]+FOR UPDATE)/,
      );
      expect(
        taskMutationOrLockPos,
        `${fnName} must lock or update mindtrace_deletion.tasks after locking accounts`,
      ).toBeGreaterThan(accountLockPos);
    }

    for (const fnName of [
      "mindtrace_deletion.mark_upstream_dispatched",
      "mindtrace_deletion.mark_reconciliation_required",
      "mindtrace_deletion.schedule_retry",
      "mindtrace_deletion.mark_failed",
      "mindtrace_deletion.finalize_local_deletion",
    ]) {
      const body = extractFunctionBody(up, fnName);
      expect(body).toContain("task_version = expected_version");
      expect(body).toContain("lease_epoch = expected_lease_epoch");
      expect(body).toContain("active_operation_id = op_id");
    }

    const finalize = extractFunctionBody(
      up,
      "mindtrace_deletion.finalize_local_deletion",
    );
    expect(finalize).toContain(
      "upstream_status IN ('delete_dispatched', 'verified_deleted')",
    );
    expect(finalize).toContain(
      "DELETE FROM mindtrace.accounts WHERE app_user_id = target_user_id;",
    );
    expect(finalize).toContain("state = 'completed'");
    expect(finalize).toContain("app_user_id IS NULL");
  });

  it("upgrades guard_account_write() forward-compatibly so only controlled cancel_deletion can reactivate", () => {
    const triggerStart = up.indexOf(
      "CREATE OR REPLACE FUNCTION mindtrace.guard_account_write()",
    );
    expect(triggerStart).toBeGreaterThan(-1);
    const triggerBody = up.slice(triggerStart);
    expect(triggerBody).toContain("current_user <> 'mindtrace_deletion_owner'");
    expect(triggerBody).toContain("mindtrace.deletion_cancel_txid");
    expect(triggerBody).toContain("mindtrace.deletion_cancel_user");
    expect(triggerBody).toContain("t.state = 'requested'");
    expect(triggerBody).toContain("t.attempt_count = 0");
    expect(triggerBody).toContain("t.lease_epoch = 0");
    expect(triggerBody).toContain("clock_timestamp() < t.scheduled_at");
    expect(triggerBody).toContain("ACCOUNT_REACTIVATION_FORBIDDEN");
  });

  it("keeps down migration fixed-local, authorized, empty-DB only, RESTRICT-only, and restores 0001 invariants", () => {
    for (const required of [
      "mindtrace_schema_test",
      "127.0.0.1",
      "55432",
      "D:/MindTraceLocal/postgres16-test/data",
      "mindtrace.allow_deletion_rollback",
      "mindtrace.deletion_rollback_checksum",
      "EXISTS (SELECT FROM mindtrace_deletion.tasks)",
      "EXISTS (SELECT FROM mindtrace.accounts)",
      "EXISTS (SELECT FROM mindtrace_feedback.entries)",
      "GRANT UPDATE (status) ON mindtrace.accounts TO mindtrace_app;",
      "DROP SCHEMA mindtrace_deletion RESTRICT;",
      "DROP ROLE mindtrace_deletion_owner;",
      "DROP ROLE mindtrace_deletion_worker;",
      "DROP ROLE mindtrace_deletion_operator;",
      "DELETE FROM mindtrace_meta.schema_migrations WHERE version = 5;",
    ]) {
      expect(down).toContain(required);
    }
    expect(down).not.toMatch(/\bCASCADE\b/);
    expect(down).toContain(
      "CREATE OR REPLACE FUNCTION mindtrace.guard_account_write()",
    );
  });
});
