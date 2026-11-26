import "server-only";
import { z } from "zod";

import {
  ChinaAuthError,
  cookie,
  sessionCookie,
  setCookie,
  type ChinaRequestSecurity,
} from "@/server/auth/china/security";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import {
  userScopeSchema,
  type UserScope,
} from "@/server/data/contracts/shared";

import {
  DeletionRepositoryError,
  deletionUuidSchema,
  type AccountDeletionStatus,
  type CancelDeletionResult,
  type RequestDeletionResult,
} from "./postgres-deletion-repository";

export interface AccountDeletionGatewayPort {
  requestDeletion(scope: UserScope): Promise<RequestDeletionResult>;
  cancelDeletion(
    scope: UserScope,
    deletionId: string,
  ): Promise<CancelDeletionResult>;
  getAccountDeletionStatus(scope: UserScope): Promise<AccountDeletionStatus>;
}

export interface VerifiedDeletionPrincipal {
  readonly scope: UserScope;
  readonly authenticatedAtSeconds: number;
}

export type ChinaDeletionAction = "status" | "request" | "cancel";

export type ChinaDeletionHttpErrorCode =
  | "UNAUTHENTICATED"
  | "RECENT_AUTH_REQUIRED"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "DELETION_REQUEST_REJECTED"
  | "DELETION_ALREADY_REQUESTED"
  | "DELETION_CANCEL_REJECTED"
  | "DELETION_CANCEL_CONFLICT"
  | "UNAVAILABLE";

export class ChinaDeletionHttpError extends Error {
  constructor(readonly code: ChinaDeletionHttpErrorCode) {
    super(code);
    this.name = "ChinaDeletionHttpError";
  }
}

export interface ChinaDeletionHttpDependencies {
  readonly gateway: AccountDeletionGatewayPort;
  readonly security: ChinaRequestSecurity;
  readonly resolvePrincipal: (
    sessionHandle: string,
    action: ChinaDeletionAction,
  ) => Promise<VerifiedDeletionPrincipal>;
  readonly nowSeconds?: () => number;
  readonly recentAuthWindowSeconds?: number;
}

export interface ChinaDeletionRuntimeConfig {
  readonly gateway: AccountDeletionGatewayPort;
  readonly resolvePrincipal?: ChinaDeletionHttpDependencies["resolvePrincipal"];
  readonly nowSeconds?: () => number;
  readonly recentAuthWindowSeconds?: number;
}

const MAX_BODY_BYTES = 2048;
const BODY_TIMEOUT_MS = 5000;
const DEFAULT_RECENT_AUTH_WINDOW_SECONDS = 300;

const requestDeletionBodySchema = z
  .object({
    confirmPermanentDeletion: z.literal(true),
  })
  .strict();

const cancelDeletionBodySchema = z
  .object({
    deletionId: deletionUuidSchema,
  })
  .strict();

const statusBodySchema = z.object({}).strict();

const principalSchema = z
  .object({
    scope: userScopeSchema,
    authenticatedAtSeconds: z.number().int().min(0).max(253402300799),
  })
  .strict();

const recentAuthWindowSchema = z.number().int().min(30).max(900);

function jsonResponse(
  data: unknown,
  status = 200,
  cookies: readonly string[] = [],
): Response {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
    Vary: "Cookie",
    Pragma: "no-cache",
  });
  for (const item of cookies) {
    headers.append("Set-Cookie", item);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

async function readBoundedDeletionJson(request: Request): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  ) {
    throw new ChinaDeletionHttpError("INVALID_REQUEST");
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new ChinaDeletionHttpError("INVALID_REQUEST");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(new ChinaDeletionHttpError("INVALID_REQUEST"));
      timer = setTimeout(abort, BODY_TIMEOUT_MS);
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
        if (size > MAX_BODY_BYTES) {
          throw new ChinaDeletionHttpError("INVALID_REQUEST");
        }
        chunks.push(chunk.value);
      }
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      ) as unknown;
    };
    return await Promise.race([read(), interrupted]);
  } catch {
    throw new ChinaDeletionHttpError("INVALID_REQUEST");
  } finally {
    clearTimeout(timer);
    if (abort) request.signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
  }
}

function assertRecentAuth(
  authenticatedAtSeconds: number,
  nowSeconds: number,
  windowSeconds: number,
): void {
  if (
    authenticatedAtSeconds > nowSeconds ||
    nowSeconds - authenticatedAtSeconds > windowSeconds
  ) {
    throw new ChinaDeletionHttpError("RECENT_AUTH_REQUIRED");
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
  readonly code: ChinaDeletionHttpErrorCode;
  readonly status: number;
} {
  if (error instanceof ChinaDeletionHttpError) {
    const statusMap: Readonly<Record<ChinaDeletionHttpErrorCode, number>> = {
      UNAUTHENTICATED: 401,
      RECENT_AUTH_REQUIRED: 403,
      INVALID_REQUEST: 400,
      NOT_FOUND: 404,
      DELETION_REQUEST_REJECTED: 403,
      DELETION_ALREADY_REQUESTED: 409,
      DELETION_CANCEL_REJECTED: 403,
      DELETION_CANCEL_CONFLICT: 409,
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
  const repositoryCode =
    error instanceof DeletionRepositoryError
      ? error.code
      : namedErrorCode(error, "DeletionRepositoryError");
  if (repositoryCode !== null) {
    switch (repositoryCode) {
      case "INVALID_ARGUMENT":
        return { code: "INVALID_REQUEST", status: 400 };
      case "REQUEST_REJECTED":
        return { code: "DELETION_REQUEST_REJECTED", status: 403 };
      case "TASK_ALREADY_ACTIVE":
        return { code: "DELETION_ALREADY_REQUESTED", status: 409 };
      case "CANCEL_REJECTED":
        return { code: "DELETION_CANCEL_REJECTED", status: 403 };
      case "CANCEL_CONFLICT":
        return { code: "DELETION_CANCEL_CONFLICT", status: 409 };
      default:
        return { code: "UNAVAILABLE", status: 503 };
    }
  }
  return { code: "UNAVAILABLE", status: 503 };
}

export async function handleChinaAccountDeletion(
  request: Request,
  action: string,
  dependencies: ChinaDeletionHttpDependencies,
): Promise<Response> {
  try {
    if (action !== "status" && action !== "request" && action !== "cancel") {
      return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
    }
    if (request.method !== "POST") {
      return jsonResponse({ error: { code: "INVALID_REQUEST" } }, 405);
    }

    const handle = cookie(request, sessionCookie);
    dependencies.security.verify(request, handle, "session");

    const rawPrincipal = await dependencies.resolvePrincipal(handle, action);
    const parsedPrincipal = principalSchema.safeParse(rawPrincipal);
    if (!parsedPrincipal.success) {
      throw new ChinaDeletionHttpError("UNAUTHENTICATED");
    }
    const principal = parsedPrincipal.data;

    const nowSeconds =
      dependencies.nowSeconds?.() ?? Math.floor(Date.now() / 1000);
    const windowResult = recentAuthWindowSchema.safeParse(
      dependencies.recentAuthWindowSeconds ??
        DEFAULT_RECENT_AUTH_WINDOW_SECONDS,
    );
    if (!windowResult.success) {
      throw new ChinaDeletionHttpError("UNAVAILABLE");
    }

    const rawBody = await readBoundedDeletionJson(request);

    if (action === "status") {
      const parsedBody = statusBodySchema.safeParse(rawBody);
      if (!parsedBody.success) {
        throw new ChinaDeletionHttpError("INVALID_REQUEST");
      }
      const data = await dependencies.gateway.getAccountDeletionStatus(
        principal.scope,
      );
      return jsonResponse({ data }, 200);
    }

    // Both request and cancel require recent authentication (re-auth).
    assertRecentAuth(
      principal.authenticatedAtSeconds,
      nowSeconds,
      windowResult.data,
    );

    if (action === "request") {
      const parsedBody = requestDeletionBodySchema.safeParse(rawBody);
      if (!parsedBody.success) {
        throw new ChinaDeletionHttpError("INVALID_REQUEST");
      }
      const data = await dependencies.gateway.requestDeletion(principal.scope);
      // Sessions are revoked atomically in 0005 request_deletion(); clear cookie immediately.
      return jsonResponse({ data }, 201, [setCookie(sessionCookie, "", 0)]);
    }

    const parsedBody = cancelDeletionBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw new ChinaDeletionHttpError("INVALID_REQUEST");
    }
    const data = await dependencies.gateway.cancelDeletion(
      principal.scope,
      parsedBody.data.deletionId,
    );
    return jsonResponse({ data }, 200);
  } catch (error) {
    const mapped = mapErrorToHttp(error);
    return jsonResponse({ error: { code: mapped.code } }, mapped.status);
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

export async function chinaAccountDeletionRoute(
  request: Request,
  action: string,
): Promise<Response> {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return jsonResponse({ error: { code: "UNAVAILABLE" } }, 503);
  }
  if (!runtime?.deletion) {
    return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
  }
  let requestOrigin: string;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    return jsonResponse({ error: { code: "INVALID_REQUEST" } }, 400);
  }
  if (requestOrigin !== runtime.origin) {
    return jsonResponse({ error: { code: "INVALID_REQUEST" } }, 400);
  }

  const deletion = runtime.deletion;
  const resolvePrincipal: ChinaDeletionHttpDependencies["resolvePrincipal"] =
    deletion.resolvePrincipal ??
    (async (sessionHandle) => {
      let session;
      try {
        session = await runtime.flow.sessions.read(sessionHandle);
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === "REJECTED" || code === "INVALID_DATA") {
          throw new ChinaDeletionHttpError("UNAUTHENTICATED");
        }
        throw error;
      }
      if (!session) {
        throw new ChinaDeletionHttpError("UNAUTHENTICATED");
      }
      const authenticatedAtSeconds = parseAuthenticatedAtSeconds(
        session.authenticatedAt,
      );
      if (authenticatedAtSeconds === null) {
        throw new ChinaDeletionHttpError("UNAUTHENTICATED");
      }
      return {
        scope: userScopeSchema.parse({ appUserId: session.appUserId }),
        authenticatedAtSeconds,
      };
    });

  return handleChinaAccountDeletion(request, action, {
    gateway: deletion.gateway,
    security: runtime.flow.security,
    resolvePrincipal,
    nowSeconds: deletion.nowSeconds,
    recentAuthWindowSeconds: deletion.recentAuthWindowSeconds,
  });
}
