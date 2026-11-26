import "server-only";
import { createHash } from "node:crypto";
import {
  journalCursorSchema,
  validateCursorScope,
  type JournalCursor,
  type JournalRecord,
} from "../contracts/journal";
import {
  DataContractError,
  userScopeSchema,
  type UserScope,
} from "../contracts/shared";
import { parseRepositoryData } from "./repository-data";

function ownerFingerprint(scope: UserScope): string {
  return createHash("sha256")
    .update("mindtrace:postgres:journal:v3\0")
    .update(scope.appUserId)
    .digest("hex")
    .slice(0, 32);
}

export function encodeJournalCursor(
  scope: UserScope,
  entry: Pick<JournalRecord, "id" | "occurredAt" | "createdAt">,
): string {
  const owner = parseRepositoryData(userScopeSchema, scope);
  const data = parseRepositoryData(journalCursorSchema, {
    version: 3,
    backend: "postgres",
    ownerScope: ownerFingerprint(owner),
    occurredAt: entry.occurredAt,
    createdAt: entry.createdAt,
    entryId: entry.id,
  });
  return Buffer.from(JSON.stringify(data), "utf8").toString("base64url");
}

export function decodeJournalCursor(
  scope: UserScope,
  value: string,
): JournalCursor {
  const owner = parseRepositoryData(userScopeSchema, scope);
  try {
    if (
      typeof value !== "string" ||
      value.length < 1 ||
      value.length > 2048 ||
      !/^[A-Za-z0-9_-]+$/.test(value)
    )
      throw new Error();
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value) throw new Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const data = validateCursorScope(JSON.parse(text), {
      backend: "postgres",
      ownerScope: ownerFingerprint(owner),
    });
    parseRepositoryData(journalCursorSchema, data);
    // Only the canonical envelope emitted above is accepted, including no duplicate keys.
    if (JSON.stringify(data) !== text) throw new Error();
    return data;
  } catch {
    throw new DataContractError("INVALID_CURSOR");
  }
}
