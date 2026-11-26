import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync("scripts/test-postgres-concurrency.ps1", "utf8");

// Static safeguards only. No psql, credentials, sockets, database or server process.
describe("local PostgreSQL concurrent test tool source safeguards", () => {
  it("requires explicit authorization before credentials or process creation", () => {
    const gate = source.indexOf("if (-not $AuthorizeLocalDatabase)");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(source.indexOf("Get-Acl"));
    expect(gate).toBeLessThan(source.indexOf("[Diagnostics.Process]::Start"));
  });
  it("pins loopback, port, database, engine version and existing migration checksum", () => {
    expect(source).toContain("-h 127.0.0.1 -p 55432");
    expect(source).toContain("-d mindtrace_schema_test");
    expect(source).toContain("SCHEMA_CHECKSUM_CONFIRMED");
    expect(source).toContain("server_version_num");
    expect(source).toContain("EMPTY_FIXTURE_DATABASE");
    expect(source).not.toContain("DATABASE_URL");
  });
  it("uses separate real app and identity logins, never superuser SET ROLE impersonation", () => {
    expect(source).toContain("$one=Open-Session 'mindtrace_local_app_test'");
    expect(source).toContain("$two=Open-Session 'mindtrace_local_app_test'");
    expect(source).toContain(
      "$idOne=Open-Session 'mindtrace_local_identity_test'",
    );
    expect(source).toContain(
      "$idTwo=Open-Session 'mindtrace_local_identity_test'",
    );
    expect(source).toContain("current_user=session_user");
    expect(source).toContain("NOT rolsuper AND NOT rolbypassrls");
  });
  it("uses protected credentials only in the child environment, never CLI or logs", () => {
    expect(source).toContain(
      "$info.EnvironmentVariables['PGPASSFILE']=$Passfile",
    );
    expect(source).toContain("PASSFILE_TOO_BROAD");
    expect(source).toContain("PASSFILE_LINK_REJECTED");
    expect(source).not.toMatch(
      /PGPASSWORD\s*=|ReadAllText\(\$Passfile|Get-Content.*\$Passfile/,
    );
    const argumentsLine = source
      .split("\n")
      .find((line) => line.includes("$info.Arguments="));
    expect(argumentsLine).toContain("-w");
    expect(argumentsLine).toContain("ON_ERROR_STOP=1");
    expect(argumentsLine).not.toMatch(/password|Passfile/i);
  });
  it("observes actual blocker PIDs instead of treating elapsed sleep as proof of concurrency", () => {
    expect(source).toContain("pg_blocking_pids");
    expect(source).toContain("EXPECTED_LOCK_WAIT_NOT_OBSERVED");
    expect(source.match(/Wait-Blocked \$admin/g)).toHaveLength(2);
    expect(source).not.toContain("pg_sleep");
  });
  it.each([
    "OTHER_OWNER_HIDDEN",
    "OTHER_OWNER_UPDATE_DENIED",
    "OTHER_OWNER_DELETE_DENIED",
    "OTHER_OWNER_INSERT_DENIED",
    "IDENTITY_INSERT_DENIED",
    "IDENTITY_REBIND_DENIED",
    "OWNER_ROLE_DENIED",
    "IDENTITY_ROLE_DENIED",
    "RLS_DISABLE_DOES_NOT_BYPASS",
    "OWN_IDENTITY_READ_ALLOWED_BY_EXISTING_POLICY",
  ])("includes isolation check %s", (marker) => {
    expect(source).toContain(marker);
  });
  it("asserts revision, both edits, unique conflict and rollback of the losing account", () => {
    expect(source).toContain("revision=3 AND mood=6 AND stress=7");
    expect(source).toContain("$idTwo.Process.ExitCode -ne 3");
    expect(source).toContain("23505");
    expect(source).toContain("NO_ORPHAN_LOSING_ACCOUNT");
  });
  it("reuses one backend across users, commit, rollback and deliberately stale session context", () => {
    for (const marker of [
      "COMMIT_CONTEXT_CLEARED",
      "REUSED_CONNECTION_IS_B",
      "ROLLBACK_CONTEXT_CLEARED",
      "STALE_SESSION_CONTEXT_REJECTED",
    ])
      expect(source).toContain(marker);
    expect(source).toContain("RealDriverPoolTested=$false");
  });
  it("bounds connect, statements, locks, responses, suite duration and client teardown", () => {
    for (const marker of [
      "PGCONNECT_TIMEOUT",
      "statement_timeout='12s'",
      "lock_timeout='10s'",
      "15000",
      "5000",
      "180000",
      "WaitForExit(3000)",
    ])
      expect(source).toContain(marker);
    expect(source).toContain("CreateNoWindow=$true");
    expect(source).toContain("$session.Process.Kill()");
  });
  it("preserves failures, only cleans its fixture IDs on success, and never manages the server", () => {
    expect(source).toContain("WHERE app_user_id IN ('$a','$b','$raceA')");
    expect(source.indexOf("FIXTURES_REMOVED")).toBeLessThan(
      source.indexOf("} catch {\n  $result.Error"),
    );
    expect(source).toContain("CLIENT_CLEANUP_UNCONFIRMED");
    expect(source).not.toMatch(
      /pg_ctl|initdb|DROP DATABASE|DROP ROLE|CREATE ROLE|TRUNCATE|migrations.*down/,
    );
    expect(source).not.toMatch(
      /Event[^\n]*\$stderr|Event[^\n]*\$sql|Event[^\n]*\$Passfile/,
    );
  });
});
