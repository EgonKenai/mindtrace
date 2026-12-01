import "server-only";
import { z, ZodError } from "zod";

import {
  CHINA_P2B_EXPORT_LIMITS,
  createPlanActionInputSchema,
  createPlanInputSchema,
  updatePlanActionInputSchema,
  updatePlanInputSchema,
} from "@/lib/validation/china-long-term-plans";
import {
  ChinaAuthError,
  cookie,
  sessionCookie,
  type ChinaRequestSecurity,
} from "@/server/auth/china/security";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import type { AccountRepository } from "@/server/data/contracts/account";
import type { JournalRepository } from "@/server/data/contracts/journal";
import { PostgresError } from "@/server/data/postgres/errors";
import type { ChinaSuggestionOutcomeDetailsReader } from "@/server/data/postgres/feedback-repository";
import type { PostgresPlansRepository } from "@/server/data/postgres/plans-repository";
import type { JournalContext } from "@/server/journal/china-service";
import {
  ChinaLongTermInsightError,
  type ChinaLongTermInsightService,
} from "./china-long-term-insight-service";
import {
  ChinaPlanSuggestionError,
  type ChinaPlanSuggestionService,
} from "./china-plan-suggestion-service";
import {
  getChinaLongTermSummary,
  getChinaProvenStrategies,
} from "./china-summary-service";

export type ChinaLongTermHttpErrorCode =
  | "UNAUTHENTICATED"
  | "CONSENT_REQUIRED"
  | "AI_CONSENT_REQUIRED"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UNAVAILABLE";

export class ChinaLongTermHttpError extends Error {
  constructor(readonly code: ChinaLongTermHttpErrorCode) {
    super(code);
    this.name = "ChinaLongTermHttpError";
  }
}

export type ChinaPlansRepositoryPort = Pick<
  PostgresPlansRepository,
  | "listPlans"
  | "getPlan"
  | "createManualPlan"
  | "updatePlan"
  | "deletePlan"
  | "createAction"
  | "updateAction"
  | "deleteAction"
>;

export type ChinaPlanSuggestionServicePort = Pick<
  ChinaPlanSuggestionService,
  | "generateSuggestion"
  | "listSuggestions"
  | "getSuggestion"
  | "acceptSuggestion"
  | "dismissSuggestion"
> &
  Partial<Pick<ChinaPlanSuggestionService, "deleteSuggestion">>;

export type ChinaLongTermInsightServicePort = Pick<
  ChinaLongTermInsightService,
  | "generateInsight"
  | "listInsights"
  | "getInsight"
  | "saveInsight"
  | "dismissInsight"
> &
  Partial<Pick<ChinaLongTermInsightService, "deleteInsight">>;

export interface ChinaLongTermRuntimeConfig {
  readonly journal: Pick<JournalRepository, "listSummaryRecords">;
  readonly accounts: Pick<AccountRepository, "get">;
  readonly plans: ChinaPlansRepositoryPort;
  readonly planSuggestions: ChinaPlanSuggestionServicePort;
  readonly insights: ChinaLongTermInsightServicePort;
  readonly feedback?: ChinaSuggestionOutcomeDetailsReader;
}

export interface ChinaLongTermHttpDependencies {
  readonly journal: Pick<JournalRepository, "listSummaryRecords">;
  readonly insights: ChinaLongTermInsightServicePort;
  readonly feedback?: ChinaSuggestionOutcomeDetailsReader;
  readonly security: ChinaRequestSecurity;
  readonly access: (handle: string) => Promise<JournalContext>;
}

export interface ChinaPlansHttpDependencies {
  readonly plans: ChinaPlansRepositoryPort;
  readonly planSuggestions: ChinaPlanSuggestionServicePort;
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

const listPlansBodySchema = z
  .object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(CHINA_P2B_EXPORT_LIMITS.maxActionPlans)
      .optional(),
  })
  .strict();

const listSuggestionsBodySchema = z
  .object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(CHINA_P2B_EXPORT_LIMITS.maxPlanSuggestions)
      .optional(),
  })
  .strict();

const listInsightsBodySchema = z
  .object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(CHINA_P2B_EXPORT_LIMITS.maxLongTermInsights)
      .optional(),
  })
  .strict();

const planIdBodySchema = z.object({ planId: resourceIdSchema }).strict();
const planUpdateBodySchema = z
  .object({
    planId: resourceIdSchema,
    input: updatePlanInputSchema,
  })
  .strict();
const actionCreateBodySchema = z
  .object({
    planId: resourceIdSchema,
    input: createPlanActionInputSchema,
  })
  .strict();
const actionUpdateBodySchema = z
  .object({
    planId: resourceIdSchema,
    actionId: resourceIdSchema,
    input: updatePlanActionInputSchema,
  })
  .strict();
const actionDeleteBodySchema = z
  .object({
    planId: resourceIdSchema,
    actionId: resourceIdSchema,
  })
  .strict();
const suggestionIdBodySchema = z
  .object({ suggestionId: resourceIdSchema })
  .strict();
const insightIdBodySchema = z.object({ insightId: resourceIdSchema }).strict();

const LONG_TERM_ACTIONS = new Set([
  "summary",
  "insights-list",
  "insights-get",
  "insights-generate",
  "insights-save",
  "insights-dismiss",
  "insights-delete",
]);

const PLAN_ACTIONS = new Set([
  "list",
  "get",
  "create",
  "update",
  "delete",
  "actions-create",
  "actions-update",
  "actions-delete",
  "suggestions-list",
  "suggestions-get",
  "suggestions-generate",
  "suggestions-accept",
  "suggestions-dismiss",
  "suggestions-delete",
]);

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
    throw new ChinaLongTermHttpError("INVALID_REQUEST");
  }
  return raw
    .split(";")
    .map((item) => item.trim())
    .some((item) => item.startsWith(`${sessionCookie}=`));
}

function verifyPostRequest(
  request: Request,
  security: ChinaRequestSecurity,
): string {
  try {
    security.requireOrigin(request);
  } catch {
    throw new ChinaLongTermHttpError("INVALID_REQUEST");
  }

  if (!hasSessionCookie(request)) {
    throw new ChinaLongTermHttpError("UNAUTHENTICATED");
  }

  let handle: string;
  try {
    handle = cookie(request, sessionCookie);
  } catch {
    throw new ChinaLongTermHttpError("INVALID_REQUEST");
  }

  try {
    security.verify(request, handle, "session");
  } catch {
    throw new ChinaLongTermHttpError("INVALID_REQUEST");
  }

  return handle;
}

export async function readChinaLongTermBody(
  request: Request,
): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  ) {
    throw new ChinaLongTermHttpError("INVALID_REQUEST");
  }

  const reader = request.body?.getReader();
  if (!reader) {
    throw new ChinaLongTermHttpError("INVALID_REQUEST");
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;

  try {
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(new ChinaLongTermHttpError("INVALID_REQUEST"));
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
          throw new ChinaLongTermHttpError("INVALID_REQUEST");
        }
        chunks.push(chunk.value);
      }
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      ) as unknown;
    };

    return await Promise.race([read(), interrupted]);
  } catch {
    throw new ChinaLongTermHttpError("INVALID_REQUEST");
  } finally {
    clearTimeout(timer);
    if (abort) {
      request.signal.removeEventListener("abort", abort);
    }
    void reader.cancel().catch(() => {});
  }
}

function mapHttpError(error: unknown): {
  readonly code: ChinaLongTermHttpErrorCode;
  readonly status: number;
} {
  if (error instanceof ChinaLongTermHttpError) {
    const statusMap: Readonly<Record<ChinaLongTermHttpErrorCode, number>> = {
      UNAUTHENTICATED: 401,
      CONSENT_REQUIRED: 403,
      AI_CONSENT_REQUIRED: 403,
      INVALID_REQUEST: 400,
      NOT_FOUND: 404,
      CONFLICT: 409,
      UNAVAILABLE: 503,
    };
    return { code: error.code, status: statusMap[error.code] };
  }

  if (
    error instanceof ChinaPlanSuggestionError ||
    error instanceof ChinaLongTermInsightError ||
    (error instanceof Error &&
      (error.name === "ChinaPlanSuggestionError" ||
        error.name === "ChinaLongTermInsightError"))
  ) {
    const code = errorCodeOf(error);
    switch (code) {
      case "PRODUCT_ACCESS_REQUIRED":
        return { code: "CONSENT_REQUIRED", status: 403 };
      case "AI_CONSENT_REQUIRED":
        return { code: "AI_CONSENT_REQUIRED", status: 403 };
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

export async function handleChinaLongTerm(
  request: Request,
  action: string,
  dependencies: ChinaLongTermHttpDependencies,
): Promise<Response> {
  try {
    if (!LONG_TERM_ACTIONS.has(action)) {
      return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
    }
    if (request.method !== "POST") {
      return jsonResponse({ error: { code: "INVALID_REQUEST" } }, 405, {
        Allow: "POST",
      });
    }

    const handle = verifyPostRequest(request, dependencies.security);
    const trusted = await dependencies.access(handle);
    const body = await readChinaLongTermBody(request);

    switch (action) {
      case "summary": {
        const summary = await getChinaLongTermSummary(
          dependencies.journal,
          trusted,
          body,
        );
        const provenStrategies = dependencies.feedback
          ? await getChinaProvenStrategies(dependencies.feedback, trusted.scope)
          : { effective: [], lessEffective: [], totalEvaluated: 0 };
        return jsonResponse(
          {
            data: {
              summary: { ...summary, provenStrategies },
              provenStrategies,
            },
          },
          200,
        );
      }
      case "insights-list": {
        const parsed = listInsightsBodySchema.parse(body);
        const insights = await dependencies.insights.listInsights(
          trusted,
          parsed.limit,
        );
        return jsonResponse({ data: { insights } }, 200);
      }
      case "insights-get": {
        const { insightId } = insightIdBodySchema.parse(body);
        const insight = await dependencies.insights.getInsight(
          trusted,
          insightId,
        );
        return jsonResponse({ data: { insight } }, 200);
      }
      case "insights-generate": {
        const result = await dependencies.insights.generateInsight(
          trusted,
          body,
        );
        return jsonResponse(
          { data: result },
          result.status === "generated" ? 201 : 200,
        );
      }
      case "insights-save": {
        const { insightId } = insightIdBodySchema.parse(body);
        const insight = await dependencies.insights.saveInsight(
          trusted,
          insightId,
        );
        return jsonResponse({ data: { insight } }, 200);
      }
      case "insights-dismiss": {
        const { insightId } = insightIdBodySchema.parse(body);
        const insight = await dependencies.insights.dismissInsight(
          trusted,
          insightId,
        );
        return jsonResponse({ data: { insight } }, 200);
      }
      case "insights-delete": {
        const { insightId } = insightIdBodySchema.parse(body);
        if (!dependencies.insights.deleteInsight) {
          throw new ChinaLongTermHttpError("NOT_FOUND");
        }
        await dependencies.insights.deleteInsight(trusted, insightId);
        return jsonResponse({ data: { deleted: true } }, 200);
      }
      default:
        return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
    }
  } catch (error) {
    const mapped = mapHttpError(error);
    return jsonResponse({ error: { code: mapped.code } }, mapped.status);
  }
}

export async function handleChinaPlans(
  request: Request,
  action: string,
  dependencies: ChinaPlansHttpDependencies,
): Promise<Response> {
  try {
    if (!PLAN_ACTIONS.has(action)) {
      return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
    }
    if (request.method !== "POST") {
      return jsonResponse({ error: { code: "INVALID_REQUEST" } }, 405, {
        Allow: "POST",
      });
    }

    const handle = verifyPostRequest(request, dependencies.security);
    const trusted = await dependencies.access(handle);
    const body = await readChinaLongTermBody(request);

    switch (action) {
      case "list": {
        const parsed = listPlansBodySchema.parse(body);
        const plans = await dependencies.plans.listPlans(
          trusted.scope,
          parsed.limit,
        );
        return jsonResponse({ data: { plans } }, 200);
      }
      case "get": {
        const { planId } = planIdBodySchema.parse(body);
        const plan = await dependencies.plans.getPlan(trusted.scope, planId);
        if (!plan) {
          throw new ChinaLongTermHttpError("NOT_FOUND");
        }
        return jsonResponse({ data: { plan } }, 200);
      }
      case "create": {
        const input = createPlanInputSchema.parse(body);
        const plan = await dependencies.plans.createManualPlan(
          trusted.scope,
          input,
        );
        return jsonResponse({ data: { plan } }, 201);
      }
      case "update": {
        const { planId, input } = planUpdateBodySchema.parse(body);
        const plan = await dependencies.plans.updatePlan(
          trusted.scope,
          planId,
          input,
        );
        if (!plan) {
          throw new ChinaLongTermHttpError("NOT_FOUND");
        }
        return jsonResponse({ data: { plan } }, 200);
      }
      case "delete": {
        const { planId } = planIdBodySchema.parse(body);
        const deleted = await dependencies.plans.deletePlan(
          trusted.scope,
          planId,
        );
        if (!deleted) {
          throw new ChinaLongTermHttpError("NOT_FOUND");
        }
        return jsonResponse({ data: { deleted: true } }, 200);
      }
      case "actions-create": {
        const { planId, input } = actionCreateBodySchema.parse(body);
        const actionRecord = await dependencies.plans.createAction(
          trusted.scope,
          planId,
          input,
        );
        if (!actionRecord) {
          throw new ChinaLongTermHttpError("NOT_FOUND");
        }
        return jsonResponse({ data: { action: actionRecord } }, 201);
      }
      case "actions-update": {
        const { planId, actionId, input } = actionUpdateBodySchema.parse(body);
        const actionRecord = await dependencies.plans.updateAction(
          trusted.scope,
          planId,
          actionId,
          input,
        );
        if (!actionRecord) {
          throw new ChinaLongTermHttpError("NOT_FOUND");
        }
        return jsonResponse({ data: { action: actionRecord } }, 200);
      }
      case "actions-delete": {
        const { planId, actionId } = actionDeleteBodySchema.parse(body);
        const deleted = await dependencies.plans.deleteAction(
          trusted.scope,
          planId,
          actionId,
        );
        if (!deleted) {
          throw new ChinaLongTermHttpError("NOT_FOUND");
        }
        return jsonResponse({ data: { deleted: true } }, 200);
      }
      case "suggestions-list": {
        const parsed = listSuggestionsBodySchema.parse(body);
        const suggestions = await dependencies.planSuggestions.listSuggestions(
          trusted,
          parsed.limit,
        );
        return jsonResponse({ data: { suggestions } }, 200);
      }
      case "suggestions-get": {
        const { suggestionId } = suggestionIdBodySchema.parse(body);
        const suggestion = await dependencies.planSuggestions.getSuggestion(
          trusted,
          suggestionId,
        );
        return jsonResponse({ data: { suggestion } }, 200);
      }
      case "suggestions-generate": {
        const result = await dependencies.planSuggestions.generateSuggestion(
          trusted,
          body,
        );
        return jsonResponse(
          { data: result },
          result.status === "generated" ? 201 : 200,
        );
      }
      case "suggestions-accept": {
        const { suggestionId } = suggestionIdBodySchema.parse(body);
        const accepted = await dependencies.planSuggestions.acceptSuggestion(
          trusted,
          suggestionId,
        );
        return jsonResponse({ data: accepted }, 200);
      }
      case "suggestions-dismiss": {
        const { suggestionId } = suggestionIdBodySchema.parse(body);
        const suggestion = await dependencies.planSuggestions.dismissSuggestion(
          trusted,
          suggestionId,
        );
        return jsonResponse({ data: { suggestion } }, 200);
      }
      case "suggestions-delete": {
        const { suggestionId } = suggestionIdBodySchema.parse(body);
        if (!dependencies.planSuggestions.deleteSuggestion) {
          throw new ChinaLongTermHttpError("NOT_FOUND");
        }
        await dependencies.planSuggestions.deleteSuggestion(
          trusted,
          suggestionId,
        );
        return jsonResponse({ data: { deleted: true } }, 200);
      }
      default:
        return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
    }
  } catch (error) {
    const mapped = mapHttpError(error);
    return jsonResponse({ error: { code: mapped.code } }, mapped.status);
  }
}

function createRuntimeAccessResolver(
  runtime: NonNullable<ReturnType<typeof resolveChinaRuntime>>,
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
        throw new ChinaLongTermHttpError("UNAUTHENTICATED");
      }
      throw error;
    }

    if (!access.hasProductAccess) {
      throw new ChinaLongTermHttpError("CONSENT_REQUIRED");
    }

    const account = await accounts.get(access.scope);
    if (!account || account.status !== "active") {
      throw new ChinaLongTermHttpError("UNAUTHENTICATED");
    }

    return { scope: access.scope, timeZone: account.timeZone };
  };
}

export async function chinaLongTermRoute(
  request: Request,
  action: string,
): Promise<Response> {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return jsonResponse({ error: { code: "UNAVAILABLE" } }, 503);
  }
  if (!runtime?.longTerm) {
    return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
  }

  return handleChinaLongTerm(request, action, {
    journal: runtime.longTerm.journal,
    insights: runtime.longTerm.insights,
    feedback: runtime.longTerm.feedback,
    security: runtime.flow.security,
    access: createRuntimeAccessResolver(runtime, runtime.longTerm.accounts),
  });
}

export async function chinaPlansRoute(
  request: Request,
  action: string,
): Promise<Response> {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return jsonResponse({ error: { code: "UNAVAILABLE" } }, 503);
  }
  if (!runtime?.longTerm) {
    return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
  }

  return handleChinaPlans(request, action, {
    plans: runtime.longTerm.plans,
    planSuggestions: runtime.longTerm.planSuggestions,
    security: runtime.flow.security,
    access: createRuntimeAccessResolver(runtime, runtime.longTerm.accounts),
  });
}
