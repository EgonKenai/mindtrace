import "server-only";
import { chinaStatistics } from "./china-statistics";
import { z, ZodError } from "zod";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import {
  cookie,
  sessionCookie,
  ChinaAuthError,
  type ChinaRequestSecurity,
} from "@/server/auth/china/security";
import type { JournalRepository } from "@/server/data/contracts/journal";
import { DataContractError } from "@/server/data/contracts/shared";
import { PostgresError } from "@/server/data/postgres/errors";
import {
  ChinaJournalService,
  ChinaJournalError,
  type JournalContext,
} from "./china-service";

const idSchema = z.string().min(1).max(128);
const identified = z.object({ entryId: idSchema }).strict();
const update = identified.extend({ input: z.unknown() }).strict();
// Injected trusted services can be compiled separately by Next. Never depend on
// cross-copy error class identity; only fixed server error codes are recognized.
const errorCode = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
const postgresErrorCategory = (error: unknown) =>
  error instanceof PostgresError
    ? error.category
    : error instanceof Error &&
        error.name === "PostgresError" &&
        "category" in error &&
        typeof error.category === "string"
      ? error.category
      : undefined;
const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      Pragma: "no-cache",
    },
  });

// A 5000-code-point journal needs up to 60KB when JSON escapes surrogate pairs.
// The auth body's 2KB cap is not suitable; enforce a separate bounded read.
export async function readChinaJournalBody(request: Request): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    throw new ChinaJournalError("INVALID_REQUEST");
  const reader = request.body?.getReader();
  if (!reader) throw new ChinaJournalError("INVALID_REQUEST");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(new ChinaJournalError("INVALID_REQUEST"));
      timer = setTimeout(abort, 5000);
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) abort();
    });
    const read = async () => {
      let size = 0;
      const chunks: Uint8Array[] = [];
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 65536) throw new ChinaJournalError("INVALID_REQUEST");
        chunks.push(chunk.value);
      }
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      ) as unknown;
    };
    return await Promise.race([read(), interrupted]);
  } catch {
    throw new ChinaJournalError("INVALID_REQUEST");
  } finally {
    clearTimeout(timer);
    if (abort) request.signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
  }
}
export async function handleChinaJournal(
  request: Request,
  action: string,
  dependencies: {
    repository: JournalRepository;
    security: ChinaRequestSecurity;
    access: (handle: string) => Promise<JournalContext>;
  },
) {
  try {
    if (
      !["create", "list", "get", "update", "delete", "statistics"].includes(
        action,
      )
    )
      return json({ error: { code: "NOT_FOUND" } }, 404);
    if (request.method !== "POST")
      return json({ error: { code: "INVALID_REQUEST" } }, 405);
    const handle = cookie(request, sessionCookie);
    try {
      dependencies.security.verify(request, handle, "session");
    } catch {
      throw new ChinaJournalError("INVALID_REQUEST");
    }
    const trusted = await dependencies.access(handle);
    const input = await readChinaJournalBody(request);
    const service = new ChinaJournalService(dependencies.repository);
    let data: unknown;
    switch (action) {
      case "statistics":
        data = await chinaStatistics(dependencies.repository, trusted, input);
        break;
      case "create":
        data = await service.create(trusted, input);
        break;
      case "list":
        data = await service.list(trusted, input);
        break;
      case "get":
        data = await service.get(trusted, identified.parse(input).entryId);
        break;
      case "delete":
        data = await service.delete(trusted, identified.parse(input).entryId);
        break;
      case "update": {
        const value = update.parse(input);
        data = await service.update(trusted, value.entryId, value.input);
        break;
      }
    }
    return json(
      {
        data: ["create", "get", "update"].includes(action)
          ? { entry: data }
          : data,
      },
      action === "create" ? 201 : 200,
    );
  } catch (error) {
    let code: ChinaJournalError["code"] = "UNAVAILABLE",
      status = 503;
    const pgCategory = postgresErrorCategory(error);
    if (error instanceof ChinaJournalError) {
      code = error.code;
      status = {
        UNAUTHENTICATED: 401,
        CONSENT_REQUIRED: 403,
        NOT_FOUND: 404,
        INVALID_REQUEST: 400,
        UNAVAILABLE: 503,
      }[code];
    } else if (
      error instanceof ZodError ||
      (error instanceof DataContractError && error.code === "INVALID_CURSOR") ||
      errorCode(error) === "INVALID_CURSOR" ||
      pgCategory === "invalid_data"
    ) {
      code = "INVALID_REQUEST";
      status = 400;
    } else if (
      (error instanceof ChinaAuthError ||
        (error instanceof Error && error.name === "ChinaAuthError")) &&
      errorCode(error) === "INVALID"
    ) {
      code = "INVALID_REQUEST";
      status = 400;
    } else if (pgCategory === "permission") {
      code = "UNAUTHENTICATED";
      status = 401;
    }
    return json({ error: { code } }, status);
  }
}
export async function chinaJournalRoute(request: Request, action: string) {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return json({ error: { code: "UNAVAILABLE" } }, 503);
  }
  if (!runtime?.journal) return json({ error: { code: "NOT_FOUND" } }, 404);
  const journal = runtime.journal;
  return handleChinaJournal(request, action, {
    repository: journal.repository,
    security: runtime.flow.security,
    access: async (handle) => {
      let access;
      try {
        access = await runtime.flow.service.access(handle);
      } catch (error) {
        if (errorCode(error) === "INVALID" || errorCode(error) === "REJECTED")
          throw new ChinaJournalError("UNAUTHENTICATED");
        throw error;
      }
      if (!access.hasProductAccess)
        throw new ChinaJournalError("CONSENT_REQUIRED");
      const account = await journal.accounts.get(access.scope);
      if (!account || account.status !== "active")
        throw new ChinaJournalError("UNAUTHENTICATED");
      return { scope: access.scope, timeZone: account.timeZone };
    },
  });
}
