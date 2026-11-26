// Test-only metadata probes. Never grant schema access just to inspect an ACL.
export const authTables = [
  "sessions",
  "session_credentials",
  "verification_challenges",
  "rate_limit_buckets",
] as const;
export type AuthTable = (typeof authTables)[number];
export type MetadataQuery = (
  text: string,
  values: unknown[],
) => Promise<{ rows: Record<string, unknown>[] }>;

export async function resolveAuthTableOids(
  adminQuery: MetadataQuery,
): Promise<Record<AuthTable, string>> {
  const result = {} as Record<AuthTable, string>;
  for (const table of authTables) {
    const rows = (
      await adminQuery(
        "SELECT c.oid::text AS oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='mindtrace_auth' AND c.relname=$1 AND c.relkind='r'",
        [table],
      )
    ).rows;
    if (
      rows.length !== 1 ||
      typeof rows[0].oid !== "string" ||
      !/^[1-9]\d{0,9}$/.test(rows[0].oid) ||
      BigInt(rows[0].oid) > 4294967295n
    )
      throw new Error("AUTH_TABLE_METADATA_REJECTED");
    result[table] = rows[0].oid;
  }
  return result;
}

export async function hasDirectAuthTableAccess(
  roleQuery: MetadataQuery,
  oid: string,
): Promise<boolean> {
  if (!/^[1-9]\d{0,9}$/.test(oid) || BigInt(oid) > 4294967295n)
    throw new Error("AUTH_TABLE_OID_REJECTED");
  const rows = (
    await roleQuery(
      "SELECT pg_catalog.has_table_privilege(current_user,$1::oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR pg_catalog.has_any_column_privilege(current_user,$1::oid,'SELECT,INSERT,UPDATE') AS direct_access",
      [oid],
    )
  ).rows;
  if (rows.length !== 1 || typeof rows[0].direct_access !== "boolean")
    throw new Error("AUTH_PRIVILEGE_METADATA_REJECTED");
  return rows[0].direct_access;
}
