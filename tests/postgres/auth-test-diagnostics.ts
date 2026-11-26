const allowedStates = new Set([
  "23503",
  "23505",
  "23514",
  "28000",
  "28P01",
  "40001",
  "42501",
  "22023",
  "55P03",
  "57014",
]);

export function classifyAuthTestSqlState(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  return typeof code === "string" && allowedStates.has(code) ? code : "OTHER";
}
