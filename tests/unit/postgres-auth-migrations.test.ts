import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const up = readFileSync(
  "db/postgres/migrations/0002_auth_storage.up.sql",
  "utf8",
);
const down = readFileSync(
  "db/postgres/migrations/0002_auth_storage.down.sql",
  "utf8",
);
const runner = readFileSync("scripts/test-postgres-auth-schema.ps1", "utf8");
const functions = [
  ...up.matchAll(/CREATE FUNCTION mindtrace_auth\.(\w+)[\s\S]*?\$fn\$;/g),
];
describe("auth migration offline source checks (not PostgreSQL execution)", () => {
  it("separates initial and rolling idle deadlines using one timestamp", () => {
    expect(up).toContain("idle_expires_at<=last_seen_at+interval '24 hours'");
    expect(up).not.toContain("idle_expires_at<=created_at+interval '24 hours'");
    expect(up).toContain("idle_end>at_time+interval '24 hours'");
    expect(up).toContain("AUTH_INITIAL_IDLE_INVALID");
    expect(up).toContain(
      "at_time>=s.absolute_expires_at OR at_time>=s.idle_expires_at OR at_time<s.last_seen_at",
    );
    expect(up).toContain(
      "idle_expires_at=least(absolute_expires_at,at_time+interval '24 hours')",
    );
  });
  it("adds only gateway domain visibility and reverses it on down", () => {
    expect(up).toContain(
      "GRANT USAGE ON SCHEMA mindtrace TO mindtrace_auth_gateway;",
    );
    expect(up).toContain(
      "GRANT USAGE ON TYPE mindtrace.app_user_id TO mindtrace_auth_gateway;",
    );
    expect(up).not.toMatch(
      /GRANT USAGE ON SCHEMA mindtrace TO mindtrace_auth_worker/,
    );
    expect(down).toContain(
      "REVOKE USAGE ON SCHEMA mindtrace FROM mindtrace_auth_gateway;",
    );
    expect(down).toContain(
      "REVOKE USAGE ON TYPE mindtrace.app_user_id FROM mindtrace_auth_gateway;",
    );
  });
  it("preserves exact 0001 migration bytes", () => {
    expect(
      createHash("sha256")
        .update(
          readFileSync(
            "db/postgres/migrations/0001_accounts_identity_journal.up.sql",
          ),
        )
        .digest("hex"),
    ).toBe("18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d");
    expect(
      createHash("sha256")
        .update(
          readFileSync(
            "db/postgres/migrations/0001_accounts_identity_journal.down.sql",
          ),
        )
        .digest("hex"),
    ).toBe("a89fd3febbb7ea97fe31e7a819133e419ccbf3a781802981d40859e4a4d5c6a1");
  });
  it.each([
    "sessions",
    "session_credentials",
    "verification_challenges",
    "rate_limit_buckets",
  ])("forces RLS and executor-only table policy on %s", (table) => {
    expect(up).toContain(`CREATE TABLE mindtrace_auth.${table}`);
    expect(up).toContain(
      `ALTER TABLE mindtrace_auth.${table} ENABLE ROW LEVEL SECURITY;`,
    );
    expect(up).toContain(
      `ALTER TABLE mindtrace_auth.${table} FORCE ROW LEVEL SECURITY;`,
    );
    expect(up).toContain(
      `CREATE POLICY auth_executor ON mindtrace_auth.${table} TO mindtrace_auth_executor`,
    );
  });
  it("binds full session identity to account with one composite FK", () => {
    expect(up).toContain(
      "FOREIGN KEY (identity_id,app_user_id,provider,issuer)",
    );
    expect(up).toContain("UNIQUE (identity_id, app_user_id, provider, issuer)");
    expect(up).toContain(
      "issuer='cloudbase:' || region || ':' || environment_id",
    );
  });
  it.each(["handle_hash", "prelogin_hash", "address_hmac", "bucket_hmac"])(
    "stores bounded hash material for %s",
    (name) => {
      expect(up).toContain(`octet_length(${name})=32`);
    },
  );
  it.each([
    "octet_length(nonce)=12",
    "octet_length(auth_tag)=16",
    "UNIQUE (key_version,nonce)",
    "generation>=0",
    "isfinite(expires_at)",
  ])("has crypto/time constraint %s", (value) => expect(up).toContain(value));
  it("uses separate non-login roles and denies all raw secret access to runtime callers", () => {
    expect(up).toContain(
      "NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS",
    );
    expect(up).toContain(
      "FROM PUBLIC,mindtrace_app,mindtrace_identity,mindtrace_auth_gateway,mindtrace_auth_worker",
    );
    expect(up).toContain("MESSAGE='UNSAFE_AUTH_ROLE'");
    expect(up).not.toMatch(
      /GRANT\s+(?:ALL|SELECT)[^;]*TO mindtrace_auth_gateway/,
    );
  });
  it("uses reviewed definer functions with a fixed search path", () => {
    expect(functions.length).toBeGreaterThan(10);
    for (const f of functions)
      expect(f[0]).toContain("SECURITY DEFINER SET search_path=pg_catalog");
    expect(up).toContain("OWNER TO mindtrace_auth_executor");
    expect(up).toContain(
      "REVOKE CREATE ON SCHEMA mindtrace_auth FROM mindtrace_auth_executor",
    );
  });
  it("locks account before session and revokes on deletion inside the transaction", () => {
    const helper = functions.find((f) => f[1] === "lock_session")![0];
    expect(helper.indexOf("FROM mindtrace.accounts")).toBeLessThan(
      helper.indexOf("WHERE handle_hash=h FOR UPDATE"),
    );
    expect(up).toContain(
      "CREATE TRIGGER auth_account_revocation AFTER UPDATE OF status",
    );
    expect(up).toContain("a IS DISTINCT FROM 'active'");
    expect(up).toContain("WITH CHECK (false)");
  });
  it("fences refresh generations and never reclaims expired in-flight work", () => {
    expect(up).toContain("operation_id=op AND generation=g");
    expect(up).toContain("AND lease_until>clock_timestamp()");
    expect(up).toContain(
      "WHERE session_id=s.session_id AND refresh_state='idle'",
    );
    expect(up).toContain("SET refresh_state='uncertain'");
  });
  it("consumes challenges with version and prelogin binding; terminal states cannot advance", () => {
    expect(up).toContain(
      "handle_hash=h AND prelogin_hash=p AND version=v AND state=old_state",
    );
    expect(up).toContain("AND failed_attempts<5 AND op IS NOT NULL");
    expect(up).not.toMatch(/old_state='(?:consumed|uncertain)'/);
  });
  it("counts atomically, saturates denial, rejects policy changes and bounds cleanup", () => {
    expect(up).toContain(
      "ON CONFLICT (bucket_hmac,purpose,window_seconds,window_start) DO UPDATE",
    );
    expect(up).toContain("least(b.count+1,b.max_count+1)");
    expect(up).toContain("AUTH_LIMIT_POLICY_CONFLICT");
    expect(up).toContain("LIMIT 100");
  });
  it("requires version/checksum order and local authorized empty rollback without CASCADE", () => {
    expect(up).toContain(":'core_sha256'");
    expect(up).toContain("MIGRATION_PRECONDITION_FAILED");
    for (const value of [
      "mindtrace_schema_test",
      "mindtrace.allow_auth_rollback",
      "AUTH_ROLLBACK_REQUIRES_EMPTY_TABLES",
      "DROP SCHEMA mindtrace_auth RESTRICT",
    ])
      expect(down).toContain(value);
    expect(down).not.toMatch(/CASCADE/);
  });
  it("provides an opt-in fixed-target future runner without startup, retries or secrets", () => {
    for (const value of [
      "AuthorizeLocalDatabase",
      "127.0.0.1",
      "55432",
      "mindtrace_schema_test",
      "ON_ERROR_STOP=1",
      "$LASTEXITCODE",
      "core_sha256",
    ])
      expect(runner).toContain(value);
    expect(runner).not.toMatch(/initdb|pg_ctl|Start-Process|\.env\.local/);
  });
});
