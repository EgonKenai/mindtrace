import "server-only";
import { z } from "zod";

import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import {
  ChinaAuthError,
  cookie,
  sessionCookie,
  type ChinaRequestSecurity,
} from "@/server/auth/china/security";
import { userScopeSchema } from "@/server/data/contracts/shared";

import {
  CHINA_EXPORT_LIMITS,
  chinaExportRequestSchema,
  ChinaExportSchemaError,
} from "./china-export-schema";
import {
  ChinaExportServiceError,
  type ChinaExportResult,
  type VerifiedChinaExportPrincipal,
} from "./china-export-service";

export interface AccountExportServicePort {
  exportAccountData(
    principal: VerifiedChinaExportPrincipal,
    requestInput?: unknown,
    signal?: AbortSignal,
  ): Promise<ChinaExportResult>;
}

export type ChinaExportHttpErrorCode =
  | "UNAUTHENTICATED"
  | "RECENT_AUTH_REQUIRED"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "ACCOUNT_NOT_FOUND"
  | "ACCOUNT_NOT_ACTIVE"
  | "EXPORT_LIMIT_EXCEEDED"
  | "EXPORT_PAYLOAD_TOO_LARGE"
  | "UNAVAILABLE";

export class ChinaExportHttpError extends Error {
  constructor(readonly code: ChinaExportHttpErrorCode) {
    super(code);
    this.name = "ChinaExportHttpError";
  }
}

export interface ChinaExportHttpDependencies {
  readonly service: AccountExportServicePort;
  readonly security: ChinaRequestSecurity;
  readonly resolvePrincipal: (
    sessionHandle: string,
  ) => Promise<VerifiedChinaExportPrincipal>;
  readonly bodyTimeoutMs?: number;
}

export interface ChinaExportRuntimeConfig {
  readonly service: AccountExportServicePort;
  readonly resolvePrincipal?: ChinaExportHttpDependencies["resolvePrincipal"];
}

const principalSchema = z
  .object({
    scope: userScopeSchema,
    authenticatedAtSeconds: z.number().int().min(0).max(253402300799),
  })
  .strict();

const bodyTimeoutSchema = z
  .number()
  .int()
  .min(1)
  .max(CHINA_EXPORT_LIMITS.requestBodyTimeoutMs);

const safeFilenamePattern = /^[a-zA-Z0-9-]+\.json$/;

function jsonErrorResponse(
  code: ChinaExportHttpErrorCode,
  status: number,
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
    Vary: "Cookie",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value);
  }
  return new Response(JSON.stringify({ error: { code } }), { status, headers });
}

function exportDownloadResponse(result: ChinaExportResult): Response {
  if (
    typeof result.filename !== "string" ||
    result.filename.length > CHINA_EXPORT_LIMITS.maxFilenameLength ||
    !safeFilenamePattern.test(result.filename) ||
    result.contentType !== "application/json; charset=utf-8" ||
    typeof result.json !== "string" ||
    Buffer.byteLength(result.json, "utf8") > CHINA_EXPORT_LIMITS.maxPayloadBytes
  ) {
    throw new ChinaExportHttpError("UNAVAILABLE");
  }

  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="${result.filename}"`,
    "Cache-Control": "private, no-store",
    Vary: "Cookie",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
  });

  return new Response(result.json, { status: 200, headers });
}

function hasSessionCookie(request: Request): boolean {
  const raw = request.headers.get("cookie") ?? "";
  if (raw.length > 8192) {
    throw new ChinaAuthError("INVALID");
  }
  return raw
    .split(";")
    .map((item) => item.trim())
    .some((item) => item.startsWith(`${sessionCookie}=`));
}

async function readBoundedExportJson(
  request: Request,
  timeoutMs: number,
): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    throw new ChinaExportHttpError("INVALID_REQUEST");
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new ChinaExportHttpError("INVALID_REQUEST");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(new ChinaExportHttpError("INVALID_REQUEST"));
      timer = setTimeout(abort, timeoutMs);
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
        if (size > CHINA_EXPORT_LIMITS.maxRequestBodyBytes) {
          throw new ChinaExportHttpError("INVALID_REQUEST");
        }
        chunks.push(chunk.value);
      }
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      ) as unknown;
    };
    return await Promise.race([read(), interrupted]);
  } catch {
    throw new ChinaExportHttpError("INVALID_REQUEST");
  } finally {
    clearTimeout(timer);
    if (abort) request.signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
  }
}

function namedErrorCode(error: unknown, expectedName: string): string | null {
  if (
    !(error instanceof Error) ||
    error.name !== expectedName ||
    !("code" in error) ||
    typeof error.code !== "string"
  ) {
    return null;
  }
  return error.code;
}

function mapErrorToHttp(error: unknown): {
  readonly code: ChinaExportHttpErrorCode;
  readonly status: number;
} {
  if (error instanceof ChinaExportHttpError) {
    const statusMap: Readonly<Record<ChinaExportHttpErrorCode, number>> = {
      UNAUTHENTICATED: 401,
      RECENT_AUTH_REQUIRED: 403,
      INVALID_REQUEST: 400,
      NOT_FOUND: 404,
      ACCOUNT_NOT_FOUND: 404,
      ACCOUNT_NOT_ACTIVE: 403,
      EXPORT_LIMIT_EXCEEDED: 413,
      EXPORT_PAYLOAD_TOO_LARGE: 413,
      UNAVAILABLE: 503,
    };
    return { code: error.code, status: statusMap[error.code] };
  }
  const authCode =
    error instanceof ChinaAuthError
      ? error.code
      : namedErrorCode(error, "ChinaAuthError");
  if (authCode !== null) {
    return authCode === "INVALID"
      ? { code: "INVALID_REQUEST", status: 400 }
      : { code: "UNAVAILABLE", status: 503 };
  }
  const serviceCode =
    error instanceof ChinaExportServiceError
      ? error.code
      : namedErrorCode(error, "ChinaExportServiceError");
  if (serviceCode !== null) {
    switch (serviceCode) {
      case "INVALID_REQUEST":
        return { code: "INVALID_REQUEST", status: 400 };
      case "UNAUTHENTICATED":
        return { code: "UNAUTHENTICATED", status: 401 };
      case "RECENT_AUTH_REQUIRED":
        return { code: "RECENT_AUTH_REQUIRED", status: 403 };
      case "ACCOUNT_NOT_ACTIVE":
        return { code: "ACCOUNT_NOT_ACTIVE", status: 403 };
      case "ACCOUNT_NOT_FOUND":
        return { code: "ACCOUNT_NOT_FOUND", status: 404 };
      case "EXPORT_LIMIT_EXCEEDED":
        return { code: "EXPORT_LIMIT_EXCEEDED", status: 413 };
      case "EXPORT_PAYLOAD_TOO_LARGE":
        return { code: "EXPORT_PAYLOAD_TOO_LARGE", status: 413 };
      default:
        return { code: "UNAVAILABLE", status: 503 };
    }
  }
  const schemaCode =
    error instanceof ChinaExportSchemaError
      ? error.code
      : namedErrorCode(error, "ChinaExportSchemaError");
  if (schemaCode !== null) {
    switch (schemaCode) {
      case "EXPORT_LIMIT_EXCEEDED":
        return { code: "EXPORT_LIMIT_EXCEEDED", status: 413 };
      case "EXPORT_PAYLOAD_TOO_LARGE":
        return { code: "EXPORT_PAYLOAD_TOO_LARGE", status: 413 };
      default:
        return { code: "UNAVAILABLE", status: 503 };
    }
  }
  return { code: "UNAVAILABLE", status: 503 };
}

export async function handleChinaAccountExport(
  request: Request,
  dependencies: ChinaExportHttpDependencies,
): Promise<Response> {
  try {
    if (request.method !== "POST") {
      return jsonErrorResponse("INVALID_REQUEST", 405, { Allow: "POST" });
    }

    dependencies.security.requireOrigin(request);
    if (!hasSessionCookie(request)) {
      throw new ChinaExportHttpError("UNAUTHENTICATED");
    }

    const handle = cookie(request, sessionCookie);
    dependencies.security.verify(request, handle, "session");

    const timeoutResult = bodyTimeoutSchema.safeParse(
      dependencies.bodyTimeoutMs ?? CHINA_EXPORT_LIMITS.requestBodyTimeoutMs,
    );
    if (!timeoutResult.success) {
      throw new ChinaExportHttpError("UNAVAILABLE");
    }

    const rawPrincipal = await dependencies.resolvePrincipal(handle);
    const parsedPrincipal = principalSchema.safeParse(rawPrincipal);
    if (!parsedPrincipal.success) {
      throw new ChinaExportHttpError("UNAUTHENTICATED");
    }

    const rawBody = await readBoundedExportJson(request, timeoutResult.data);
    const parsedBody = chinaExportRequestSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw new ChinaExportHttpError("INVALID_REQUEST");
    }

    const result = await dependencies.service.exportAccountData(
      parsedPrincipal.data,
      parsedBody.data,
      request.signal,
    );

    return exportDownloadResponse(result);
  } catch (error) {
    const mapped = mapErrorToHttp(error);
    return jsonErrorResponse(mapped.code, mapped.status);
  }
}

function errorCodeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
}

function parseAuthenticatedAtSeconds(raw: string): number | null {
  const normalized = raw
    .trim()
    .replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T")
    .replace(/([+-]\d{2})$/, "$1:00");
  const parsedMs = Date.parse(normalized);
  if (!Number.isFinite(parsedMs) || parsedMs < 0) {
    return null;
  }
  return Math.floor(parsedMs / 1000);
}

export async function chinaAccountExportRoute(
  request: Request,
): Promise<Response> {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return jsonErrorResponse("UNAVAILABLE", 503);
  }
  if (!runtime?.export) {
    return jsonErrorResponse("NOT_FOUND", 404);
  }
  let requestOrigin: string;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    return jsonErrorResponse("INVALID_REQUEST", 400);
  }
  if (requestOrigin !== runtime.origin) {
    return jsonErrorResponse("INVALID_REQUEST", 400);
  }

  const exportRuntime = runtime.export;
  const resolvePrincipal: ChinaExportHttpDependencies["resolvePrincipal"] =
    exportRuntime.resolvePrincipal ??
    (async (sessionHandle) => {
      let session;
      try {
        session = await runtime.flow.sessions.read(sessionHandle);
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === "REJECTED" || code === "INVALID_DATA") {
          throw new ChinaExportHttpError("UNAUTHENTICATED");
        }
        throw error;
      }
      if (!session) {
        throw new ChinaExportHttpError("UNAUTHENTICATED");
      }
      const authenticatedAtSeconds = parseAuthenticatedAtSeconds(
        session.authenticatedAt,
      );
      if (authenticatedAtSeconds === null) {
        throw new ChinaExportHttpError("UNAUTHENTICATED");
      }
      return {
        scope: userScopeSchema.parse({ appUserId: session.appUserId }),
        authenticatedAtSeconds,
      };
    });

  return handleChinaAccountExport(request, {
    service: exportRuntime.service,
    security: runtime.flow.security,
    resolvePrincipal,
  });
}
