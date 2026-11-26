import { expect, it, vi } from "vitest";
import {
  authTables,
  hasDirectAuthTableAccess,
  resolveAuthTableOids,
  type MetadataQuery,
} from "../postgres/session-preflight";

it("resolves only the four fixed authentication tables through administrator metadata", async () => {
  const admin = vi
    .fn<MetadataQuery>()
    .mockResolvedValue({ rows: [{ oid: "17001" }] });
  expect(await resolveAuthTableOids(admin)).toEqual(
    Object.fromEntries(authTables.map((t) => [t, "17001"])),
  );
  expect(admin.mock.calls.map(([, values]) => values)).toEqual(
    authTables.map((t) => [t]),
  );
  for (const [sql] of admin.mock.calls) {
    expect(sql).toContain("n.nspname='mindtrace_auth'");
    expect(sql).toContain("pg_catalog.pg_class");
    expect(sql).not.toContain("GRANT");
  }
});
it("reproduces the name-resolution denial and probes the restricted connection using OID instead", async () => {
  const restricted = vi
    .fn<MetadataQuery>()
    .mockImplementation(async (sql, values) => {
      if (
        values.some(
          (v) => typeof v === "string" && v.startsWith("mindtrace_auth."),
        )
      )
        throw Object.assign(new Error("synthetic-schema-denial"), {
          code: "42501",
        });
      expect(sql).toContain("current_user,$1::oid");
      return { rows: [{ direct_access: false }] };
    });
  await expect(
    restricted("SELECT has_table_privilege(current_user,$1,'SELECT')", [
      "mindtrace_auth.sessions",
    ]),
  ).rejects.toMatchObject({ code: "42501" });
  expect(await hasDirectAuthTableAccess(restricted, "17001")).toBe(false);
  expect(restricted.mock.calls[1][1]).toEqual(["17001"]);
  expect(restricted.mock.calls[1][0]).toContain("has_any_column_privilege");
});
it("never converts an unexpected grant into false or substitutes an administrator identity", async () => {
  const query = vi
    .fn<MetadataQuery>()
    .mockResolvedValue({ rows: [{ direct_access: true }] });
  expect(await hasDirectAuthTableAccess(query, "17001")).toBe(true);
  expect(query.mock.calls[0][0]).toContain("current_user");
  expect(query.mock.calls[0][0]).not.toContain("postgres");
});
it.each([
  [],
  [{ oid: null }],
  [{ oid: "mindtrace_auth.sessions" }],
  [{ oid: "4294967296" }],
  [{ oid: "1" }, { oid: "2" }],
])("rejects missing or malformed catalog OIDs", async (...rows) => {
  const admin = vi
    .fn<MetadataQuery>()
    .mockResolvedValue({ rows: rows as Record<string, unknown>[] });
  await expect(resolveAuthTableOids(admin)).rejects.toThrow(
    "AUTH_TABLE_METADATA_REJECTED",
  );
});
it("rejects arbitrary path/SQL and non-boolean privilege results", async () => {
  const query = vi
    .fn<MetadataQuery>()
    .mockResolvedValue({ rows: [{ direct_access: "false" }] });
  for (const oid of [
    "mindtrace_auth.sessions",
    "1;GRANT ALL",
    "0",
    "4294967296",
  ])
    await expect(hasDirectAuthTableAccess(query, oid)).rejects.toThrow(
      "AUTH_TABLE_OID_REJECTED",
    );
  expect(query).not.toHaveBeenCalled();
  await expect(hasDirectAuthTableAccess(query, "17001")).rejects.toThrow(
    "AUTH_PRIVILEGE_METADATA_REJECTED",
  );
});
it("propagates real query failure for the suite's safe SQLSTATE recorder; no retries or logging", async () => {
  const error = Object.assign(new Error("synthetic-private-message"), {
    code: "42501",
  });
  const query = vi.fn<MetadataQuery>().mockRejectedValue(error);
  const log = vi.spyOn(console, "log"),
    stderr = vi.spyOn(console, "error");
  await expect(hasDirectAuthTableAccess(query, "17001")).rejects.toBe(error);
  expect(query).toHaveBeenCalledOnce();
  expect(log).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
});
