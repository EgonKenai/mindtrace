import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
    push: vi.fn(),
  }),
}));

import {
  acceptChinaPlanSuggestion,
  ChinaLongTermPlansClientError,
  ChinaLongTermPlansPanel,
  createChinaPlan,
  createChinaPlanAction,
  deleteChinaPlan,
  deleteChinaPlanAction,
  dismissChinaLongTermInsight,
  dismissChinaPlanSuggestion,
  fetchChinaLongTermSummary,
  generateChinaLongTermInsight,
  generateChinaPlanSuggestion,
  listChinaLongTermInsights,
  listChinaPlans,
  listChinaPlanSuggestions,
  mapLongTermPlansErrorMessage,
  saveChinaLongTermInsight,
  updateChinaPlan,
  updateChinaPlanAction,
} from "@/features/china-journal/long-term-plans-panel";
import type { LongTermSummary } from "@/features/long-term/model";
import { cnLongTermPlans } from "@/i18n/messages/cn-long-term-plans";
import type {
  ChinaActionPlanRecord,
  ChinaLongTermInsightRecord,
  ChinaPlanActionRecord,
  ChinaPlanSuggestionRecord,
} from "@/lib/validation/china-long-term-plans";

const SYNTHETIC_SUMMARY: LongTermSummary = {
  schemaVersion: 1,
  summaryWindow: 14,
  startDate: "2026-11-13",
  endDate: "2026-11-26",
  timeZone: "Asia/Shanghai",
  status: "ready",
  entryCount: 6,
  moodAverage: 7.2,
  stressAverage: 5.5,
  energyAverage: null,
  sleepAverage: 7.1,
  sleepQualityAverage: 6.8,
  mostCommonTags: [{ tag: "work", count: 4 }],
  notablePatterns: ["最近记录里的心情评分整体可能比较稳定。"],
  missingDays: ["2026-11-14", "2026-11-15"],
  generatedAt: "2026-11-26T10:00:00.000Z",
};

const SYNTHETIC_INSIGHT: ChinaLongTermInsightRecord = {
  id: "insight_demo_1",
  summaryWindow: 14,
  startDate: "2026-11-13",
  endDate: "2026-11-26",
  status: "draft",
  safetyLabel: "safe_fallback",
  title: "近 14 天阶段性反思草稿",
  overview: "这是一条仅用于自我反思的低风险聚合摘要提示，不构成医疗结论。",
  patterns: [
    {
      title: "工作节奏波动",
      description: "工作日记录较多，可继续观察休息节奏。",
      confidence: "low",
      relatedTags: ["work"],
    },
  ],
  strengths: ["保持了连续记录的习惯。"],
  watchPoints: ["个别日期存在漏记。"],
  gentleSuggestions: [
    {
      title: "晚间简短放松",
      description: "尝试睡前留出 10 分钟安静整理思绪。",
      riskLevel: "low",
      suggestedActionType: "rest",
    },
  ],
  planSuggestionRefs: [],
  sourceSummarySnapshot: {
    summaryWindow: 14,
    startDate: "2026-11-13",
    endDate: "2026-11-26",
    entryCount: 6,
    moodAverage: 7.2,
    stressAverage: 5.5,
    energyAverage: null,
    sleepAverage: 7.1,
    sleepQualityAverage: 6.8,
    mostCommonTags: [{ tag: "work", count: 4 }],
    notablePatterns: ["最近记录里的心情评分整体可能比较稳定。"],
    missingDays: ["2026-11-14", "2026-11-15"],
  },
  metadata: {
    sourceType: "safe_fallback",
    modelVersion: "unconfigured",
    promptVersion: "2026-11-26-v1",
    safetyPolicyVersion: "2026-11-26-v2",
  },
  schemaVersion: 1,
  generatedAt: "2026-11-26T10:05:00.000Z",
  updatedAt: "2026-11-26T10:05:00.000Z",
};

const SYNTHETIC_SUGGESTION: ChinaPlanSuggestionRecord = {
  id: "suggestion_demo_1",
  summaryWindow: 14,
  startDate: "2026-11-13",
  endDate: "2026-11-26",
  status: "draft",
  safetyLabel: "low_risk",
  title: "晚间减压小计划草稿",
  description: "在工作日晚上安排低门槛的放松步骤，由用户自主决定是否采纳。",
  rationale: "基于最近 14 天的聚合记录频率与标签整理。",
  linkedTags: ["work"],
  suggestedActions: [
    {
      title: "22:30 放下手机",
      description: "减少睡前屏幕刺激",
      linkedTags: ["work"],
      suggestedDueInDays: 3,
    },
  ],
  acceptedPlanId: null,
  metadata: {
    sourceType: "ai_generated",
    modelVersion: "synthetic-test-model",
    promptVersion: "2026-11-26-v1",
    safetyPolicyVersion: "2026-11-26-v2",
  },
  schemaVersion: 1,
  generatedAt: "2026-11-26T10:10:00.000Z",
  updatedAt: "2026-11-26T10:10:00.000Z",
};

const SYNTHETIC_ACTION: ChinaPlanActionRecord = {
  id: "action_demo_1",
  planId: "plan_demo_1",
  title: "午休后散步 10 分钟",
  description: "",
  status: "todo",
  dueDate: null,
  completedAt: null,
  schemaVersion: 1,
  createdAt: "2026-11-26T10:00:00.000Z",
  updatedAt: "2026-11-26T10:00:00.000Z",
};

const SYNTHETIC_PLAN: ChinaActionPlanRecord = {
  id: "plan_demo_1",
  title: "工作日轻量化放松计划",
  description: "每天保留一个低门槛的休息节点。",
  status: "active",
  sourceType: "manual",
  sourceSuggestionId: null,
  startDate: "2026-11-26",
  targetDate: null,
  checkInFrequency: "weekly",
  linkedTags: ["work"],
  actions: [SYNTHETIC_ACTION],
  schemaVersion: 1,
  createdAt: "2026-11-26T10:00:00.000Z",
  updatedAt: "2026-11-26T10:00:00.000Z",
};

function createMockFetch(
  handler: (
    url: string,
    body: unknown,
    headers: Record<string, string>,
  ) => Response,
) {
  const calls: Array<{
    url: string;
    init?: RequestInit;
    body?: unknown;
  }> = [];

  const mockFetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const parsedBody =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, init, body: parsedBody });

      if (url === "/api/cn/auth/session") {
        return Response.json({
          csrf: "synthetic-p2b-csrf",
          hasProductAccess: true,
        });
      }

      return handler(
        url,
        parsedBody,
        (init?.headers as Record<string, string>) ?? {},
      );
    },
  ) as unknown as typeof fetch;

  return { mockFetch, calls };
}

describe("P2-B China long-term insights & action plans UI (offline)", () => {
  it("posts CSRF-protected summary requests across 7/14/30 day windows", async () => {
    const { mockFetch, calls } = createMockFetch((url, body) => {
      expect(url).toBe("/api/cn/long-term/summary");
      const req = body as { window: 7 | 14 | 30; locale: string };
      return Response.json({
        data: { summary: { ...SYNTHETIC_SUMMARY, summaryWindow: req.window } },
      });
    });

    for (const days of [7, 14, 30] as const) {
      const summary = await fetchChinaLongTermSummary(days, mockFetch);
      expect(summary.summaryWindow).toBe(days);
    }

    const apiCalls = calls.filter(
      (item) => item.url === "/api/cn/long-term/summary",
    );
    expect(apiCalls).toHaveLength(3);
    expect(apiCalls.map((item) => item.body)).toEqual([
      { window: 7, locale: "zh-CN" },
      { window: 14, locale: "zh-CN" },
      { window: 30, locale: "zh-CN" },
    ]);
    for (const call of apiCalls) {
      expect(call.init?.method).toBe("POST");
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.cache).toBe("no-store");
      expect(
        (call.init?.headers as Record<string, string>)["x-mindtrace-csrf"],
      ).toBe("synthetic-p2b-csrf");
    }
  });

  it("handles insight list, generate, save, and dismiss flows", async () => {
    const { mockFetch, calls } = createMockFetch((url) => {
      switch (url) {
        case "/api/cn/long-term/insights-list":
          return Response.json({ data: { insights: [SYNTHETIC_INSIGHT] } });
        case "/api/cn/long-term/insights-generate":
          return Response.json(
            {
              data: {
                status: "safe_fallback",
                reasonCodes: ["PROVIDER_NOT_CONFIGURED"],
                insight: SYNTHETIC_INSIGHT,
              },
            },
            { status: 200 },
          );
        case "/api/cn/long-term/insights-save":
          return Response.json({
            data: { insight: { ...SYNTHETIC_INSIGHT, status: "saved" } },
          });
        case "/api/cn/long-term/insights-dismiss":
          return Response.json({
            data: { insight: { ...SYNTHETIC_INSIGHT, status: "dismissed" } },
          });
        default:
          return new Response(null, { status: 404 });
      }
    });

    const listed = await listChinaLongTermInsights(mockFetch);
    expect(listed).toHaveLength(1);

    const generated = await generateChinaLongTermInsight(14, mockFetch);
    expect(generated.status).toBe("safe_fallback");
    expect(generated.insight?.id).toBe(SYNTHETIC_INSIGHT.id);

    const saved = await saveChinaLongTermInsight(
      SYNTHETIC_INSIGHT.id,
      mockFetch,
    );
    expect(saved.status).toBe("saved");

    const dismissed = await dismissChinaLongTermInsight(
      SYNTHETIC_INSIGHT.id,
      mockFetch,
    );
    expect(dismissed.status).toBe("dismissed");

    const endpoints = calls
      .filter((c) => c.url !== "/api/cn/auth/session")
      .map((c) => c.url);
    expect(endpoints).toEqual([
      "/api/cn/long-term/insights-list",
      "/api/cn/long-term/insights-generate",
      "/api/cn/long-term/insights-save",
      "/api/cn/long-term/insights-dismiss",
    ]);
  });

  it("handles manual plan & action CRUD and AI suggestion accept/dismiss flows", async () => {
    const { mockFetch, calls } = createMockFetch((url) => {
      switch (url) {
        case "/api/cn/plans/list":
          return Response.json({ data: { plans: [SYNTHETIC_PLAN] } });
        case "/api/cn/plans/create":
          return Response.json(
            { data: { plan: SYNTHETIC_PLAN } },
            { status: 201 },
          );
        case "/api/cn/plans/update":
          return Response.json({
            data: { plan: { ...SYNTHETIC_PLAN, status: "completed" } },
          });
        case "/api/cn/plans/delete":
          return Response.json({ data: { deleted: true } });
        case "/api/cn/plans/actions-create":
          return Response.json(
            { data: { action: SYNTHETIC_ACTION } },
            { status: 201 },
          );
        case "/api/cn/plans/actions-update":
          return Response.json({
            data: {
              action: {
                ...SYNTHETIC_ACTION,
                status: "done",
                completedAt: "2026-11-26T12:00:00.000Z",
              },
            },
          });
        case "/api/cn/plans/actions-delete":
          return Response.json({ data: { deleted: true } });
        case "/api/cn/plans/suggestions-list":
          return Response.json({
            data: { suggestions: [SYNTHETIC_SUGGESTION] },
          });
        case "/api/cn/plans/suggestions-generate":
          return Response.json(
            {
              data: {
                status: "generated",
                reasonCodes: ["NORMAL_SUMMARY_CONTENT"],
                suggestion: SYNTHETIC_SUGGESTION,
              },
            },
            { status: 201 },
          );
        case "/api/cn/plans/suggestions-accept":
          return Response.json({
            data: {
              plan: {
                ...SYNTHETIC_PLAN,
                id: "plan_ai_1",
                sourceType: "ai_suggested",
                sourceSuggestionId: SYNTHETIC_SUGGESTION.id,
              },
              suggestion: {
                ...SYNTHETIC_SUGGESTION,
                status: "accepted",
                acceptedPlanId: "plan_ai_1",
              },
            },
          });
        case "/api/cn/plans/suggestions-dismiss":
          return Response.json({
            data: {
              suggestion: { ...SYNTHETIC_SUGGESTION, status: "dismissed" },
            },
          });
        default:
          return new Response(null, { status: 404 });
      }
    });

    expect(await listChinaPlans(mockFetch)).toHaveLength(1);
    const createdPlan = await createChinaPlan(
      {
        title: SYNTHETIC_PLAN.title,
        description: SYNTHETIC_PLAN.description,
        startDate: SYNTHETIC_PLAN.startDate,
        checkInFrequency: "weekly",
      },
      mockFetch,
    );
    expect(createdPlan.id).toBe(SYNTHETIC_PLAN.id);

    const updatedPlan = await updateChinaPlan(
      SYNTHETIC_PLAN.id,
      { status: "completed" },
      mockFetch,
    );
    expect(updatedPlan.status).toBe("completed");
    expect(await deleteChinaPlan(SYNTHETIC_PLAN.id, mockFetch)).toBe(true);

    const createdAction = await createChinaPlanAction(
      SYNTHETIC_PLAN.id,
      { title: SYNTHETIC_ACTION.title },
      mockFetch,
    );
    expect(createdAction.id).toBe(SYNTHETIC_ACTION.id);

    const updatedAction = await updateChinaPlanAction(
      SYNTHETIC_PLAN.id,
      SYNTHETIC_ACTION.id,
      { status: "done" },
      mockFetch,
    );
    expect(updatedAction.status).toBe("done");
    expect(
      await deleteChinaPlanAction(
        SYNTHETIC_PLAN.id,
        SYNTHETIC_ACTION.id,
        mockFetch,
      ),
    ).toBe(true);

    expect(await listChinaPlanSuggestions(mockFetch)).toHaveLength(1);
    const generated = await generateChinaPlanSuggestion(14, mockFetch);
    expect(generated.status).toBe("generated");

    const accepted = await acceptChinaPlanSuggestion(
      SYNTHETIC_SUGGESTION.id,
      mockFetch,
    );
    expect(accepted.plan.sourceType).toBe("ai_suggested");
    expect(accepted.suggestion.status).toBe("accepted");

    const dismissed = await dismissChinaPlanSuggestion(
      SYNTHETIC_SUGGESTION.id,
      mockFetch,
    );
    expect(dismissed.status).toBe("dismissed");

    const createCall = calls.find((c) => c.url === "/api/cn/plans/create");
    expect(createCall?.body).toMatchObject({
      sourceType: "manual",
      title: SYNTHETIC_PLAN.title,
    });
  });

  it("maps AI_CONSENT_REQUIRED, session failures, and unknown errors safely to Simplified Chinese", async () => {
    const { mockFetch } = createMockFetch(() =>
      Response.json(
        { error: { code: "AI_CONSENT_REQUIRED" } },
        { status: 403 },
      ),
    );

    await expect(generateChinaLongTermInsight(7, mockFetch)).rejects.toEqual(
      new ChinaLongTermPlansClientError("AI_CONSENT_REQUIRED"),
    );
    expect(mapLongTermPlansErrorMessage("AI_CONSENT_REQUIRED")).toBe(
      cnLongTermPlans.errors.AI_CONSENT_REQUIRED,
    );

    const unauthFetch = vi.fn(
      async () => new Response(null, { status: 401 }),
    ) as unknown as typeof fetch;
    await expect(fetchChinaLongTermSummary(7, unauthFetch)).rejects.toEqual(
      new ChinaLongTermPlansClientError("UNAUTHENTICATED"),
    );

    const noConsentSessionFetch = vi.fn(async () =>
      Response.json({ csrf: "synthetic-csrf", hasProductAccess: false }),
    ) as unknown as typeof fetch;
    await expect(listChinaPlans(noConsentSessionFetch)).rejects.toEqual(
      new ChinaLongTermPlansClientError("CONSENT_REQUIRED"),
    );

    expect(mapLongTermPlansErrorMessage("UNKNOWN_INTERNAL_ERROR")).toBe(
      cnLongTermPlans.errors.UNAVAILABLE,
    );
  });

  it("renders Simplified Chinese summary, drafts, plans, AI consent alert, and non-medical boundary statically", () => {
    const html = renderToStaticMarkup(
      createElement(ChinaLongTermPlansPanel, {
        initialWindow: 14,
        initialSummary: SYNTHETIC_SUMMARY,
        initialInsights: [SYNTHETIC_INSIGHT],
        initialPlans: [SYNTHETIC_PLAN],
        initialSuggestions: [SYNTHETIC_SUGGESTION],
        initialErrorCode: "AI_CONSENT_REQUIRED",
      }),
    );

    expect(html).toContain(cnLongTermPlans.title);
    expect(html).toContain(cnLongTermPlans.safetyDisclaimer);
    expect(html).toContain(cnLongTermPlans.aiBoundaryNote);
    expect(html).toContain(cnLongTermPlans.windows.days7);
    expect(html).toContain(cnLongTermPlans.windows.days14);
    expect(html).toContain(cnLongTermPlans.windows.days30);
    expect(html).toContain("7.2");
    expect(html).toContain("—");
    expect(html).toContain(SYNTHETIC_INSIGHT.title);
    expect(html).toContain(cnLongTermPlans.insights.safeFallbackBadge);
    expect(html).toContain(cnLongTermPlans.insights.saveButton);
    expect(html).toContain(cnLongTermPlans.insights.dismissButton);
    expect(html).toContain(SYNTHETIC_SUGGESTION.title);
    expect(html).toContain(cnLongTermPlans.suggestions.acceptButton);
    expect(html).toContain(SYNTHETIC_PLAN.title);
    expect(html).toContain(SYNTHETIC_ACTION.title);
    expect(html).toContain(cnLongTermPlans.errors.AI_CONSENT_REQUIRED);
    expect(html).toContain("/cn/auth/overview");
  });

  it("keeps client UI isolated from server, DB, AI SDK, and Firebase modules while enforcing page access guard", () => {
    const panelSource = readFileSync(
      "src/features/china-journal/long-term-plans-panel.tsx",
      "utf8",
    );
    expect(panelSource).not.toContain("@/server/");
    expect(panelSource).not.toContain("firebase");
    expect(panelSource).not.toContain("@google/genai");
    expect(panelSource).not.toContain("dangerouslySetInnerHTML");

    const pageSource = readFileSync("src/app/cn/auth/plans/page.tsx", "utf8");
    expect(pageSource).toContain("resolveChinaRuntime()");
    expect(pageSource).toContain("runtime?.longTerm");
    expect(pageSource).toContain("chinaPageAccess(");
    expect(pageSource).toContain('"overview"');

    const layoutSource = readFileSync("src/app/cn/auth/layout.tsx", "utf8");
    expect(layoutSource).toContain('href="/cn/auth/plans"');
    expect(layoutSource).toContain("runtime.longTerm");
  });
});
