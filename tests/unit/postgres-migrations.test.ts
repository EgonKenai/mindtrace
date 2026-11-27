import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { JOURNAL_EVENT_TAG_IDS } from "@/features/journal/model";

const directory = "db/postgres/migrations";
const up = readFileSync(
  `${directory}/0001_accounts_identity_journal.up.sql`,
  "utf8",
);
const down = readFileSync(
  `${directory}/0001_accounts_identity_journal.down.sql`,
  "utf8",
);
const roles = readFileSync("db/postgres/bootstrap/roles.sql", "utf8");
const sqlTests = readFileSync("tests/postgres/schema.test.sql", "utf8");
const runner = readFileSync("scripts/test-postgres-schema.ps1", "utf8");
const compact = (value: string) =>
  value.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");
const sql = compact(up);
const tables = [
  "accounts",
  "auth_identities",
  "product_consents",
  "ai_processing_consents",
  "journal_entries",
];

// Source guards only, NOT a SQL parser or real PostgreSQL execution.
describe("PostgreSQL migration static source guards", () => {
  it("keeps a paired versioned migration and creates exactly five business tables", () => {
    expect(readdirSync(directory).sort()).toEqual([
      "0001_accounts_identity_journal.down.sql",
      "0001_accounts_identity_journal.up.sql",
      "0002_auth_storage.down.sql",
      "0002_auth_storage.up.sql",
      "0003_session_repository.down.sql",
      "0003_session_repository.up.sql",
      "0004_entry_feedback.down.sql",
      "0004_entry_feedback.up.sql",
      "0005_account_deletion.down.sql",
      "0005_account_deletion.up.sql",
      "0006_account_export_readonly.down.sql",
      "0006_account_export_readonly.up.sql",
      "0007_feedback_outcomes_and_safety_events.down.sql",
      "0007_feedback_outcomes_and_safety_events.up.sql",
      "0008_long_term_insights_and_plans.down.sql",
      "0008_long_term_insights_and_plans.up.sql",
      "0009_reports_entitlements_feature_flags.down.sql",
      "0009_reports_entitlements_feature_flags.up.sql",
    ]);
    expect(
      [...up.matchAll(/CREATE TABLE mindtrace\.(\w+)/g)].map(
        (match) => match[1],
      ),
    ).toEqual(tables);
  });
  it.each(tables)("enables and forces RLS on %s", (table) => {
    expect(up).toContain(
      `ALTER TABLE mindtrace.${table} ENABLE ROW LEVEL SECURITY;`,
    );
    expect(up).toContain(
      `ALTER TABLE mindtrace.${table} FORCE ROW LEVEL SECURITY;`,
    );
    expect(up).toMatch(
      new RegExp(
        `CREATE POLICY \\w+ ON mindtrace\\.${table} (?:FOR SELECT )?TO mindtrace_app\\s+USING \\(app_user_id = mindtrace\\.current_app_user_id\\(\\)\\)`,
      ),
    );
  });
  it("binds every child table to the account and scopes primary keys", () => {
    expect(
      (
        up.match(
          /REFERENCES mindtrace\.accounts\(app_user_id\) ON DELETE CASCADE/g,
        ) ?? []
      ).length,
    ).toBe(4);
    expect(
      (up.match(/PRIMARY KEY \(app_user_id, consent_id\)/g) ?? []).length,
    ).toBe(2);
    expect(up).toContain("PRIMARY KEY (app_user_id, entry_id)");
    expect(up).not.toMatch(/UNIQUE\s*\(app_user_id,\s*local_date\)/);
  });
  it("separates identity provisioning privileges and uses full case-sensitive identity keys", () => {
    expect(up).toContain("UNIQUE (provider, issuer, subject)");
    for (const field of ["provider", "issuer", "subject"])
      expect(up).toContain(`${field} text COLLATE "C"`);
    expect(up).toContain(
      "CREATE POLICY identity_lookup ON mindtrace.auth_identities FOR SELECT TO mindtrace_identity USING (true)",
    );
    expect(up).not.toMatch(
      /GRANT[^;]*ON mindtrace\.auth_identities TO mindtrace_app/,
    );
    expect(up).not.toMatch(/\bemail\s+text/i);
  });
  it.each(["mindtrace_owner", "mindtrace_app", "mindtrace_identity"])(
    "bootstrap declares reviewed non-login role %s",
    (name) => {
      expect(roles).toContain(`'${name}'`);
      expect(roles).toContain(
        "NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS",
      );
      expect(roles).toContain("UNREVIEWED_ROLE_MEMBERSHIP");
    },
  );
  it("does not give the app schema ownership, role membership, destructive or management-field grants", () => {
    expect(sql).toContain("SET LOCAL ROLE mindtrace_owner");
    expect(up).not.toMatch(
      /OWNER TO mindtrace_app|AUTHORIZATION mindtrace_app|GRANT mindtrace_owner|GRANT.*BYPASSRLS/,
    );
    expect(up).not.toMatch(
      /GRANT ALL|GRANT TRUNCATE|GRANT DELETE ON mindtrace\.accounts/,
    );
    const grants = [...up.matchAll(/GRANT[\s\S]*?TO mindtrace_app;/g)].map(
      (match) => match[0],
    );
    for (const grant of grants) {
      if (
        grant.startsWith("GRANT INSERT") ||
        grant.startsWith("GRANT UPDATE")
      ) {
        expect(grant).not.toMatch(
          /\brevision\b|\bcreated_at_seconds\b|\bupdated_at_seconds\b/,
        );
      }
    }
  });
  it("uses local context and rejects old transaction-scoped fingerprints", () => {
    expect(up).toContain("set_config('mindtrace.app_user_id', value, true)");
    expect(up).toContain(
      "set_config('mindtrace.context_txid', pg_current_xact_id()::text, true)",
    );
    expect(up).toContain(
      "current_setting('mindtrace.context_txid', true) = pg_current_xact_id_if_assigned()::text",
    );
    expect(up).not.toMatch(/SECURITY DEFINER/);
  });
  it("preserves all nanosecond pairs instead of writing directly to generated timestamps", () => {
    expect(up).toContain("CHECK (VALUE BETWEEN 0 AND 999999999)");
    expect(up).toContain("CHECK (VALUE BETWEEN -62135596800 AND 253402300799)");
    expect((up.match(/GENERATED ALWAYS AS/g) ?? []).length).toBe(9);
    expect(sql).toContain(
      "occurred_at_seconds DESC, occurred_at_nanoseconds DESC, created_at_seconds DESC, created_at_nanoseconds DESC, entry_id DESC",
    );
    expect(up).not.toMatch(/\bto_timestamp\(/);
  });
  it("uses unscaled numeric scores to reject fractional SQL input without smallint cast rounding", () => {
    for (const field of ["mood", "stress", "energy", "sleep_quality"]) {
      expect(up).toContain(
        `${field} numeric NOT NULL CHECK (${field} BETWEEN 1 AND 10 AND ${field} = trunc(${field}))`,
      );
    }
    expect(up).toContain(
      "sleep_hours numeric NOT NULL CHECK (sleep_hours BETWEEN 0 AND 24)",
    );
    expect(up).not.toMatch(/numeric\(\d+,\s*\d+\)/);
    expect(up).toContain("char_length(note) <= 5000");
  });
  it("matches the exact existing controlled tag IDs", () => {
    const match = up.match(/tags <@ ARRAY\[([^\]]+)\]::text\[\]/);
    expect(match).not.toBeNull();
    expect(
      [...match![1].matchAll(/'([^']+)'/g)].map((value) => value[1]),
    ).toEqual([...JOURNAL_EVENT_TAG_IDS]);
    expect(up).toContain("cardinality(tags) NOT BETWEEN 1 AND 5");
    expect(up).toContain('count(DISTINCT tag COLLATE "C")');
    expect(up).toContain("array_position(tags, NULL) IS NULL");
  });
  it("keeps revision updates and irreversible deletion-request state server-controlled", () => {
    expect(up).toContain("NEW.revision := OLD.revision + 1");
    expect(up).toContain("NEW.revision := 1");
    expect(up).toContain("ACCOUNT_REACTIVATION_FORBIDDEN");
    expect(up).toContain("IMMUTABLE_JOURNAL_FIELD");
    expect(up).toContain("INVALID_DATE_SNAPSHOT");
  });
  it("makes upgrades atomic, serialized, bounded and checksummed", () => {
    expect(compact(up).trim().startsWith("BEGIN;")).toBe(true);
    expect(up.trim().endsWith("COMMIT;")).toBe(true);
    expect(up).toContain("pg_advisory_xact_lock(682104001)");
    expect(up).toContain("SET LOCAL lock_timeout = '5s'");
    expect(up).toContain("SET LOCAL statement_timeout = '30s'");
    expect(up).toContain(":'migration_sha256'");
    expect(up).toContain("MIGRATION_ALREADY_APPLIED_OR_OUT_OF_ORDER");
  });
  it("terminates PL/pgSQL blocks before their dollar-quoted delimiter", () => {
    for (const source of [up, down, roles, sqlTests]) {
      const blocks = [
        ...source.matchAll(/(?:DO|AS) \$(\w+)\$([\s\S]*?)\$\1\$/g),
      ];
      expect(blocks.length).toBeGreaterThan(0);
      for (const [, , body] of blocks) {
        if (/(?:^|\n)\s*(?:DECLARE|BEGIN)\b/.test(body))
          expect(body.trim().endsWith("END;")).toBe(true);
      }
    }
  });
  it("guards destructive rollback and leaves unrelated objects and cluster roles alone", () => {
    expect(down).toContain("current_database() <> 'mindtrace_schema_test'");
    expect(down).toContain("mindtrace.allow_destructive_rollback");
    expect(down).toContain("ROLLBACK_ORDER_INVALID");
    expect(down).not.toMatch(
      /DROP DATABASE|DROP ROLE|DROP SCHEMA\s+\w+\s+CASCADE/,
    );
    for (const table of tables)
      expect(down).toContain(`DROP TABLE mindtrace.${table};`);
  });
  it("keeps the psql test runner explicitly authorized and loopback-only with no driver install", () => {
    expect(runner).toContain("if (-not $AuthorizeLocalDatabase)");
    expect(runner).toContain("'-h', '127.0.0.1'");
    expect(runner).toContain("'-d', 'mindtrace_schema_test'");
    expect(runner).toContain("[switch]$RollbackAfterSuccess");
    expect(runner).not.toMatch(/DATABASE_URL|npm install|pnpm add|docker run/);
  });
  it("ships pending real tests for isolation, constraints, pool reuse and owner-bound foreign keys", () => {
    for (const marker of [
      "catalog ownership",
      "namespace uniqueness",
      "cross-user reads/writes",
      "fractional scores",
      "precise keyset",
      "independent AI refusal",
      "stale session GUC",
      "composite owner+entry foreign keys",
    ])
      expect(sqlTests).toContain(marker);
    expect(sqlTests).toContain("FOREIGN KEY (app_user_id,entry_id)");
    expect(sqlTests).toContain("repeat(chr(128512),5000)");
    expect(sqlTests).toContain("repeat(chr(128512),5001)");
  });
});
