import "server-only";
import { z, ZodError } from "zod";

import { supportedLocales } from "@/i18n/config";
import {
  CHINA_P2C_EXPORT_LIMITS,
  chinaMonthlyReportRequestSchema,
} from "@/lib/validation/china-reports-billing";
import type { ChinaLocalRuntime } from "@/server/auth/china/local-runtime";
import {
  ChinaAuthError,
  cookie,
  sessionCookie,
  type ChinaRequestSecurity,
} from "@/server/auth/china/security";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import type { AccountRepository } from "@/server/data/contracts/account";
import { PostgresError } from "@/server/data/postgres/errors";
import type { JournalContext } from "@/server/journal/china-service";
import {
  ChinaMonthlyReportError,
  type ChinaMonthlyReportService,
} from "./china-monthly-report-service";

export type ChinaMonthlyReportHttpErrorCode =
  | "UNAUTHENTICATED"
  | "CONSENT_REQUIRED"
  | "AI_CONSENT_REQUIRED"
  | "FEATURE_DISABLED"
  | "ENTITLEMENT_REQUIRED"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UNAVAILABLE";

export class ChinaMonthlyReportHttpError extends Error {
  constructor(readonly code: ChinaMonthlyReportHttpErrorCode) {
    super(code);
    this.name = "ChinaMonthlyReportHttpError";
  }
}

export type ChinaMonthlyReportServicePort = Pick<
  ChinaMonthlyReportService,
  "getReportOverview" | "generateMonthlyReport"
>;

export interface ChinaMonthlyReportRuntimeConfig {
  readonly service: ChinaMonthlyReportServicePort;
  readonly accounts: Pick<AccountRepository, "get">;
}

export interface ChinaMonthlyReportHttpDependencies {
  readonly service: ChinaMonthlyReportServicePort;
  readonly security: ChinaRequestSecurity;
  readonly access: (handle: string) => Promise<JournalContext>;
}

const MAX_BODY_BYTES = 16_384;
const BODY_TIMEOUT_MS = 5_000;

const resourceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

const postBodySchema = chinaMonthlyReportRequestSchema
  .extend({
    locale: z.enum(supportedLocales).optional(),
  })
  .strict();

const listLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(CHINA_P2C_EXPORT_LIMITS.maxMonthlyReports);

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      Pragma: "no-cache",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function errorCodeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
}

function postgresErrorCategory(error: unknown): string | undefined {
  if (error instanceof PostgresError) {
    return error.category;
  }
  if (
    error instanceof Error &&
    error.name === "PostgresError" &&
    "category" in error &&
    typeof error.category === "string"
  ) {
    return error.category;
  }
  return undefined;
}

function hasSessionCookie(request: Request): boolean {
  const raw = request.headers.get("cookie") ?? "";
  if (raw.length > 8192) {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }
  return raw
    .split(";")
    .map((item) => item.trim())
    .some((item) => item.startsWith(`${sessionCookie}=`));
}

function verifyGetRequest(
  request: Request,
  security: ChinaRequestSecurity,
): string {
  const requestOrigin = new URL(request.url).origin;
  const originHeader = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");

  if (
    requestOrigin !== security.origin ||
    (originHeader !== null && originHeader !== security.origin) ||
    (fetchSite !== null && fetchSite !== "same-origin")
  ) {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }

  if (!hasSessionCookie(request)) {
    throw new ChinaMonthlyReportHttpError("UNAUTHENTICATED");
  }

  try {
    return cookie(request, sessionCookie);
  } catch {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }
}

function verifyPostRequest(
  request: Request,
  security: ChinaRequestSecurity,
): string {
  try {
    security.requireOrigin(request);
  } catch {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }

  if (!hasSessionCookie(request)) {
    throw new ChinaMonthlyReportHttpError("UNAUTHENTICATED");
  }

  let handle: string;
  try {
    handle = cookie(request, sessionCookie);
  } catch {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }

  try {
    security.verify(request, handle, "session");
  } catch {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }

  return handle;
}

export async function readChinaMonthlyReportBody(
  request: Request,
): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }

  const reader = request.body?.getReader();
  if (!reader) {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;

  try {
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(new ChinaMonthlyReportHttpError("INVALID_REQUEST"));
      timer = setTimeout(abort, BODY_TIMEOUT_MS);
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) {
        abort();
      }
    });

    const read = async () => {
      let size = 0;
      const chunks: Uint8Array[] = [];
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > MAX_BODY_BYTES) {
          throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
        }
        chunks.push(chunk.value);
      }
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      ) as unknown;
    };

    return await Promise.race([read(), interrupted]);
  } catch {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  } finally {
    clearTimeout(timer);
    if (abort) {
      request.signal.removeEventListener("abort", abort);
    }
    void reader.cancel().catch(() => {});
  }
}

function parseGetQuery(request: Request): {
  readonly reportId?: string;
  readonly limit?: number;
} {
  const url = new URL(request.url);
  for (const key of url.searchParams.keys()) {
    if (key !== "reportId" && key !== "limit") {
      throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
    }
  }

  const rawReportId = url.searchParams.get("reportId");
  const rawLimit = url.searchParams.get("limit");

  if (
    url.searchParams.getAll("reportId").length > 1 ||
    url.searchParams.getAll("limit").length > 1
  ) {
    throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
  }

  const reportId =
    rawReportId !== null ? resourceIdSchema.parse(rawReportId) : undefined;

  let limit: number | undefined;
  if (rawLimit !== null) {
    if (!/^\d{1,4}$/.test(rawLimit)) {
      throw new ChinaMonthlyReportHttpError("INVALID_REQUEST");
    }
    limit = listLimitSchema.parse(Number(rawLimit));
  }

  return { reportId, limit };
}

function mapHttpError(error: unknown): {
  readonly code: ChinaMonthlyReportHttpErrorCode;
  readonly status: number;
} {
  if (error instanceof ChinaMonthlyReportHttpError) {
    const statusMap: Readonly<Record<ChinaMonthlyReportHttpErrorCode, number>> =
      {
        UNAUTHENTICATED: 401,
        CONSENT_REQUIRED: 403,
        AI_CONSENT_REQUIRED: 403,
        FEATURE_DISABLED: 403,
        ENTITLEMENT_REQUIRED: 403,
        INVALID_REQUEST: 400,
        NOT_FOUND: 404,
        CONFLICT: 409,
        UNAVAILABLE: 503,
      };
    return { code: error.code, status: statusMap[error.code] };
  }

  if (
    error instanceof ChinaMonthlyReportError ||
    (error instanceof Error && error.name === "ChinaMonthlyReportError")
  ) {
    const code = errorCodeOf(error);
    switch (code) {
      case "PRODUCT_ACCESS_REQUIRED":
        return { code: "CONSENT_REQUIRED", status: 403 };
      case "AI_CONSENT_REQUIRED":
        return { code: "AI_CONSENT_REQUIRED", status: 403 };
      case "FEATURE_DISABLED":
        return { code: "FEATURE_DISABLED", status: 403 };
      case "ENTITLEMENT_REQUIRED":
        return { code: "ENTITLEMENT_REQUIRED", status: 403 };
      case "INVALID_REQUEST":
        return { code: "INVALID_REQUEST", status: 400 };
      case "NOT_FOUND":
        return { code: "NOT_FOUND", status: 404 };
      case "CONFLICT":
        return { code: "CONFLICT", status: 409 };
    }
  }

  if (error instanceof ZodError) {
    return { code: "INVALID_REQUEST", status: 400 };
  }

  if (
    (error instanceof ChinaAuthError ||
      (error instanceof Error && error.name === "ChinaAuthError")) &&
    errorCodeOf(error) === "INVALID"
  ) {
    return { code: "INVALID_REQUEST", status: 400 };
  }

  const pgCategory = postgresErrorCategory(error);
  if (pgCategory === "invalid_data") {
    return { code: "INVALID_REQUEST", status: 400 };
  }
  if (pgCategory === "conflict") {
    return { code: "CONFLICT", status: 409 };
  }
  if (pgCategory === "permission") {
    return { code: "UNAUTHENTICATED", status: 401 };
  }

  return { code: "UNAVAILABLE", status: 503 };
}

export async function handleChinaMonthlyReport(
  request: Request,
  dependencies: ChinaMonthlyReportHttpDependencies,
): Promise<Response> {
  try {
    if (request.method === "GET") {
      const handle = verifyGetRequest(request, dependencies.security);
      const query = parseGetQuery(request);
      const trusted = await dependencies.access(handle);
      const overview = await dependencies.service.getReportOverview(
        trusted,
        query,
      );
      return jsonResponse({ data: overview }, 200);
    }

    if (request.method === "POST") {
      const handle = verifyPostRequest(request, dependencies.security);
      const trusted = await dependencies.access(handle);
      const body = await readChinaMonthlyReportBody(request);
      const parsed = postBodySchema.parse(body);
      const result = await dependencies.service.generateMonthlyReport(
        trusted,
        parsed.periodEnd ? { periodEnd: parsed.periodEnd } : {},
        { locale: parsed.locale },
      );
      return jsonResponse(
        { data: result },
        result.created && result.status === "ready" ? 201 : 200,
      );
    }

    return jsonResponse({ error: { code: "INVALID_REQUEST" } }, 405, {
      Allow: "GET, POST",
    });
  } catch (error) {
    const mapped = mapHttpError(error);
    return jsonResponse({ error: { code: mapped.code } }, mapped.status);
  }
}

function createRuntimeAccessResolver(
  runtime: ChinaLocalRuntime,
  accounts: Pick<AccountRepository, "get">,
): (handle: string) => Promise<JournalContext> {
  return async (handle) => {
    let access;
    try {
      access = await runtime.flow.service.access(handle);
    } catch (error) {
      if (
        errorCodeOf(error) === "INVALID" ||
        errorCodeOf(error) === "REJECTED"
      ) {
        throw new ChinaMonthlyReportHttpError("UNAUTHENTICATED");
      }
      throw error;
    }

    if (!access.hasProductAccess) {
      throw new ChinaMonthlyReportHttpError("CONSENT_REQUIRED");
    }

    const account = await accounts.get(access.scope);
    if (!account || account.status !== "active") {
      throw new ChinaMonthlyReportHttpError("UNAUTHENTICATED");
    }

    return { scope: access.scope, timeZone: account.timeZone };
  };
}

export async function chinaMonthlyReportRoute(
  request: Request,
): Promise<Response> {
  let runtime: ChinaLocalRuntime | null;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return jsonResponse({ error: { code: "UNAVAILABLE" } }, 503);
  }
  if (!runtime?.monthlyReports) {
    return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
  }

  return handleChinaMonthlyReport(request, {
    service: runtime.monthlyReports.service,
    security: runtime.flow.security,
    access: createRuntimeAccessResolver(
      runtime,
      runtime.monthlyReports.accounts,
    ),
  });
}
