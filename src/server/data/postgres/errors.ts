import "server-only";

export type DatabaseFailure =
  | "configuration"
  | "permission"
  | "conflict"
  | "invalid_data"
  | "timeout"
  | "cancelled"
  | "connection"
  | "closed"
  | "transaction"
  | "outcome_unknown";

export class PostgresError extends Error {
  constructor(
    readonly category: DatabaseFailure,
    readonly sqlState?: "23505",
  ) {
    super(`POSTGRES_${category.toUpperCase()}`);
    this.name = "PostgresError";
  }
}

export function classifyDatabaseError(error: unknown): PostgresError {
  if (error instanceof PostgresError) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  if (code === "57014" || code === "55P03") return new PostgresError("timeout");
  if (code === "42501" || code === "28P01" || code === "28000")
    return new PostgresError("permission");
  if (code === "23505") return new PostgresError("conflict", "23505");
  if (code === "40001" || code === "40P01")
    return new PostgresError("conflict");
  if (
    typeof code === "string" &&
    (code.startsWith("22") || code.startsWith("23"))
  )
    return new PostgresError("invalid_data");
  if (
    typeof code === "string" &&
    /^(08|57P|ECONN|ETIMEDOUT|ENOTFOUND|EPIPE)/.test(code)
  )
    return new PostgresError("connection");
  // pg's client-side read deadline has no SQLSTATE. Never return its message.
  if (error instanceof Error && error.message === "Query read timeout")
    return new PostgresError("timeout");
  return new PostgresError("transaction");
}

export type DatabaseDiagnostic = Readonly<{
  event: "postgres_failure";
  phase: "idle" | "transaction" | "close";
  category: DatabaseFailure;
}>;
export type DatabaseLogger = (record: DatabaseDiagnostic) => void;

export function reportDatabaseFailure(
  logger: DatabaseLogger,
  phase: DatabaseDiagnostic["phase"],
  error: PostgresError,
): void {
  try {
    logger({ event: "postgres_failure", phase, category: error.category });
  } catch {
    /* Observability must not prevent rollback or connection release. */
  }
}
