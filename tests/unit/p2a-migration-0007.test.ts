import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readMigration = (name: string) =>
  readFileSync(`db/postgres/migrations/${name}`, "utf8");

const up = readMigration("0007_feedback_outcomes_and_safety_events.up.sql");
const down = readMigration("0007_feedback_outcomes_and_safety_events.down.sql");
const compact = (value: string) =>
  value.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");

describe("0007 P2-A feedback outcomes and safety events migration static guards (offline)", () => {
  it("guards PG 16, UTF8, superuser, advisory lock, exact 0001-0006 checksums, and idempotent table checks", () => {
    expect(up).toContain("SELECT pg_catalog.pg_advisory_xact_lock(682104001);");
    expect(up).toContain("SET LOCAL lock_timeout = '5s';");
    expect(up).toContain("SET LOCAL statement_timeout = '30s';");
    expect(up).toContain("server_version_num')::integer < 160000");
    expect(up).toContain("server_encoding') <> 'UTF8'");
    expect(up).toContain(
      "max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 6::bigint",
    );
    expect(up).toContain("MESSAGE = 'P2A_FEEDBACK_SAFETY_MIGRATION_REJECTED'");
    expect(up).toContain(
      "to_regclass('mindtrace_feedback.suggestion_outcomes') IS NOT NULL",
    );
    expect(up).toContain(
      "to_regclass('mindtrace_feedback.safety_events') IS NOT NULL",
    );
    expect(up).toContain(
      "VALUES (7, '0007_feedback_outcomes_and_safety_events', :'migration_sha256');",
    );

    const expectedChecksums: ReadonlyArray<readonly [number, string]> = [
      [1, "0001_accounts_identity_journal.up.sql"],
      [2, "0002_auth_storage.up.sql"],
      [3, "0003_session_repository.up.sql"],
      [4, "0004_entry_feedback.up.sql"],
      [5, "0005_account_deletion.up.sql"],
      [6, "0006_account_export_readonly.up.sql"],
    ];

    for (const [version, filename] of expectedChecksums) {
      const digest = createHash("sha256")
        .update(readFileSync(`db/postgres/migrations/${filename}`))
        .digest("hex");
      expect(up).toContain(`version = ${version}`);
      expect(up).toContain(`checksum = '${digest}'`);
    }
  });

  it("enforces FORCE RLS, ON DELETE CASCADE, least-privilege app/export grants, and deletion owner coverage", () => {
    const sql = compact(up);

    expect(sql).toContain("SET LOCAL ROLE mindtrace_feedback_owner;");
    expect(sql).toContain(
      "ALTER TABLE mindtrace_feedback.suggestion_outcomes ENABLE ROW LEVEL SECURITY;",
    );
    expect(sql).toContain(
      "ALTER TABLE mindtrace_feedback.suggestion_outcomes FORCE ROW LEVEL SECURITY;",
    );
    expect(sql).toContain(
      "ALTER TABLE mindtrace_feedback.safety_events ENABLE ROW LEVEL SECURITY;",
    );
    expect(sql).toContain(
      "ALTER TABLE mindtrace_feedback.safety_events FORCE ROW LEVEL SECURITY;",
    );

    // Foreign key cascades ensure both single-entry deletion and account deletion clean up child rows.
    expect(sql).toContain(
      "REFERENCES mindtrace_feedback.entries (app_user_id, entry_id, revision) ON DELETE CASCADE",
    );
    expect(sql).toContain(
      "REFERENCES mindtrace.journal_entries (app_user_id, entry_id) ON DELETE CASCADE",
    );

    // Least-privilege grants to mindtrace_app: read-only SELECT on suggestion_outcomes + RPC EXECUTE only.
    expect(sql).toContain(
      "GRANT SELECT (app_user_id, entry_id, revision, suggestion_index, attempted, helpfulness_rating, created_at, updated_at) ON mindtrace_feedback.suggestion_outcomes TO mindtrace_app;",
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION mindtrace_feedback.upsert_suggestion_outcome(text, bigint, smallint, boolean, smallint) TO mindtrace_app;",
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION mindtrace_feedback.record_safety_event(text, bigint, text, text, text, text, text, text[], text[], text, text, text) TO mindtrace_app;",
    );

    // Account deletion coverage for mindtrace_deletion_owner.
    expect(sql).toContain(
      "GRANT SELECT (app_user_id, entry_id, revision, suggestion_index), DELETE ON mindtrace_feedback.suggestion_outcomes TO mindtrace_deletion_owner;",
    );
    expect(sql).toContain(
      "GRANT SELECT (event_id, app_user_id, entry_id, revision), DELETE ON mindtrace_feedback.safety_events TO mindtrace_deletion_owner;",
    );

    // Never grant direct INSERT/UPDATE/DELETE to mindtrace_app, never grant SELECT on safety_events to mindtrace_app, never BYPASSRLS.
    expect(sql).not.toMatch(
      /\bGRANT\s+(INSERT|UPDATE|ALL)\b.*TO\s+mindtrace_app\b/i,
    );
    expect(sql).not.toMatch(
      /ON\s+mindtrace_feedback\.safety_events\s+TO\s+mindtrace_app\b/i,
    );
    expect(sql).not.toMatch(/\bBYPASSRLS\b/i);
    expect(sql).not.toMatch(/\bCREATE\s+ROLE\b/i);
  });

  it("enforces zero-PII columns on safety_events and safe rollback guards in down migration", () => {
    const safetyTableMatch = up.match(
      /CREATE TABLE mindtrace_feedback\.safety_events\s*\(([\s\S]*?)\);/,
    );
    expect(safetyTableMatch).not.toBeNull();
    const safetyTableBody = safetyTableMatch?.[1] ?? "";

    for (const forbiddenColumn of [
      "note",
      "prompt",
      "raw_output",
      "raw_response",
      "email",
      "subject",
      "reflection",
    ]) {
      expect(safetyTableBody).not.toContain(forbiddenColumn);
    }

    expect(down).toContain("current_database() <> 'mindtrace_schema_test'");
    expect(down).toContain("inet_server_port() <> 55432");
    expect(down).toContain("mindtrace.allow_p2a_feedback_safety_rollback");
    expect(down).toContain("mindtrace.p2a_feedback_safety_rollback_checksum");
    expect(down).toContain("MESSAGE = 'P2A_FEEDBACK_SAFETY_ROLLBACK_REJECTED'");
    expect(down).toContain(
      "OR EXISTS (SELECT FROM mindtrace_feedback.suggestion_outcomes)",
    );
    expect(down).toContain(
      "OR EXISTS (SELECT FROM mindtrace_feedback.safety_events)",
    );
    expect(down).toContain("DROP TABLE mindtrace_feedback.safety_events;");
    expect(down).toContain(
      "DROP TABLE mindtrace_feedback.suggestion_outcomes;",
    );
    expect(down).toContain(
      "DELETE FROM mindtrace_meta.schema_migrations WHERE version = 7;",
    );
  });
});
