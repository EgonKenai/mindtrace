import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readMigration = (name: string) =>
  readFileSync(`db/postgres/migrations/${name}`, "utf8");

const up = readMigration("0006_account_export_readonly.up.sql");
const down = readMigration("0006_account_export_readonly.down.sql");
const compact = (value: string) =>
  value.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");

describe("0006 account export read-only migration static guards (offline)", () => {
  it("guards PG 16, UTF8, superuser, advisory lock, exact 0001-0005 checksums, and idempotent policy absence", () => {
    expect(up).toContain("SELECT pg_catalog.pg_advisory_xact_lock(682104001);");
    expect(up).toContain("SET LOCAL lock_timeout = '5s';");
    expect(up).toContain("SET LOCAL statement_timeout = '30s';");
    expect(up).toContain("server_version_num')::integer < 160000");
    expect(up).toContain("server_encoding') <> 'UTF8'");
    expect(up).toContain(
      "max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 5::bigint",
    );
    expect(up).toContain("MESSAGE = 'EXPORT_MIGRATION_REJECTED'");
    expect(up).toContain("policyname = 'export_feedback_select'");
    expect(up).toContain(
      "VALUES (6, '0006_account_export_readonly', :'migration_sha256');",
    );

    const expectedChecksums: ReadonlyArray<readonly [number, string]> = [
      [1, "0001_accounts_identity_journal.up.sql"],
      [2, "0002_auth_storage.up.sql"],
      [3, "0003_session_repository.up.sql"],
      [4, "0004_entry_feedback.up.sql"],
      [5, "0005_account_deletion.up.sql"],
    ];

    for (const [version, filename] of expectedChecksums) {
      const digest = createHash("sha256")
        .update(readFileSync(`db/postgres/migrations/${filename}`))
        .digest("hex");
      expect(up).toContain(`version = ${version}`);
      expect(up).toContain(`checksum = '${digest}'`);
    }
  });

  it("grants only least-privilege feedback columns and owner+succeeded SELECT RLS to mindtrace_app", () => {
    const sql = compact(up);
    expect(sql).toContain("SET LOCAL ROLE mindtrace_feedback_owner;");
    expect(sql).toContain(
      "GRANT SELECT (app_user_id, entry_id, revision, state, result, metadata, updated_at) ON mindtrace_feedback.entries TO mindtrace_app;",
    );
    expect(sql).toContain(
      "CREATE POLICY export_feedback_select ON mindtrace_feedback.entries FOR SELECT TO mindtrace_app USING ( app_user_id = mindtrace.current_app_user_id() AND state = 'succeeded' );",
    );

    // Must never grant operation_id, created_at, write privileges, SECURITY DEFINER, or new roles.
    expect(sql).not.toContain("operation_id");
    expect(sql).not.toContain("created_at");
    expect(sql).not.toMatch(/\bGRANT\s+(INSERT|UPDATE|DELETE|ALL)\b/i);
    expect(sql).not.toMatch(/\bSECURITY\s+DEFINER\b/i);
    expect(sql).not.toMatch(/\bCREATE\s+(ROLE|TABLE|FUNCTION|SCHEMA)\b/i);
    expect(sql).not.toMatch(/\bBYPASSRLS\b/i);
  });

  it("matches PostgresExportRepository feedback columns and enforces safe rollback guards in down migration", () => {
    const repoSource = readFileSync(
      "src/server/export/postgres-export-repository.ts",
      "utf8",
    );
    for (const column of [
      "app_user_id",
      "entry_id",
      "revision",
      "state",
      "result",
      "metadata",
      "updated_at",
    ]) {
      expect(repoSource).toContain(column);
      expect(up).toContain(column);
    }

    expect(down).toContain("current_database() <> 'mindtrace_schema_test'");
    expect(down).toContain("inet_server_port() <> 55432");
    expect(down).toContain("mindtrace.allow_export_rollback");
    expect(down).toContain("mindtrace.export_rollback_checksum");
    expect(down).toContain("MESSAGE = 'EXPORT_ROLLBACK_REJECTED'");
    expect(down).toContain(
      "DROP POLICY export_feedback_select ON mindtrace_feedback.entries;",
    );
    expect(down).toContain(
      "REVOKE SELECT ON mindtrace_feedback.entries FROM mindtrace_app;",
    );
    expect(down).toContain(
      "DELETE FROM mindtrace_meta.schema_migrations WHERE version = 6;",
    );
  });
});
