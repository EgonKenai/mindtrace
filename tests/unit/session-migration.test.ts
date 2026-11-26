import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const read = (name: string) =>
  readFileSync(`db/postgres/migrations/${name}`, "utf8");
const up = read("0003_session_repository.up.sql"),
  down = read("0003_session_repository.down.sql");
it("does not rewrite historical migrations", () => {
  for (const [name, hash] of [
    [
      "0001_accounts_identity_journal.up.sql",
      "18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d",
    ],
    [
      "0002_auth_storage.up.sql",
      "16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693",
    ],
  ]) {
    expect(
      createHash("sha256")
        .update(readFileSync(`db/postgres/migrations/${name}`))
        .digest("hex"),
    ).toBe(hash);
  }
});
it("every added function is a fixed-path definer with explicit runtime ACLs", () => {
  expect(up.match(/CREATE FUNCTION /g)).toHaveLength(11);
  expect(up.match(/SECURITY DEFINER SET search_path=pg_catalog/g)).toHaveLength(
    11,
  );
  expect(up).toContain(
    "FROM PUBLIC,mindtrace_app,mindtrace_identity,mindtrace_auth_gateway,mindtrace_auth_worker",
  );
  expect(up).toContain(
    "REVOKE CREATE ON SCHEMA mindtrace_auth FROM mindtrace_auth_executor",
  );
  expect(up).not.toMatch(
    /GRANT (SELECT|INSERT|UPDATE|DELETE).*TO mindtrace_auth_(gateway|worker)/,
  );
  expect(up).not.toContain("BYPASSRLS;");
});
it("atomic creation resolves the entire identity and inserts credentials in the same function", () => {
  const atomic = up.slice(
    up.indexOf("CREATE FUNCTION mindtrace_auth.create_session_envelope"),
    up.indexOf("CREATE FUNCTION mindtrace_auth.touch_bound_session"),
  );
  for (const text of [
    "provider='cloudbase'",
    "issuer='cloudbase:'||r||':'||e",
    "subject=subject_value",
    "app_user_id=u",
    "mindtrace_auth.create_session(",
    "mindtrace_auth.store_credentials(",
  ])
    expect(atomic).toContain(text);
});
it("read is non-mutating and rekey cannot claim refresh or overwrite a concurrent generation", () => {
  const readOnly = up.slice(
    up.indexOf("CREATE FUNCTION mindtrace_auth.read_envelope"),
    up.indexOf("CREATE FUNCTION mindtrace_auth.create_session_envelope"),
  );
  expect(readOnly).not.toMatch(
    /\b(UPDATE\s+mindtrace|INSERT\s+INTO|DELETE\s+FROM)\b/,
  );
  expect(readOnly).not.toContain("claim_refresh");
  const rotate = up.slice(
    up.indexOf("CREATE FUNCTION mindtrace_auth.rotate_envelope"),
    up.indexOf("REVOKE ALL ON FUNCTION"),
  );
  expect(rotate).toContain(
    "generation=g AND envelope_version=v AND refresh_state='idle'",
  );
  expect(rotate).not.toContain("claim_refresh");
});
it("refresh completion fences operation, generation, envelope and session version", () => {
  expect(up).toContain(
    "operation_id=op AND generation=g AND envelope_version=v AND claimed_session_version=s.version",
  );
  expect(up).toContain("last_completed_operation=op");
  expect(up).toContain("FROM mindtrace_auth_gateway;");
  expect(up).toContain("FROM mindtrace_auth_worker;");
});
it("down is fixed-local, authorized, empty-auth only and RESTRICT, never automatic", () => {
  for (const text of [
    "mindtrace_schema_test",
    "127.0.0.1",
    "55432",
    "mindtrace.allow_session_rollback",
    "EXISTS(SELECT FROM mindtrace_auth.sessions)",
    "RESTRICT",
  ])
    expect(down).toContain(text);
  expect(down).not.toMatch(/\bCASCADE\b/);
  expect(down).not.toContain("DROP SCHEMA");
});
