import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyAuthTestSqlState } from "../postgres/auth-test-diagnostics";

const source =
  readFileSync("scripts/run-postgres-auth-local.ps1", "utf8") +
  readFileSync("scripts/postgres-auth-launch-config.ps1", "utf8");
describe("interactive local auth launcher source guards (no database execution)", () => {
  it("preserves password-auth SQLSTATE without copying private exception details", () => {
    expect(
      classifyAuthTestSqlState({
        code: "28P01",
        message: "synthetic-secret-password",
      }),
    ).toBe("28P01");
    expect(
      classifyAuthTestSqlState({
        code: "untrusted-secret",
        message: "synthetic-secret-password",
      }),
    ).toBe("OTHER");
    expect(classifyAuthTestSqlState(null)).toBe("OTHER");
  });
  it("allows an explicit manifest-bound resume without altering existing passwords or roles", () => {
    expect(source).toContain("RESUME_OWNERSHIP_NOT_PROVEN");
    expect(source).toContain("RESUME_UNSAFE_ROLE");
    expect(source).toContain("RESUME_UNEXPECTED_MEMBERSHIP");
    expect(source).toContain("if ($ResumeRun) { continue }");
    expect(source).toContain("$prior.Stopped -ne $true");
    const behavior = readFileSync(
      "tests/postgres/auth-behavior.integration.test.ts",
      "utf8",
    );
    expect(behavior).toContain("preflightCheck = `login:${role}`");
    expect(behavior).toContain("failedPreflightCheck:");
  });
  it.each([
    "AuthorizeLocalDatabase",
    "127.0.0.1",
    "55432",
    "mindtrace_schema_test",
    "160016",
    "data_directory",
    "ON_ERROR_STOP=1",
  ])("pins safety gate %s", (gate) => expect(source).toContain(gate));
  it("does not read the password file or pass plaintext passwords on arguments", () => {
    expect(source).toContain('"\\password $name"');
    expect(source).toContain("-AsSecureString");
    expect(source).toContain("ZeroFreeBSTR");
    expect(source).not.toMatch(
      /(?:Get-Content|ReadAllText).*\$pass\b|\bPASSWORD\s*['"]|PGPASSWORD=/,
    );
  });
  it("requires an absent fixture role rather than overwriting existing roles", () => {
    expect(source).toContain("LOCAL_AUTH_EMPTY_STATE_OR_ROLE_CONFLICT");
    expect(source).not.toContain("ALTER ROLE");
    expect(source).toContain("$created.Add($name)");
  });
  it("preserves failed fixtures and stops the owned database in finally", () => {
    expect(
      source.indexOf(
        "if ($LASTEXITCODE -ne 0) { throw 'AUTH_BEHAVIOR_FAILED_PRESERVE_FIXTURES' }",
      ),
    ).toBeLessThan(source.indexOf("DROP ROLE $name"));
    expect(source).toContain("if ($started)");
    expect(source).toContain("stop -D $data -m fast -w");
    expect(source).not.toMatch(
      /TRUNCATE|DROP DATABASE|DROP SCHEMA|auth_storage\.down/,
    );
  });
  it("clears process secrets and overrides without changing persistent configuration", () => {
    expect(source).toContain("SetEnvironmentVariable($key,$null,'Process')");
    expect(source).not.toMatch(
      /SetEnvironmentVariable[^\n]*(?:'User'|'Machine')|setx\b/,
    );
    expect(source).toContain("log_parameter_max_length_on_error=0");
  });
});
