import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Only dot-source PURE helpers. Never run the database launcher or invoke psql.
const helper = resolve("scripts/postgres-auth-launch-config.ps1");
const helperText = readFileSync(helper, "utf8");
// Non-Windows CI still checks the literal templates/map, without installing a
// PowerShell runtime or claiming it executed PowerShell. Windows uses real PS 5.1.
const template = /\$template=@'\r?\n([\s\S]*?)\r?\n'@/.exec(
  helperText.slice(
    helperText.indexOf("function Get-MindTraceAuthPreflightSql"),
  ),
)?.[1];
const roleSql = /return @'\r?\n([\s\S]*?)\r?\n'@/.exec(helperText)?.[1];
if (!template || !roleSql) throw new Error("PURE_HELPER_TEMPLATE_MISSING");
const generated =
  process.platform === "win32"
    ? (JSON.parse(
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `. '${helper.replace(/'/g, "''")}'; [ordered]@{Fresh=(Get-MindTraceAuthPreflightSql -Resume $false); Resume=(Get-MindTraceAuthPreflightSql -Resume $true); Roles=(Get-MindTraceAuthRoleCheckSql); Passwords=(Get-MindTraceAuthPasswordRoles)} | ConvertTo-Json -Depth 4 -Compress`,
          ],
          { encoding: "utf8", timeout: 15000 },
        ).replace(/^\uFEFF/, ""),
      ) as {
        Fresh: string;
        Resume: string;
        Roles: string;
        Passwords: Record<string, string>;
      })
    : {
        Fresh: template.replace("__REQUIRE_ABSENT__", "true"),
        Resume: template.replace("__REQUIRE_ABSENT__", "false"),
        Roles: roleSql,
        Passwords: Object.fromEntries(
          [...helperText.matchAll(/(MINDTRACE_PG_[A-Z_]+)='([a-z_]+)'/g)].map(
            (match) => [match[1], match[2]],
          ),
        ),
      };
const expected = {
  MINDTRACE_PG_TEST_ADMIN_PASSWORD: "postgres",
  MINDTRACE_PG_APP_PASSWORD: "mindtrace_local_app_test",
  MINDTRACE_PG_IDENTITY_PASSWORD: "mindtrace_local_identity_test",
  MINDTRACE_PG_AUTH_GATEWAY_PASSWORD: "mindtrace_local_auth_gateway_test",
  MINDTRACE_PG_AUTH_WORKER_PASSWORD: "mindtrace_local_auth_worker_test",
  MINDTRACE_PG_PUBLIC_PASSWORD: "mindtrace_local_public_test",
};
describe("Windows PowerShell pure SQL generation and password-role mapping", () => {
  it("generates fresh/resume paths differing only by a boolean policy literal", () => {
    expect(generated.Fresh).toContain(
      "OR (true AND EXISTS(SELECT FROM pg_roles",
    );
    expect(generated.Resume).toContain(
      "OR (false AND EXISTS(SELECT FROM pg_roles",
    );
    expect(generated.Fresh.replace("OR (true AND", "OR (false AND")).toBe(
      generated.Resume,
    );
    expect(generated.Resume).not.toContain("__REQUIRE_ABSENT__");
    expect(generated.Resume).toContain(
      "OR EXISTS(SELECT FROM mindtrace_auth.rate_limit_buckets)",
    );
  });
  it("avoids the unparenthesized CASE/THEN parsing ambiguity", () => {
    expect(generated.Roles).not.toMatch(/\bCASE\b/);
    expect(generated.Roles).toContain("expected_memberships:=ARRAY[]::text[];");
    expect(generated.Roles).toContain(
      "expected_memberships:=ARRAY[group_name];",
    );
    expect(generated.Roles).toContain(
      "IF actual_memberships IS DISTINCT FROM expected_memberships THEN",
    );
    expect(generated.Roles).toMatch(/END;\s*\$roles\$;$/);
  });
  it("checks attributes and exact membership for all three existing fixture roles", () => {
    for (const role of [
      "mindtrace_local_auth_gateway_test",
      "mindtrace_local_auth_worker_test",
      "mindtrace_local_public_test",
    ])
      expect(generated.Roles).toContain(role);
    expect(generated.Roles).toContain(
      "rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication",
    );
    expect(generated.Roles).toContain("RESUME_UNEXPECTED_MEMBERSHIP");
    expect(generated.Roles).not.toMatch(
      /CREATE ROLE|ALTER ROLE|GRANT|DROP ROLE/,
    );
  });
  it.each(Object.entries(expected))(
    "maps %s to exactly %s, never by ordinal position",
    (variable, role) => {
      expect(generated.Passwords[variable]).toBe(role);
      const source = readFileSync(
        "tests/postgres/auth-behavior.integration.test.ts",
        "utf8",
      );
      expect(source).toContain(role);
      expect(source).toContain(`"${variable}"`);
    },
  );
  it("prompt configuration contains no credentials and no new-role-only wording", () => {
    expect(generated.Passwords).toEqual(expected);
    const launcher = readFileSync(
      "scripts/run-postgres-auth-local.ps1",
      "utf8",
    );
    expect(launcher).toContain("SetEnvironmentVariable($key,$value,'Process')");
    expect(launcher).toContain('"Password for " + $passwords[$key]');
    expect(launcher).not.toContain("$preflight.Replace(");
  });
});
