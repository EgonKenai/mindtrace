import "server-only";
import { z, ZodError } from "zod";
import { suggestionOutcomeUpsertInputSchema } from "@/lib/validation/feedback-outcome-safety";
import {
  ChinaAuthError,
  cookie,
  sessionCookie,
  type ChinaRequestSecurity,
} from "@/server/auth/china/security";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import { PostgresError } from "@/server/data/postgres/errors";
import {
  suggestionOutcomeFilterSchema,
  type SuggestionOutcomeFilter,
} from "@/server/data/postgres/feedback-repository";
import type { ChinaFeedbackService } from "./china-feedback";
import { readChinaJournalBody } from "./china-http";
import { ChinaJournalError } from "./china-service";

const query = z.object({ entryId: z.string().min(1).max(128) }).strict();

export type ChinaFeedbackOutcomeHttpErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "UNAVAILABLE";

export interface ChinaFeedbackOutcomeHttpDependencies {
  readonly feedback: Pick<
    ChinaFeedbackService,
    "recordSuggestionOutcome" | "listSuggestionOutcomes"
  >;
  readonly security: ChinaRequestSecurity;
}

class OutcomeHttpError extends Error {
  constructor(readonly code: ChinaFeedbackOutcomeHttpErrorCode) {
    super(code);
    this.name = "OutcomeHttpError";
  }
}

const POSITIVE_SAFE_INT_PATTERN = /^[1-9]\d{0,15}$/;

function outcomeJson(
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

function hasSessionCookie(request: Request): boolean {
  const raw = request.headers.get("cookie") ?? "";
  if (raw.length > 8192) {
    throw new OutcomeHttpError("INVALID_REQUEST");
  }
  return raw
    .split(";")
    .map((item) => item.trim())
    .some((item) => item.startsWith(`${sessionCookie}=`));
}

function verifyOutcomeRequest(
  request: Request,
  security: ChinaRequestSecurity,
): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    throw new OutcomeHttpError("INVALID_REQUEST");
  }
  if (parsedUrl.origin !== security.origin) {
    throw new OutcomeHttpError("INVALID_REQUEST");
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") {
    throw new OutcomeHttpError("INVALID_REQUEST");
  }

  const originHeader = request.headers.get("origin");
  if (request.method === "POST") {
    if (originHeader !== security.origin) {
      throw new OutcomeHttpError("INVALID_REQUEST");
    }
  } else if (originHeader !== null && originHeader !== security.origin) {
    throw new OutcomeHttpError("INVALID_REQUEST");
  }

  if (!hasSessionCookie(request)) {
    throw new OutcomeHttpError("UNAUTHENTICATED");
  }

  let handle: string;
  try {
    handle = cookie(request, sessionCookie);
  } catch {
    throw new OutcomeHttpError("INVALID_REQUEST");
  }

  try {
    if (request.method === "POST") {
      security.verify(request, handle, "session");
    } else {
      // Browsers omit the Origin header on same-origin GET requests; we already
      // verified URL origin, Sec-Fetch-Site, and any explicit Origin header above.
      const verifyHeaders = new Headers(request.headers);
      if (!verifyHeaders.has("origin")) {
        verifyHeaders.set("origin", security.origin);
      }
      const verifyReq = new Request(request.url, {
        method: "GET",
        headers: verifyHeaders,
      });
      security.verify(verifyReq, handle, "session");
    }
  } catch {
    throw new OutcomeHttpError("INVALID_REQUEST");
  }

  return handle;
}

function parseOutcomeQuery(request: Request): SuggestionOutcomeFilter {
  const url = new URL(request.url);
  const allowedKeys = new Set(["entryId", "revision"]);
  for (const key of url.searchParams.keys()) {
    if (!allowedKeys.has(key)) {
      throw new OutcomeHttpError("INVALID_REQUEST");
    }
  }

  const entryIds = url.searchParams.getAll("entryId");
  const revisions = url.searchParams.getAll("revision");
  if (entryIds.length > 1 || revisions.length > 1) {
    throw new OutcomeHttpError("INVALID_REQUEST");
  }

  const rawFilter: Record<string, unknown> = {};
  if (entryIds.length === 1) {
    rawFilter.entryId = entryIds[0];
  }
  if (revisions.length === 1) {
    const rawRevision = revisions[0] ?? "";
    if (!POSITIVE_SAFE_INT_PATTERN.test(rawRevision)) {
      throw new OutcomeHttpError("INVALID_REQUEST");
    }
    const parsedRevision = Number(rawRevision);
    if (!Number.isSafeInteger(parsedRevision)) {
      throw new OutcomeHttpError("INVALID_REQUEST");
    }
    rawFilter.revision = parsedRevision;
  }

  return suggestionOutcomeFilterSchema.parse(rawFilter);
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

function mapOutcomeError(error: unknown): {
  readonly code: ChinaFeedbackOutcomeHttpErrorCode;
  readonly status: number;
} {
  if (error instanceof OutcomeHttpError) {
    const statusMap: Readonly<
      Record<ChinaFeedbackOutcomeHttpErrorCode, number>
    > = {
      UNAUTHENTICATED: 401,
      FORBIDDEN: 403,
      INVALID_REQUEST: 400,
      NOT_FOUND: 404,
      UNAVAILABLE: 503,
    };
    return { code: error.code, status: statusMap[error.code] };
  }

  if (
    error instanceof ZodError ||
    error instanceof ChinaJournalError ||
    (error instanceof Error && error.name === "ChinaJournalError")
  ) {
    return { code: "INVALID_REQUEST", status: 400 };
  }

  if (
    error instanceof Error &&
    error.message === "SUGGESTION_OUTCOME_REJECTED"
  ) {
    return { code: "NOT_FOUND", status: 404 };
  }

  const isAuthError =
    error instanceof ChinaAuthError ||
    (error instanceof Error && error.name === "ChinaAuthError");
  if (isAuthError) {
    return errorCodeOf(error) === "INVALID"
      ? { code: "FORBIDDEN", status: 403 }
      : { code: "UNAVAILABLE", status: 503 };
  }

  if (errorCodeOf(error) === "REJECTED") {
    return { code: "FORBIDDEN", status: 403 };
  }

  const pgCategory = postgresErrorCategory(error);
  if (pgCategory === "invalid_data") {
    return { code: "INVALID_REQUEST", status: 400 };
  }
  if (pgCategory === "permission") {
    return { code: "FORBIDDEN", status: 403 };
  }

  return { code: "UNAVAILABLE", status: 503 };
}

export async function chinaFeedbackRoute(request: Request, generate: boolean) {
  const json = (data: unknown, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "private, no-store", Vary: "Cookie" },
    });
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return json({ error: "FEEDBACK_UNAVAILABLE_OR_ACCESS_DENIED" }, 503);
  }
  if (!runtime?.feedback) return json({ error: "NOT_FOUND" }, 404);
  try {
    const handle = cookie(request, sessionCookie);
    runtime.flow.security.verify(request, handle, "session");
    const { entryId } = query.parse(await readChinaJournalBody(request));
    return json({
      data: await runtime.feedback.run(handle, entryId, generate),
    });
  } catch {
    return json({ error: "FEEDBACK_UNAVAILABLE_OR_ACCESS_DENIED" }, 403);
  }
}

export async function handleChinaFeedbackOutcome(
  request: Request,
  dependencies: ChinaFeedbackOutcomeHttpDependencies,
): Promise<Response> {
  try {
    if (request.method !== "GET" && request.method !== "POST") {
      return outcomeJson({ error: { code: "INVALID_REQUEST" } }, 405, {
        Allow: "GET, POST",
      });
    }

    const handle = verifyOutcomeRequest(request, dependencies.security);

    if (request.method === "GET") {
      const filter = parseOutcomeQuery(request);
      const outcomes = await dependencies.feedback.listSuggestionOutcomes(
        handle,
        filter,
      );
      return outcomeJson({ data: { outcomes } }, 200);
    }

    const rawBody = await readChinaJournalBody(request);
    const input = suggestionOutcomeUpsertInputSchema.parse(rawBody);
    const outcome = await dependencies.feedback.recordSuggestionOutcome(
      handle,
      input,
    );
    return outcomeJson({ data: { outcome } }, 200);
  } catch (error) {
    const mapped = mapOutcomeError(error);
    return outcomeJson({ error: { code: mapped.code } }, mapped.status);
  }
}

export async function chinaFeedbackOutcomeRoute(
  request: Request,
): Promise<Response> {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return outcomeJson({ error: { code: "UNAVAILABLE" } }, 503);
  }
  if (!runtime?.feedback) {
    return outcomeJson({ error: { code: "NOT_FOUND" } }, 404);
  }

  return handleChinaFeedbackOutcome(request, {
    feedback: runtime.feedback,
    security: runtime.flow.security,
  });
}
