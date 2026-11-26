import "server-only";
import type { z } from "zod";
import { PostgresError } from "./errors";

// UTF8 text cannot represent NUL or unpaired UTF16 surrogates. Never repair them.
function assertText(value: unknown): void {
  if (typeof value === "string") {
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code === 0 || (code >= 0xdc00 && code <= 0xdfff))
        throw new PostgresError("invalid_data");
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(++i);
        if (!(next >= 0xdc00 && next <= 0xdfff))
          throw new PostgresError("invalid_data");
      }
    }
  } else if (value && typeof value === "object") {
    for (const child of Object.values(value)) assertText(child);
  }
}

export function parseRepositoryData<T>(
  schema: z.ZodType<T>,
  input: unknown,
): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new PostgresError("invalid_data");
  assertText(result.data);
  return result.data;
}
