import { afterEach, describe, expect, it, vi } from "vitest";

import * as longTermAppRoute from "@/app/api/cn/long-term/[action]/route";
import * as plansAppRoute from "@/app/api/cn/plans/[action]/route";
import {
  CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION,
  CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
  CHINA_LONG_TERM_SCHEMA_VERSION,
  CHINA_PLAN_SUGGESTION_PROMPT_VERSION,
  type ChinaActionPlanRecord,
  type ChinaLongTermInsightRecord,
  type ChinaPlanActionRecord,
  type ChinaPlanSuggestionRecord,
} from "@/lib/validation/china-long-term-plans";
import {
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
import {
  parseChinaWebRuntimeConfig,
  type EnvRecord,
} from "@/server/china-runtime/config";
import {
  closeChinaProductionRuntime,
  createChinaWebRuntime,
  resolveChinaRuntime,
  type CloseableAuthSql,
  type CloseableDeletionExecutor,
} from "@/server/china-runtime/web-runtime";
import type { JournalSummaryRecord } from "@/server/data/contracts/journal";
import { userScopeSchema } from "@/server/data/contracts/shared";
import type { PostgresConfig } from "@/server/data/postgres/config";
import { PostgresPool } from "@/server/data/postgres/connection";
import { PostgresError } from "@/server/data/postgres/errors";
import {
  createChinaLongTermInsightProvider,
  createChinaPlanSuggestionProvider,
  FakeChinaLongTermInsightProvider,
  FakeChinaPlanSuggestionProvider,
} from "@/server/long-term/china-ai-providers";
import {
  ChinaLongTermHttpError,
  chinaLongTermRoute,
  chinaPlansRoute,
  handleChinaLongTerm,
  handleChinaPlans,
  type ChinaLongTermHttpDependencies,
  type ChinaLongTermInsightServicePort,
  type ChinaPlanSuggestionServicePort,
  type ChinaPlansHttpDependencies,
  type ChinaPlansRepositoryPort,
} from "@/server/long-term/china-http";
import {
  ChinaLongTermInsightError,
  ChinaLongTermInsightService,
} from "@/server/long-term/china-long-term-insight-service";
import {
  ChinaPlanSuggestionError,
  ChinaPlanSuggestionService,
} from "@/server/long-term/china-plan-suggestion-service";
import {
  CONSENT_VERSIONS,
  CURRENT_AI_PROCESSING_CONSENT_ID,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";

const ORIGIN = "https://cn.mindtrace.example";
const SECRET_KEY = new Uint8Array(32).fill(7);
const FIXED_NOW_SECONDS = 1_795_680_000;
const APP_USER_ID = "fictional-cn-http-user-1";
const SECRET_NOTE = "SENSITIVE_JOURNAL_NOTE_MUST_NEVER_APPEAR";

const scope = userScopeSchema.parse({ appUserId: APP_USER_ID });
const trusted = { scope, timeZone: "Asia/Shanghai" };

function createSecurity(): ChinaRequestSecurity {
  return new ChinaRequestSecurity(
    ORIGIN,
    "cn-test",
    SECRET_KEY,
    () => FIXED_NOW_SECONDS,
  );
}

function makeSignedRequest(options: {
  readonly path: string;
  readonly method?: string;
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly contentType?: string | null;
  readonly origin?: string | null;
  readonly fetchSite?: string | null;
  readonly includeCookie?: boolean;
  readonly includeCsrf?: boolean;
  readonly csrfOverride?: string;
  readonly security: ChinaRequestSecurity;
  readonly handle?: string;
}): Request {
  const handle = options.handle ?? opaque();
  const headers = new Headers();

  if (options.contentType !== null) {
    headers.set("content-type", options.contentType ?? "application/json");
  }
  if (options.origin !== null) {
    headers.set("origin", options.origin ?? ORIGIN);
  }
  if (options.fetchSite !== null) {
    headers.set("sec-fetch-site", options.fetchSite ?? "same-origin");
  }
  if (options.includeCookie !== false) {
    headers.set("cookie", `${sessionCookie}=${handle}`);
  }
  if (options.includeCsrf !== false) {
    headers.set(
      "x-mindtrace-csrf",
      options.csrfOverride ?? options.security.csrf(handle, "session"),
    );
  }

  const method = options.method ?? "POST";
  const body =
    method === "GET"
      ? undefined
      : (options.rawBody ?? JSON.stringify(options.body ?? {}));

  return new Request(`${ORIGIN}${options.path}`, {
    method,
    headers,
    body,
  });
}

function sampleAction(): ChinaPlanActionRecord {
  return {
    id: "action-1",
    planId: "plan-1",
    title: "Evening wind-down",
    description: "Take 10 minutes before rest.",
    status: "todo",
    dueDate: "2026-11-28",
    completedAt: null,
    schemaVersion: CHINA_LONG_TERM_SCHEMA_VERSION,
    createdAt: "2026-11-26T10:00:00.000Z",
    updatedAt: "2026-11-26T10:00:00.000Z",
  };
}

function samplePlan(): ChinaActionPlanRecord {
  return {
    id: "plan-1",
    title: "Gentle sleep routine",
    description: "Keep evenings calm.",
    status: "active",
    sourceType: "manual",
    sourceSuggestionId: null,
    startDate: "2026-11-26",
    targetDate: "2026-12-03",
    checkInFrequency: "weekly",
    linkedTags: ["sleep"],
    actions: [sampleAction()],
    schemaVersion: CHINA_LONG_TERM_SCHEMA_VERSION,
    createdAt: "2026-11-26T10:00:00.000Z",
    updatedAt: "2026-11-26T10:00:00.000Z",
  };
}

function sampleSuggestion(): ChinaPlanSuggestionRecord {
  return {
    id: "suggestion-1",
    summaryWindow: 7,
    startDate: "2026-11-20",
    endDate: "2026-11-26",
    status: "draft",
    safetyLabel: "low_risk",
    title: "Gentle routine check-in draft",
    description: "Optional low-effort rhythm draft.",
    rationale: "Based on aggregate recent entries.",
    linkedTags: ["sleep"],
    suggestedActions: [
      {
        title: "10-minute quiet pause",
        description: "Optional wind-down before sleep.",
        linkedTags: ["sleep"],
        suggestedDueInDays: 2,
      },
    ],
    acceptedPlanId: null,
    metadata: {
      sourceType: "ai_generated",
      modelVersion: "fake-plan-suggestion-v1",
      promptVersion: CHINA_PLAN_SUGGESTION_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
    },
    schemaVersion: CHINA_LONG_TERM_SCHEMA_VERSION,
    generatedAt: "2026-11-26T10:00:00.000Z",
    updatedAt: "2026-11-26T10:00:00.000Z",
  };
}

function sampleInsight(): ChinaLongTermInsightRecord {
  return {
    id: "insight-1",
    summaryWindow: 7,
    startDate: "2026-11-20",
    endDate: "2026-11-26",
    status: "draft",
    safetyLabel: "low_risk",
    title: "7-day reflection summary draft",
    overview: "Aggregate reflection overview.",
    patterns: [
      {
        title: "Recent recording rhythm",
        description: "Consistent daily notes observed.",
        confidence: "low",
        relatedTags: ["sleep"],
      },
    ],
    strengths: ["Consistent multi-day tracking."],
    watchPoints: ["Missing days may widen averages."],
    gentleSuggestions: [
      {
        title: "Keep short check-ins",
        description: "Optional low-effort check-in.",
        riskLevel: "low",
        suggestedActionType: "reflection",
      },
    ],
    planSuggestionRefs: [],
    sourceSummarySnapshot: {
      summaryWindow: 7,
      startDate: "2026-11-20",
      endDate: "2026-11-26",
      entryCount: 3,
      moodAverage: 7,
      stressAverage: 5,
      energyAverage: 6,
      sleepAverage: 7,
      sleepQualityAverage: 7,
      mostCommonTags: [{ tag: "sleep", count: 3 }],
      notablePatterns: ["Recent mood scores may look stable."],
      missingDays: [],
    },
    metadata: {
      sourceType: "ai_generated",
      modelVersion: "fake-long-term-insight-v1",
      promptVersion: CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
    },
    schemaVersion: CHINA_LONG_TERM_SCHEMA_VERSION,
    generatedAt: "2026-11-26T10:00:00.000Z",
    updatedAt: "2026-11-26T10:00:00.000Z",
  };
}

function sampleSummaryRecords(): JournalSummaryRecord[] {
  return [
    {
      localDate: "2026-11-24",
      mood: 7,
      stress: 4,
      energy: 6,
      sleepHours: 7,
      sleepQuality: 7,
      eventTags: ["sleep"],
    },
    {
      localDate: "2026-11-25",
      mood: 8,
      stress: 5,
      energy: 7,
      sleepHours: 7.5,
      sleepQuality: 8,
      eventTags: ["sleep", "work"],
    },
    {
      localDate: "2026-11-26",
      mood: 7,
      stress: 4,
      energy: 7,
      sleepHours: 7,
      sleepQuality: 7,
      eventTags: ["sleep"],
    },
  ];
}

function createLongTermDeps(
  overrides: Partial<ChinaLongTermHttpDependencies> = {},
): {
  readonly deps: ChinaLongTermHttpDependencies;
  readonly security: ChinaRequestSecurity;
  readonly insights: ChinaLongTermInsightServicePort;
} {
  const security = overrides.security ?? createSecurity();
  const insights: ChinaLongTermInsightServicePort = overrides.insights ?? {
    generateInsight: vi.fn(async () => ({
      status: "generated" as const,
      reasonCodes: ["NORMAL_SUMMARY_CONTENT" as const],
      insight: sampleInsight(),
    })),
    listInsights: vi.fn(async () => [sampleInsight()]),
    getInsight: vi.fn(async () => sampleInsight()),
    saveInsight: vi.fn(async () => ({
      ...sampleInsight(),
      status: "saved" as const,
    })),
    dismissInsight: vi.fn(async () => ({
      ...sampleInsight(),
      status: "dismissed" as const,
    })),
    deleteInsight: vi.fn(async () => true),
  };

  return {
    security,
    insights,
    deps: {
      journal: overrides.journal ?? {
        listSummaryRecords: vi.fn(async () => sampleSummaryRecords()),
      },
      insights,
      security,
      access: overrides.access ?? (async () => trusted),
    },
  };
}

function createPlansDeps(overrides: Partial<ChinaPlansHttpDependencies> = {}): {
  readonly deps: ChinaPlansHttpDependencies;
  readonly security: ChinaRequestSecurity;
  readonly plans: ChinaPlansRepositoryPort;
  readonly planSuggestions: ChinaPlanSuggestionServicePort;
} {
  const security = overrides.security ?? createSecurity();
  const plans: ChinaPlansRepositoryPort = overrides.plans ?? {
    listPlans: vi.fn(async () => [samplePlan()]),
    getPlan: vi.fn(async () => samplePlan()),
    createManualPlan: vi.fn(async () => samplePlan()),
    updatePlan: vi.fn(async () => samplePlan()),
    deletePlan: vi.fn(async () => true),
    createAction: vi.fn(async () => sampleAction()),
    updateAction: vi.fn(async () => sampleAction()),
    deleteAction: vi.fn(async () => true),
  };
  const planSuggestions: ChinaPlanSuggestionServicePort =
    overrides.planSuggestions ?? {
      generateSuggestion: vi.fn(async () => ({
        status: "generated" as const,
        reasonCodes: ["NORMAL_SUMMARY_CONTENT" as const],
        suggestion: sampleSuggestion(),
      })),
      listSuggestions: vi.fn(async () => [sampleSuggestion()]),
      getSuggestion: vi.fn(async () => sampleSuggestion()),
      acceptSuggestion: vi.fn(async () => ({
        plan: {
          ...samplePlan(),
          sourceType: "ai_suggested" as const,
          sourceSuggestionId: "suggestion-1",
        },
        suggestion: {
          ...sampleSuggestion(),
          status: "accepted" as const,
          acceptedPlanId: "plan-1",
        },
      })),
      dismissSuggestion: vi.fn(async () => ({
        ...sampleSuggestion(),
        status: "dismissed" as const,
      })),
      deleteSuggestion: vi.fn(async () => true),
    };

  return {
    security,
    plans,
    planSuggestions,
    deps: {
      plans,
      planSuggestions,
      security,
      access: overrides.access ?? (async () => trusted),
    },
  };
}

describe("P2-B China long-term and plans HTTP handlers", () => {
  it("enforces method, unknown action, Origin, Sec-Fetch-Site, session cookie, CSRF, and no-store headers", async () => {
    const { deps, security } = createLongTermDeps();

    const unknownAction = await handleChinaLongTerm(
      makeSignedRequest({ path: "/api/cn/long-term/nope", security }),
      "nope",
      deps,
    );
    expect(unknownAction.status).toBe(404);
    expect(unknownAction.headers.get("cache-control")).toBe(
      "private, no-store",
    );
    expect(await unknownAction.json()).toEqual({
      error: { code: "NOT_FOUND" },
    });

    const wrongMethod = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        method: "GET",
        security,
      }),
      "summary",
      deps,
    );
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("POST");

    const badOrigin = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        origin: "https://evil.example",
        security,
      }),
      "summary",
      deps,
    );
    expect(badOrigin.status).toBe(400);
    expect(await badOrigin.json()).toEqual({
      error: { code: "INVALID_REQUEST" },
    });

    const crossSite = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        fetchSite: "cross-site",
        security,
      }),
      "summary",
      deps,
    );
    expect(crossSite.status).toBe(400);

    const noCookie = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        includeCookie: false,
        security,
      }),
      "summary",
      deps,
    );
    expect(noCookie.status).toBe(401);
    expect(await noCookie.json()).toEqual({
      error: { code: "UNAUTHENTICATED" },
    });

    const badCsrf = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        csrfOverride: "0.invalid",
        security,
      }),
      "summary",
      deps,
    );
    expect(badCsrf.status).toBe(400);
    expect(await badCsrf.json()).toEqual({
      error: { code: "INVALID_REQUEST" },
    });

    const badContentType = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        contentType: "text/plain",
        security,
      }),
      "summary",
      deps,
    );
    expect(badContentType.status).toBe(400);

    const oversizedBody = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        rawBody: `{"padding":"${"a".repeat(20_000)}"}`,
        security,
      }),
      "summary",
      deps,
    );
    expect(oversizedBody.status).toBe(400);
  });

  it("handles long-term summary and insight actions and never leaks app_user_id", async () => {
    const { deps, security, insights } = createLongTermDeps();

    const summaryRes = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        body: { window: 7, locale: "zh-CN" },
        security,
      }),
      "summary",
      deps,
    );
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.headers.get("cache-control")).toBe("private, no-store");
    const summaryText = await summaryRes.text();
    expect(summaryText).not.toContain(APP_USER_ID);
    const summaryJson = JSON.parse(summaryText) as {
      data: { summary: { summaryWindow: number; timeZone: string } };
    };
    expect(summaryJson.data.summary.summaryWindow).toBe(7);
    expect(summaryJson.data.summary.timeZone).toBe("Asia/Shanghai");

    const invalidWindow = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        body: { window: 99 },
        security,
      }),
      "summary",
      deps,
    );
    expect(invalidWindow.status).toBe(400);

    const generated = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-generate",
        body: { summaryWindow: 7, locale: "zh-CN" },
        security,
      }),
      "insights-generate",
      deps,
    );
    expect(generated.status).toBe(201);
    expect(insights.generateInsight).toHaveBeenCalledTimes(1);

    const listRes = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-list",
        body: { limit: 10 },
        security,
      }),
      "insights-list",
      deps,
    );
    expect(listRes.status).toBe(200);

    const getRes = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-get",
        body: { insightId: "insight-1" },
        security,
      }),
      "insights-get",
      deps,
    );
    expect(getRes.status).toBe(200);

    const saveRes = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-save",
        body: { insightId: "insight-1" },
        security,
      }),
      "insights-save",
      deps,
    );
    expect(saveRes.status).toBe(200);

    const dismissRes = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-dismiss",
        body: { insightId: "insight-1" },
        security,
      }),
      "insights-dismiss",
      deps,
    );
    expect(dismissRes.status).toBe(200);
  });

  it("maps consent, AI consent, cross-user NOT_FOUND, CONFLICT, and unexpected errors safely", async () => {
    const security = createSecurity();

    const noProductAccess = createLongTermDeps({
      security,
      access: async () => {
        throw new ChinaLongTermHttpError("CONSENT_REQUIRED");
      },
    });
    const res403Consent = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        body: {},
        security,
      }),
      "summary",
      noProductAccess.deps,
    );
    expect(res403Consent.status).toBe(403);
    expect(await res403Consent.json()).toEqual({
      error: { code: "CONSENT_REQUIRED" },
    });

    const noAiConsent = createLongTermDeps({
      security,
      insights: {
        ...createLongTermDeps({ security }).insights,
        generateInsight: vi.fn(async () => {
          throw new ChinaLongTermInsightError("AI_CONSENT_REQUIRED");
        }),
        getInsight: vi.fn(async () => {
          throw new ChinaLongTermInsightError("NOT_FOUND");
        }),
        saveInsight: vi.fn(async () => {
          throw new PostgresError("conflict");
        }),
        dismissInsight: vi.fn(async () => {
          throw new Error(`db failure for ${APP_USER_ID} ${SECRET_NOTE}`);
        }),
      },
    });

    const res403Ai = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-generate",
        body: { summaryWindow: 7 },
        security,
      }),
      "insights-generate",
      noAiConsent.deps,
    );
    expect(res403Ai.status).toBe(403);
    expect(await res403Ai.json()).toEqual({
      error: { code: "AI_CONSENT_REQUIRED" },
    });

    const res404CrossUser = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-get",
        body: { insightId: "other-user-insight" },
        security,
      }),
      "insights-get",
      noAiConsent.deps,
    );
    expect(res404CrossUser.status).toBe(404);
    expect(await res404CrossUser.json()).toEqual({
      error: { code: "NOT_FOUND" },
    });

    const res409Conflict = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-save",
        body: { insightId: "insight-1" },
        security,
      }),
      "insights-save",
      noAiConsent.deps,
    );
    expect(res409Conflict.status).toBe(409);
    expect(await res409Conflict.json()).toEqual({
      error: { code: "CONFLICT" },
    });

    const res503Safe = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-dismiss",
        body: { insightId: "insight-1" },
        security,
      }),
      "insights-dismiss",
      noAiConsent.deps,
    );
    expect(res503Safe.status).toBe(503);
    const body503 = await res503Safe.text();
    expect(body503).not.toContain(APP_USER_ID);
    expect(body503).not.toContain(SECRET_NOTE);
    expect(JSON.parse(body503)).toEqual({ error: { code: "UNAVAILABLE" } });
  });

  it("handles plans CRUD, plan actions CRUD, and AI plan suggestion lifecycle", async () => {
    const { deps, security, plans, planSuggestions } = createPlansDeps();

    const listRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/list",
        body: { limit: 20 },
        security,
      }),
      "list",
      deps,
    );
    expect(listRes.status).toBe(200);
    expect(plans.listPlans).toHaveBeenCalledWith(scope, 20);

    const createRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/create",
        body: {
          title: "Gentle sleep routine",
          description: "Keep evenings calm.",
          startDate: "2026-11-26",
          targetDate: "2026-12-03",
          checkInFrequency: "weekly",
          linkedTags: ["sleep"],
        },
        security,
      }),
      "create",
      deps,
    );
    expect(createRes.status).toBe(201);

    // Client-supplied owner or server fields must be rejected with 400.
    const forgedOwnerRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/create",
        body: {
          appUserId: "victim-user",
          title: "Forged",
          startDate: "2026-11-26",
        },
        security,
      }),
      "create",
      deps,
    );
    expect(forgedOwnerRes.status).toBe(400);

    const updateRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/update",
        body: { planId: "plan-1", input: { status: "completed" } },
        security,
      }),
      "update",
      deps,
    );
    expect(updateRes.status).toBe(200);

    const deleteRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/delete",
        body: { planId: "plan-1" },
        security,
      }),
      "delete",
      deps,
    );
    expect(deleteRes.status).toBe(200);

    const actionCreateRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/actions-create",
        body: {
          planId: "plan-1",
          input: { title: "Evening wind-down", dueDate: "2026-11-28" },
        },
        security,
      }),
      "actions-create",
      deps,
    );
    expect(actionCreateRes.status).toBe(201);

    const actionUpdateRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/actions-update",
        body: {
          planId: "plan-1",
          actionId: "action-1",
          input: { status: "done" },
        },
        security,
      }),
      "actions-update",
      deps,
    );
    expect(actionUpdateRes.status).toBe(200);

    const actionDeleteRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/actions-delete",
        body: { planId: "plan-1", actionId: "action-1" },
        security,
      }),
      "actions-delete",
      deps,
    );
    expect(actionDeleteRes.status).toBe(200);

    const suggestGenRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/suggestions-generate",
        body: { summaryWindow: 7, locale: "zh-CN" },
        security,
      }),
      "suggestions-generate",
      deps,
    );
    expect(suggestGenRes.status).toBe(201);
    expect(planSuggestions.generateSuggestion).toHaveBeenCalledTimes(1);

    const suggestAcceptRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/suggestions-accept",
        body: { suggestionId: "suggestion-1" },
        security,
      }),
      "suggestions-accept",
      deps,
    );
    expect(suggestAcceptRes.status).toBe(200);

    const suggestDismissRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/suggestions-dismiss",
        body: { suggestionId: "suggestion-1" },
        security,
      }),
      "suggestions-dismiss",
      deps,
    );
    expect(suggestDismissRes.status).toBe(200);
  });

  it("maps plans NOT_FOUND, AI_CONSENT_REQUIRED, CONFLICT, and Postgres permission errors", async () => {
    const security = createSecurity();
    const base = createPlansDeps({ security });
    const { deps } = createPlansDeps({
      security,
      plans: {
        ...base.plans,
        getPlan: vi.fn(async () => null),
        deletePlan: vi.fn(async () => false),
        createAction: vi.fn(async () => null),
        listPlans: vi.fn(async () => {
          throw new PostgresError("permission");
        }),
      },
      planSuggestions: {
        ...base.planSuggestions,
        generateSuggestion: vi.fn(async () => {
          throw new ChinaPlanSuggestionError("AI_CONSENT_REQUIRED");
        }),
        acceptSuggestion: vi.fn(async () => {
          throw new PostgresError("conflict");
        }),
      },
    });

    const missingPlan = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/get",
        body: { planId: "other-user-plan" },
        security,
      }),
      "get",
      deps,
    );
    expect(missingPlan.status).toBe(404);

    const missingDelete = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/delete",
        body: { planId: "other-user-plan" },
        security,
      }),
      "delete",
      deps,
    );
    expect(missingDelete.status).toBe(404);

    const missingActionPlan = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/actions-create",
        body: { planId: "other-user-plan", input: { title: "Step" } },
        security,
      }),
      "actions-create",
      deps,
    );
    expect(missingActionPlan.status).toBe(404);

    const pgPerm = await handleChinaPlans(
      makeSignedRequest({ path: "/api/cn/plans/list", body: {}, security }),
      "list",
      deps,
    );
    expect(pgPerm.status).toBe(401);

    const aiConsent = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/suggestions-generate",
        body: { summaryWindow: 7 },
        security,
      }),
      "suggestions-generate",
      deps,
    );
    expect(aiConsent.status).toBe(403);
    expect(await aiConsent.json()).toEqual({
      error: { code: "AI_CONSENT_REQUIRED" },
    });

    const acceptConflict = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/suggestions-accept",
        body: { suggestionId: "suggestion-1" },
        security,
      }),
      "suggestions-accept",
      deps,
    );
    expect(acceptConflict.status).toBe(409);
    expect(await acceptConflict.json()).toEqual({
      error: { code: "CONFLICT" },
    });
  });

  it("fails closed with 404 when China runtime is unavailable", async () => {
    const req = new Request(`${ORIGIN}/api/cn/long-term/summary`, {
      method: "POST",
    });
    const longTermRes = await chinaLongTermRoute(req, "summary");
    expect(longTermRes.status).toBe(404);
    expect(longTermRes.headers.get("cache-control")).toBe("private, no-store");

    const plansRes = await chinaPlansRoute(req, "list");
    expect(plansRes.status).toBe(404);
    expect(plansRes.headers.get("cache-control")).toBe("private, no-store");
  });
});

const FAKE_SESSION_KEY = "11".repeat(32);
const FAKE_CHALLENGE_KEY = "22".repeat(32);
const FAKE_HMAC_KEY = "33".repeat(32);

function makeWebRuntimeEnv(overrides: EnvRecord = {}): EnvRecord {
  return {
    NODE_ENV: "production",
    APP_MARKET: "cn",
    AUTH_PROVIDER: "cloudbase",
    DATA_BACKEND: "postgres",
    APP_ORIGIN: "https://cn.mindtrace.example.test",
    POSTHOG_ENABLED: "false",
    POSTHOG_PROJECT_KEY: "",
    CLOUDBASE_AUTH_ENV_ID: "mindtrace-cn-prod-01",
    CLOUDBASE_AUTH_REGION: "ap-shanghai",
    CLOUDBASE_AUTH_CLIENT_ID: "mindtrace-web-client",
    MINDTRACE_CHINA_KEY_VERSION: "v2026_11",
    MINDTRACE_CHINA_SESSION_KEY: FAKE_SESSION_KEY,
    MINDTRACE_CHINA_CHALLENGE_KEY: FAKE_CHALLENGE_KEY,
    MINDTRACE_CHINA_HMAC_KEY: FAKE_HMAC_KEY,
    MINDTRACE_PG_HOST: "pg.internal.example.test",
    MINDTRACE_PG_PORT: "5432",
    MINDTRACE_PG_DATABASE: "mindtrace_cn_prod",
    MINDTRACE_PG_TLS: "true",
    MINDTRACE_PG_APP_USER: "mt_app_login",
    MINDTRACE_PG_APP_PASSWORD: "fictional-app-password-secret",
    MINDTRACE_PG_IDENTITY_USER: "mt_identity_login",
    MINDTRACE_PG_IDENTITY_PASSWORD: "fictional-identity-password-secret",
    MINDTRACE_PG_AUTH_GATEWAY_USER: "mt_auth_gw_login",
    MINDTRACE_PG_AUTH_GATEWAY_PASSWORD: "fictional-auth-gw-password-secret",
    MINDTRACE_PG_AUTH_WORKER_USER: "mt_auth_wk_login",
    MINDTRACE_PG_AUTH_WORKER_PASSWORD: "fictional-auth-wk-password-secret",
    MINDTRACE_PG_DELETION_GATEWAY_USER: "mt_del_gw_login",
    MINDTRACE_PG_DELETION_GATEWAY_PASSWORD: "fictional-del-gw-password-secret",
    MINDTRACE_TRUSTED_PROXY_MODE: "single-header",
    MINDTRACE_TRUSTED_PROXY_HEADER: "x-real-ip",
    ...overrides,
  };
}

function createOfflineWebRuntimeMocks() {
  const logs: Array<Readonly<Record<string, unknown>>> = [];
  const createPostgresPool = (cfg: PostgresConfig) =>
    new PostgresPool(cfg, {
      connect: async () => ({
        query: async () => ({ rows: [], rowCount: 0 }),
        release: () => {},
      }),
      end: async () => {},
    });
  const createAuthPool = (): CloseableAuthSql => ({
    call: async () => null,
    close: async () => {},
  });
  const createDeletionGatewayExecutor = (): CloseableDeletionExecutor => ({
    executor: {
      query: async () => ({ rows: [], rowCount: 0 }),
    },
    close: async () => {},
  });
  const fetcher = vi.fn<typeof globalThis.fetch>(async () => {
    throw new Error("UNEXPECTED_NETWORK_CALL");
  });

  return {
    logs,
    fetcher,
    overrides: {
      createPostgresPool,
      createAuthPool,
      createDeletionGatewayExecutor,
      fetcher,
      logger: (record: Readonly<Record<string, unknown>>) => {
        logs.push(record);
      },
    },
  };
}

describe("P2-B China App Router routes and web-runtime composition", () => {
  afterEach(async () => {
    await closeChinaProductionRuntime();
    vi.unstubAllEnvs();
  });

  it("mounts runtime.longTerm with unconfigured offline providers and zero network calls when AI is disabled", async () => {
    const config = parseChinaWebRuntimeConfig(makeWebRuntimeEnv());
    const mocks = createOfflineWebRuntimeMocks();
    const createPlanSuggestionProvider = vi.fn(
      () => new FakeChinaPlanSuggestionProvider(),
    );
    const createLongTermInsightProvider = vi.fn(
      () => new FakeChinaLongTermInsightProvider(),
    );

    const handle = createChinaWebRuntime(config, {
      ...mocks.overrides,
      createPlanSuggestionProvider,
      createLongTermInsightProvider,
    });

    expect(handle.runtime.longTerm).toBeDefined();
    expect(handle.runtime.longTerm?.journal).toBe(
      handle.runtime.journal?.repository,
    );
    expect(handle.runtime.longTerm?.accounts).toBe(
      handle.runtime.journal?.accounts,
    );
    expect(handle.runtime.longTerm?.plans).toBeDefined();
    expect(handle.runtime.longTerm?.planSuggestions).toBeDefined();
    expect(handle.runtime.longTerm?.insights).toBeDefined();
    expect(createPlanSuggestionProvider).not.toHaveBeenCalled();
    expect(createLongTermInsightProvider).not.toHaveBeenCalled();
    expect(mocks.fetcher).not.toHaveBeenCalled();

    await handle.close();
  });

  it("wires injected offline long-term AI providers when Qwen config is enabled without leaking secrets", async () => {
    const config = parseChinaWebRuntimeConfig(
      makeWebRuntimeEnv({
        AI_PROVIDER: "qwen",
        QWEN_API_KEY: "sk-fictional-long-term-secret",
        QWEN_BASE_URL: "https://dashscope.example.test/compatible-mode/v1",
        QWEN_MODEL: "qwen-plus",
      }),
    );
    const mocks = createOfflineWebRuntimeMocks();
    const createPlanSuggestionProvider = vi.fn(
      (aiCfg) =>
        new FakeChinaPlanSuggestionProvider({
          modelVersion: `stub-plan-${aiCfg.model}`,
        }),
    );
    const createLongTermInsightProvider = vi.fn(
      (aiCfg) =>
        new FakeChinaLongTermInsightProvider({
          modelVersion: `stub-insight-${aiCfg.model}`,
        }),
    );

    const handle = createChinaWebRuntime(config, {
      ...mocks.overrides,
      createPlanSuggestionProvider,
      createLongTermInsightProvider,
    });

    expect(handle.runtime.longTerm).toBeDefined();
    expect(createPlanSuggestionProvider).toHaveBeenCalledTimes(1);
    expect(createLongTermInsightProvider).toHaveBeenCalledTimes(1);
    expect(createPlanSuggestionProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        model: "qwen-plus",
        baseUrl: "https://dashscope.example.test/compatible-mode/v1",
      }),
    );
    expect(createLongTermInsightProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        model: "qwen-plus",
        baseUrl: "https://dashscope.example.test/compatible-mode/v1",
      }),
    );
    expect(JSON.stringify(mocks.logs)).not.toContain(
      "sk-fictional-long-term-secret",
    );
    expect(mocks.fetcher).not.toHaveBeenCalled();

    await handle.close();
  });

  it("exposes Node.js App Router POST handlers that fail closed (404/503) and dispatch to the runtime singleton", async () => {
    expect(longTermAppRoute.runtime).toBe("nodejs");
    expect(plansAppRoute.runtime).toBe("nodejs");

    const baseReq = new Request(
      "https://cn.mindtrace.example.test/api/cn/long-term/summary",
      { method: "POST" },
    );

    const disabledLongTerm = await longTermAppRoute.POST(baseReq, {
      params: Promise.resolve({ action: "summary" }),
    });
    const disabledPlans = await plansAppRoute.POST(baseReq, {
      params: Promise.resolve({ action: "list" }),
    });
    expect(disabledLongTerm.status).toBe(404);
    expect(disabledLongTerm.headers.get("cache-control")).toBe(
      "private, no-store",
    );
    expect(disabledPlans.status).toBe(404);
    expect(disabledPlans.headers.get("cache-control")).toBe(
      "private, no-store",
    );

    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_PRODUCTION_RUNTIME", "1");
    vi.stubEnv("MINDTRACE_PG_APP_PASSWORD", "fictional-leaked-secret-check");

    const invalidCfgLongTerm = await longTermAppRoute.POST(baseReq, {
      params: Promise.resolve({ action: "summary" }),
    });
    const invalidCfgPlans = await plansAppRoute.POST(baseReq, {
      params: Promise.resolve({ action: "list" }),
    });
    expect(invalidCfgLongTerm.status).toBe(503);
    expect(invalidCfgPlans.status).toBe(503);
    expect(await invalidCfgLongTerm.text()).not.toContain(
      "fictional-leaked-secret-check",
    );
    expect(await invalidCfgPlans.text()).not.toContain(
      "fictional-leaked-secret-check",
    );

    vi.unstubAllEnvs();
    const mocks = createOfflineWebRuntimeMocks();
    const env = makeWebRuntimeEnv({ MINDTRACE_CN_PRODUCTION_RUNTIME: "1" });
    expect(resolveChinaRuntime(env, mocks.overrides)).not.toBeNull();

    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_PRODUCTION_RUNTIME", "1");

    const unauthSameOrigin = new Request(
      "https://cn.mindtrace.example.test/api/cn/long-term/summary",
      {
        method: "POST",
        headers: {
          origin: "https://cn.mindtrace.example.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    const wrongOriginReq = new Request(
      "https://other.example.test/api/cn/plans/list",
      { method: "POST" },
    );

    const dispatchedLongTerm = await longTermAppRoute.POST(unauthSameOrigin, {
      params: Promise.resolve({ action: "summary" }),
    });
    const dispatchedPlans = await plansAppRoute.POST(wrongOriginReq, {
      params: Promise.resolve({ action: "list" }),
    });
    const unknownActionPlans = await plansAppRoute.POST(wrongOriginReq, {
      params: Promise.resolve({ action: "unknown-action" }),
    });

    expect(dispatchedLongTerm.status).toBe(401);
    expect(dispatchedLongTerm.headers.get("cache-control")).toBe(
      "private, no-store",
    );
    expect(dispatchedPlans.status).toBe(400);
    expect(dispatchedPlans.headers.get("cache-control")).toBe(
      "private, no-store",
    );
    expect(unknownActionPlans.status).toBe(404);
    expect(mocks.fetcher).not.toHaveBeenCalled();
  });

  it("generates insight and plan suggestion drafts for 7 days of records behind cloudflared reverse proxy headers", async () => {
    const security = createSecurity();
    const handle = opaque();
    const csrf = security.csrf(handle, "session");
    const nowInstant = { seconds: FIXED_NOW_SECONDS, nanoseconds: 0 };

    const sevenDayRecords: JournalSummaryRecord[] = Array.from(
      { length: 7 },
      (_, offset) => {
        const date = new Date(Date.now() - offset * 24 * 60 * 60 * 1000);
        const localDate = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Shanghai",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(date);
        return {
          localDate,
          mood: 7,
          stress: 5,
          energy: 6,
          sleepHours: 7,
          sleepQuality: 7,
          eventTags: ["work", "sleep"],
        };
      },
    );

    const accounts = {
      getAccessSnapshot: vi.fn(async () => ({
        account: {
          adultConfirmedAt: nowInstant,
          locale: "zh-CN" as const,
          status: "active" as const,
          timeZone: "Asia/Shanghai",
        },
        productConsent: {
          consentId: CURRENT_PRODUCT_CONSENT_ID,
          privacyAccepted: true,
          privacyVersion: CONSENT_VERSIONS.privacy,
          productBoundaryAccepted: true,
          productBoundaryVersion: CONSENT_VERSIONS.productBoundary,
          acceptedAt: nowInstant,
          locale: "zh-CN" as const,
        },
        aiConsent: {
          consentId: CURRENT_AI_PROCESSING_CONSENT_ID,
          accepted: true,
          aiProcessingVersion: CONSENT_VERSIONS.aiProcessing,
          decidedAt: nowInstant,
          locale: "zh-CN" as const,
        },
      })),
    };

    const qwenPayloads: Array<{ systemPrompt: string }> = [];
    const insightFetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      qwenPayloads.push({ systemPrompt: parsed.messages[0]?.content ?? "" });
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                title: "近 7 天阶段回顾草稿",
                overview: "这份 7 天汇总看起来节奏较稳定，可作温和参考。",
                patterns: [
                  {
                    title: "工作与睡眠标签较多",
                    description: "近 7 天记录可能反映工作日节奏较为紧凑。",
                    confidence: "low",
                    relatedTags: ["work", "sleep"],
                  },
                ],
                strengths: ["连续 7 天保持记录，积累了完整回顾基础。"],
                watchPoints: ["压力评分处于中等水平，可继续留意休息节奏。"],
                gentleSuggestions: [
                  {
                    title: "睡前短暂放松",
                    description:
                      "如果你愿意，可以考虑睡前预留 10 分钟安静缓冲。",
                    riskLevel: "low",
                    suggestedActionType: "rest",
                  },
                ],
                planSuggestionRefs: [],
              }),
            },
          },
        ],
      });
    });

    const suggestionFetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      qwenPayloads.push({ systemPrompt: parsed.messages[0]?.content ?? "" });
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                title: "温和晚间放松小计划草稿",
                description:
                  "结合最近 7 天记录，如果你愿意，可以考虑安排低负担的睡前放松步骤。",
                rationale: "近期工作与睡眠标签较多，这份草稿仅作可选参考。",
                linkedTags: ["work", "sleep"],
                suggestedActions: [
                  {
                    title: "22:30 放下手机",
                    description: "可以考虑在休息前 10 分钟减少屏幕刺激。",
                    linkedTags: ["sleep"],
                    suggestedDueInDays: 2,
                  },
                ],
              }),
            },
          },
        ],
      });
    });

    const journal = {
      listSummaryRecords: vi.fn(async () => sevenDayRecords),
    };

    const insightService = new ChinaLongTermInsightService({
      journal,
      accounts,
      insights: {
        createInsightDraft: vi.fn(async (_scope, input) => ({
          ...sampleInsight(),
          summaryWindow: input.summaryWindow,
          startDate: input.startDate,
          endDate: input.endDate,
          title: input.title,
          overview: input.overview,
          sourceSummarySnapshot: input.sourceSummarySnapshot,
          metadata: input.metadata ?? {},
        })),
        listInsights: vi.fn(async () => []),
        getInsight: vi.fn(async () => null),
        transitionInsightStatus: vi.fn(async () => null),
      },
      provider: createChinaLongTermInsightProvider({
        apiKey: "fictional-qwen-key",
        baseUrl: "https://dashscope.example.test/compatible-mode/v1",
        model: "qwen-plus",
        fetcher: insightFetcher,
      }),
    });

    const suggestionService = new ChinaPlanSuggestionService({
      journal,
      accounts,
      plans: {
        createSuggestionDraft: vi.fn(async (_scope, input) => ({
          ...sampleSuggestion(),
          summaryWindow: input.summaryWindow,
          startDate: input.startDate,
          endDate: input.endDate,
          title: input.title,
          description: input.description,
          rationale: input.rationale,
          metadata: input.metadata ?? {},
        })),
        listSuggestions: vi.fn(async () => []),
        getSuggestion: vi.fn(async () => null),
        acceptSuggestion: vi.fn(async () => null),
        dismissSuggestion: vi.fn(async () => null),
      },
      provider: createChinaPlanSuggestionProvider({
        apiKey: "fictional-qwen-key",
        baseUrl: "https://dashscope.example.test/compatible-mode/v1",
        model: "qwen-plus",
        fetcher: suggestionFetcher,
      }),
    });

    const insightProxiedReq = new Request(
      "http://127.0.0.1:3000/api/cn/long-term/insights-generate",
      {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "cn.mindtrace.example",
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `${sessionCookie}=${handle}`,
          "x-mindtrace-csrf": csrf,
        },
        body: JSON.stringify({ summaryWindow: 7, locale: "zh-CN" }),
      },
    );

    const insightRes = await handleChinaLongTerm(
      insightProxiedReq,
      "insights-generate",
      {
        journal,
        insights: insightService,
        security,
        access: async () => trusted,
      },
    );
    expect(insightRes.status).toBe(201);
    const insightBody = (await insightRes.json()) as {
      data: {
        status: string;
        insight: { sourceSummarySnapshot: { entryCount: number } } | null;
      };
    };
    expect(insightBody.data.status).toBe("generated");
    expect(insightBody.data.insight?.sourceSummarySnapshot.entryCount).toBe(7);

    // Also verify cf-visitor + loopback host cloudflared shape for plan suggestions
    const suggestionProxiedReq = new Request(
      "http://127.0.0.1:3000/api/cn/plans/suggestions-generate",
      {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          "cf-visitor": '{"scheme":"https"}',
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `${sessionCookie}=${handle}`,
          "x-mindtrace-csrf": csrf,
        },
        body: JSON.stringify({ summaryWindow: 7, locale: "zh-CN" }),
      },
    );

    const plansDeps = createPlansDeps({
      security,
      planSuggestions: suggestionService,
    });
    const suggestionRes = await handleChinaPlans(
      suggestionProxiedReq,
      "suggestions-generate",
      plansDeps.deps,
    );
    expect(suggestionRes.status).toBe(201);
    const suggestionBody = (await suggestionRes.json()) as {
      data: { status: string; suggestion: { title: string } | null };
    };
    expect(suggestionBody.data.status).toBe("generated");
    expect(suggestionBody.data.suggestion?.title).toBe(
      "温和晚间放松小计划草稿",
    );

    expect(qwenPayloads).toHaveLength(2);
    expect(qwenPayloads[0].systemPrompt).toContain('"gentleSuggestions"');
    expect(qwenPayloads[1].systemPrompt).toContain('"suggestedActions"');

    // Without forwarded HTTPS proof, loopback HTTP must still fail closed with 400
    const unverifiedHttpReq = new Request(
      "http://127.0.0.1:3000/api/cn/long-term/insights-generate",
      {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `${sessionCookie}=${handle}`,
          "x-mindtrace-csrf": csrf,
        },
        body: JSON.stringify({ summaryWindow: 7, locale: "zh-CN" }),
      },
    );
    const unverifiedRes = await handleChinaLongTerm(
      unverifiedHttpReq,
      "insights-generate",
      {
        journal,
        insights: insightService,
        security,
        access: async () => trusted,
      },
    );
    expect(unverifiedRes.status).toBe(400);
  });

  it("supports owner-scoped insights-delete and suggestions-delete with 404 on missing/unowned drafts", async () => {
    const {
      deps: longTermDeps,
      security: longTermSecurity,
      insights,
    } = createLongTermDeps();
    const deleteInsightRes = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-delete",
        body: { insightId: "insight-1" },
        security: longTermSecurity,
      }),
      "insights-delete",
      longTermDeps,
    );
    expect(deleteInsightRes.status).toBe(200);
    expect(await deleteInsightRes.json()).toEqual({ data: { deleted: true } });
    expect(insights.deleteInsight).toHaveBeenCalledWith(trusted, "insight-1");

    vi.mocked(insights.deleteInsight!).mockRejectedValueOnce(
      new ChinaLongTermInsightError("NOT_FOUND"),
    );
    const missingInsightRes = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/insights-delete",
        body: { insightId: "other-user-insight" },
        security: longTermSecurity,
      }),
      "insights-delete",
      longTermDeps,
    );
    expect(missingInsightRes.status).toBe(404);
    expect(await missingInsightRes.json()).toEqual({
      error: { code: "NOT_FOUND" },
    });

    const {
      deps: plansDeps,
      security: plansSecurity,
      planSuggestions,
    } = createPlansDeps();
    const deleteSuggestionRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/suggestions-delete",
        body: { suggestionId: "suggestion-1" },
        security: plansSecurity,
      }),
      "suggestions-delete",
      plansDeps,
    );
    expect(deleteSuggestionRes.status).toBe(200);
    expect(await deleteSuggestionRes.json()).toEqual({
      data: { deleted: true },
    });
    expect(planSuggestions.deleteSuggestion).toHaveBeenCalledWith(
      trusted,
      "suggestion-1",
    );

    vi.mocked(planSuggestions.deleteSuggestion!).mockRejectedValueOnce(
      new ChinaPlanSuggestionError("NOT_FOUND"),
    );
    const missingSuggestionRes = await handleChinaPlans(
      makeSignedRequest({
        path: "/api/cn/plans/suggestions-delete",
        body: { suggestionId: "other-user-suggestion" },
        security: plansSecurity,
      }),
      "suggestions-delete",
      plansDeps,
    );
    expect(missingSuggestionRes.status).toBe(404);
    expect(await missingSuggestionRes.json()).toEqual({
      error: { code: "NOT_FOUND" },
    });
  });

  it("includes user-scoped provenStrategies in /api/cn/long-term/summary without leaking appUserId", async () => {
    const { deps, security } = createLongTermDeps();
    const listSuggestionOutcomeDetails = vi.fn(async () => [
      {
        entryId: "entry-proven-1",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "午饭后散步 10 分钟",
        attempted: true,
        helpfulnessRating: 5,
        localDate: "2026-11-25",
        note: "下午精力更稳定",
        updatedAt: "2026-11-25T13:10:00.000Z",
      },
      {
        entryId: "entry-proven-2",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "写三件感恩小事",
        attempted: true,
        helpfulnessRating: 2,
        localDate: "2026-11-24",
        note: null,
        updatedAt: "2026-11-24T21:00:00.000Z",
      },
    ]);

    const res = await handleChinaLongTerm(
      makeSignedRequest({
        path: "/api/cn/long-term/summary",
        body: { window: 7, locale: "zh-CN" },
        security,
      }),
      "summary",
      {
        ...deps,
        feedback: { listSuggestionOutcomeDetails },
      },
    );

    expect(res.status).toBe(200);
    expect(listSuggestionOutcomeDetails).toHaveBeenCalledTimes(1);
    expect(listSuggestionOutcomeDetails).toHaveBeenCalledWith(scope);

    const text = await res.text();
    expect(text).not.toContain(APP_USER_ID);
    const payload = JSON.parse(text) as {
      data: {
        summary: {
          provenStrategies: {
            effective: Array<{ suggestion: string; averageRating: number }>;
            lessEffective: Array<{ suggestion: string; averageRating: number }>;
            totalEvaluated: number;
          };
        };
        provenStrategies: {
          effective: Array<{ suggestion: string; averageRating: number }>;
          lessEffective: Array<{ suggestion: string; averageRating: number }>;
          totalEvaluated: number;
        };
      };
    };

    expect(payload.data.provenStrategies.totalEvaluated).toBe(2);
    expect(payload.data.provenStrategies.effective).toHaveLength(1);
    expect(payload.data.provenStrategies.effective[0].suggestion).toBe(
      "午饭后散步 10 分钟",
    );
    expect(payload.data.provenStrategies.lessEffective).toHaveLength(1);
    expect(payload.data.summary.provenStrategies).toEqual(
      payload.data.provenStrategies,
    );
  });
});
