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
  buildPlanDraftFromProvenStrategy,
  ChinaLongTermPlansClientError,
  ChinaLongTermPlansPanel,
  createChinaPlan,
  createChinaPlanAction,
  deleteChinaLongTermInsight,
  deleteChinaPlan,
  deleteChinaPlanAction,
  deleteChinaPlanSuggestion,
  dismissChinaLongTermInsight,
  dismissChinaPlanSuggestion,
  fetchChinaLongTermSummary,
  formatProvenStrategyScore,
  formatProvenStrategyStars,
  formatSignedDelta,
  formatSleepComparisonCopy,
  generateChinaLongTermInsight,
  generateChinaPlanSuggestion,
  getEventDeltaTone,
  listChinaLongTermInsights,
  listChinaPlans,
  listChinaPlanSuggestions,
  mapLongTermPlansErrorMessage,
  mapSafeFallbackReasonMessage,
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

    expect(mapSafeFallbackReasonMessage(["PROVIDER_NOT_CONFIGURED"])).toBe(
      cnLongTermPlans.fallbackReasons.PROVIDER_NOT_CONFIGURED,
    );
    expect(mapSafeFallbackReasonMessage(["PROVIDER_TIMEOUT"])).toBe(
      cnLongTermPlans.fallbackReasons.PROVIDER_TIMEOUT,
    );
    expect(mapSafeFallbackReasonMessage(["PROVIDER_OUTPUT_INVALID"])).toBe(
      cnLongTermPlans.fallbackReasons.PROVIDER_OUTPUT_INVALID,
    );
    expect(mapSafeFallbackReasonMessage(["CRISIS_OR_HIGH_RISK_SIGNAL"])).toBe(
      cnLongTermPlans.fallbackReasons.CRISIS_OR_HIGH_RISK_SIGNAL,
    );
    expect(mapSafeFallbackReasonMessage(["UNKNOWN_REASON"])).toBe(
      cnLongTermPlans.fallbackReasons.DEFAULT,
    );
  });

  it("renders inline error and fallback notices near the insight and plan suggestion generate buttons", () => {
    const html = renderToStaticMarkup(
      createElement(ChinaLongTermPlansPanel, {
        initialWindow: 7,
        initialSummary: SYNTHETIC_SUMMARY,
        initialInsights: [],
        initialPlans: [],
        initialSuggestions: [],
        initialInsightNotice: {
          kind: "error",
          code: "AI_CONSENT_REQUIRED",
          message: cnLongTermPlans.errors.AI_CONSENT_REQUIRED,
        },
        initialSuggestionNotice: {
          kind: "error",
          message: cnLongTermPlans.fallbackReasons.CRISIS_OR_HIGH_RISK_SIGNAL,
          showSafetyLink: true,
        },
      }),
    );

    expect(html).toContain(cnLongTermPlans.insights.generateButton);
    expect(html).toContain(cnLongTermPlans.errors.AI_CONSENT_REQUIRED);
    expect(html).toContain("/cn/auth/overview");
    expect(html).toContain(cnLongTermPlans.suggestions.generateButton);
    expect(html).toContain(
      cnLongTermPlans.fallbackReasons.CRISIS_OR_HIGH_RISK_SIGNAL,
    );
    expect(html).toContain("/cn/safety");
    expect(html).toContain(cnLongTermPlans.safetyLink);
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
    expect(html).toContain("周期长期摘要");
    expect(html).not.toContain("（非 AI）");
    expect(html).toContain("阶段洞察整理（可选）");
    expect(html).toContain("行动建议草稿（可选）");
    expect(html).toContain('<details class="cn-boundary-disclosure">');
    expect(html).not.toContain('<details class="cn-boundary-disclosure" open');
    expect(html).toContain(cnLongTermPlans.boundaryDisclosureTitle);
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

  it("renders deterministic pattern discovery cards, delta tone highlights, grammatical sleep copy, and empty guidance", () => {
    expect(formatSignedDelta(1.2)).toBe("+1.2");
    expect(formatSignedDelta(-0.5)).toBe("-0.5");
    expect(formatSignedDelta(0)).toBe("0.0");

    expect(getEventDeltaTone("mood", 1.0)).toBe("positive");
    expect(getEventDeltaTone("mood", -0.8)).toBe("caution");
    expect(getEventDeltaTone("energy", 0.6)).toBe("positive");
    expect(getEventDeltaTone("stress", 1.5)).toBe("caution");
    expect(getEventDeltaTone("stress", -1.2)).toBe("positive");
    expect(getEventDeltaTone("mood", 0.2)).toBe("neutral");

    // Grammatical phrasing avoids "高出 -0.5 分".
    const mixedSleepCopy = formatSleepComparisonCopy({
      thresholdHours: 7.5,
      sufficientCount: 3,
      insufficientCount: 2,
      sufficientEnergyAverage: 7.8,
      insufficientEnergyAverage: 6.0,
      energyDelta: 1.8,
      sufficientMoodAverage: 6.5,
      insufficientMoodAverage: 7.0,
      moodDelta: -0.5,
    });
    expect(mixedSleepCopy).toContain("高出 +1.8 分");
    expect(mixedSleepCopy).toContain("偏低 0.5 分");
    expect(mixedSleepCopy).not.toContain("高出 -");

    const equalSleepCopy = formatSleepComparisonCopy({
      thresholdHours: 7.5,
      sufficientCount: 2,
      insufficientCount: 2,
      sufficientEnergyAverage: 6.0,
      insufficientEnergyAverage: 6.0,
      energyDelta: 0,
      sufficientMoodAverage: 7.0,
      insufficientMoodAverage: 7.0,
      moodDelta: 0,
    });
    expect(equalSleepCopy).toContain("基本持平");

    const populatedHtml = renderToStaticMarkup(
      createElement(ChinaLongTermPlansPanel, {
        initialWindow: 14,
        initialSummary: {
          ...SYNTHETIC_SUMMARY,
          patternDiscovery: {
            baseMood: 6.6,
            baseStress: 5.5,
            baseEnergy: 6.0,
            eventAttributions: [
              {
                tag: "work",
                count: 4,
                moodAverage: 7.6,
                moodDelta: 1.0,
                stressAverage: 7.6,
                stressDelta: 2.1,
                energyAverage: 6.1,
                energyDelta: 0.1,
              },
            ],
            sleepComparison: {
              thresholdHours: 7.5,
              sufficientCount: 3,
              insufficientCount: 3,
              sufficientEnergyAverage: 7.8,
              insufficientEnergyAverage: 6.0,
              energyDelta: 1.8,
              sufficientMoodAverage: 7.5,
              insufficientMoodAverage: 6.6,
              moodDelta: 0.9,
            },
          },
        },
        initialInsights: [],
        initialPlans: [],
        initialSuggestions: [],
      }),
    );

    expect(populatedHtml).toContain(cnLongTermPlans.patternDiscovery.title);
    expect(populatedHtml).toContain(cnLongTermPlans.patternDiscovery.subtitle);
    expect(populatedHtml).toContain("出现 4 次");
    expect(populatedHtml).toContain("压力均值 7.6，较整体 +2.1");
    expect(populatedHtml).toContain("心情均值 7.6，较整体 +1.0");
    expect(populatedHtml).toContain("cn-delta-positive");
    expect(populatedHtml).toContain("cn-delta-caution");
    expect(populatedHtml).toContain("高出 +1.8 分");
    expect(populatedHtml).toContain("高出 +0.9 分");

    const emptyHtml = renderToStaticMarkup(
      createElement(ChinaLongTermPlansPanel, {
        initialWindow: 7,
        initialSummary: {
          ...SYNTHETIC_SUMMARY,
          patternDiscovery: {
            baseMood: 7.0,
            baseStress: 5.0,
            baseEnergy: 6.0,
            eventAttributions: [],
            sleepComparison: null,
          },
        },
        initialInsights: [],
        initialPlans: [],
        initialSuggestions: [],
      }),
    );
    expect(emptyHtml).toContain(cnLongTermPlans.patternDiscovery.emptyAll);
  });

  it("collapses dismissed insights and plan suggestions into compact bottom drawers with delete controls", async () => {
    const { mockFetch, calls } = createMockFetch((url) => {
      if (url === "/api/cn/long-term/insights-delete") {
        return Response.json({ data: { deleted: true } });
      }
      if (url === "/api/cn/plans/suggestions-delete") {
        return Response.json({ data: { deleted: true } });
      }
      return new Response(null, { status: 404 });
    });

    expect(
      await deleteChinaLongTermInsight("insight_dismissed_1", mockFetch),
    ).toBe(true);
    expect(
      await deleteChinaPlanSuggestion("suggestion_dismissed_1", mockFetch),
    ).toBe(true);
    expect(
      calls
        .filter((c) => c.url !== "/api/cn/auth/session")
        .map((c) => ({ url: c.url, body: c.body })),
    ).toEqual([
      {
        url: "/api/cn/long-term/insights-delete",
        body: { insightId: "insight_dismissed_1" },
      },
      {
        url: "/api/cn/plans/suggestions-delete",
        body: { suggestionId: "suggestion_dismissed_1" },
      },
    ]);

    const dismissedInsight: ChinaLongTermInsightRecord = {
      ...SYNTHETIC_INSIGHT,
      id: "insight_dismissed_1",
      status: "dismissed",
      title: "已忽略的周期洞察标题",
      overview: "这条已忽略洞察的详细正文不应出现在主列表中",
    };
    const dismissedSuggestion: ChinaPlanSuggestionRecord = {
      ...SYNTHETIC_SUGGESTION,
      id: "suggestion_dismissed_1",
      status: "dismissed",
      title: "已忽略的行动建议标题",
      description: "这条已忽略建议的详细说明不应出现在主列表中",
    };

    const htmlWithDismissed = renderToStaticMarkup(
      createElement(ChinaLongTermPlansPanel, {
        initialWindow: 14,
        initialSummary: SYNTHETIC_SUMMARY,
        initialInsights: [SYNTHETIC_INSIGHT, dismissedInsight],
        initialPlans: [],
        initialSuggestions: [SYNTHETIC_SUGGESTION, dismissedSuggestion],
      }),
    );

    // Active drafts stay visible in main list.
    expect(htmlWithDismissed).toContain(SYNTHETIC_INSIGHT.title);
    expect(htmlWithDismissed).toContain(SYNTHETIC_SUGGESTION.title);

    // Dismissed items are collapsed by default in compact drawers without full body prose.
    expect(htmlWithDismissed).toContain(
      '<details class="cn-dismissed-disclosure">',
    );
    expect(htmlWithDismissed).not.toContain(
      '<details class="cn-dismissed-disclosure" open',
    );
    expect(htmlWithDismissed).toContain("已忽略的洞察 (1)");
    expect(htmlWithDismissed).toContain("已忽略的建议草稿 (1)");
    expect(htmlWithDismissed).toContain(dismissedInsight.title);
    expect(htmlWithDismissed).toContain(dismissedSuggestion.title);
    expect(htmlWithDismissed).not.toContain(dismissedInsight.overview);
    expect(htmlWithDismissed).not.toContain(dismissedSuggestion.description);
    expect(htmlWithDismissed).toContain("cn-danger-ghost-btn");

    // When there are no dismissed items, no collapsed drawer is rendered.
    const htmlWithoutDismissed = renderToStaticMarkup(
      createElement(ChinaLongTermPlansPanel, {
        initialWindow: 14,
        initialSummary: SYNTHETIC_SUMMARY,
        initialInsights: [SYNTHETIC_INSIGHT],
        initialPlans: [],
        initialSuggestions: [SYNTHETIC_SUGGESTION],
      }),
    );
    expect(htmlWithoutDismissed).not.toContain("cn-dismissed-disclosure");
  });

  it("renders proven strategies card below summary, supports collapsible low-score list, empty state, and prefill draft helper", () => {
    const summaryWithProven: LongTermSummary = {
      ...SYNTHETIC_SUMMARY,
      provenStrategies: {
        totalEvaluated: 3,
        effective: [
          {
            suggestion: "睡前 15 分钟把手机放到床外并做三次深呼吸",
            attemptCount: 2,
            averageRating: 4.5,
            latestRating: 5,
            latestEntryId: "entry_effective_1",
            latestLocalDate: "2026-11-25",
            latestUpdatedAt: "2026-11-25T22:00:00.000Z",
            latestNote: "今晚入睡轻松不少",
          },
        ],
        lessEffective: [
          {
            suggestion: "午休前喝一杯热花茶",
            attemptCount: 1,
            averageRating: 2,
            latestRating: 2,
            latestEntryId: "entry_low_1",
            latestLocalDate: "2026-11-22",
            latestUpdatedAt: "2026-11-22T12:30:00.000Z",
            latestNote: "感觉对我变化不大",
          },
        ],
      },
    };

    const html = renderToStaticMarkup(
      createElement(ChinaLongTermPlansPanel, {
        initialWindow: 14,
        initialSummary: summaryWithProven,
        initialInsights: [],
        initialPlans: [],
        initialSuggestions: [],
      }),
    );

    // Card appears below 周期长期摘要 and above 状态规律发现.
    const summaryPos = html.indexOf("cn-long-term-summary-heading");
    const provenPos = html.indexOf("cn-proven-strategies-heading");
    const patternPos = html.indexOf("cn-pattern-discovery-heading");
    expect(summaryPos).toBeGreaterThan(-1);
    expect(provenPos).toBeGreaterThan(summaryPos);
    expect(patternPos).toBeGreaterThan(provenPos);

    // High-score proven item shows suggestion, stars/score, attempt count, note, entry link, and prefill button.
    expect(html).toContain(cnLongTermPlans.provenStrategies.title);
    expect(html).toContain("睡前 15 分钟把手机放到床外并做三次深呼吸");
    expect(html).toContain("★★★★★");
    expect(html).toContain("4.5 分");
    expect(html).toContain("实测 2 次");
    expect(html).toContain("今晚入睡轻松不少");
    expect(html).toContain('href="/cn/auth/entries/entry_effective_1"');
    expect(html).toContain(cnLongTermPlans.provenStrategies.prefillPlanButton);

    // Low-score item is inside collapsible <details> (closed by default).
    expect(html).toContain("cn-proven-less-disclosure");
    expect(html).toContain("试过但对我一般的办法 (1)");
    expect(html).toContain("午休前喝一杯热花茶");
    expect(html).toContain('href="/cn/auth/entries/entry_low_1"');

    // Empty state renders gentle guidance.
    const emptyHtml = renderToStaticMarkup(
      createElement(ChinaLongTermPlansPanel, {
        initialWindow: 14,
        initialSummary: {
          ...SYNTHETIC_SUMMARY,
          provenStrategies: {
            effective: [],
            lessEffective: [],
            totalEvaluated: 0,
          },
        },
        initialInsights: [],
        initialPlans: [],
        initialSuggestions: [],
      }),
    );
    expect(emptyHtml).toContain(cnLongTermPlans.provenStrategies.emptyAll);
    expect(emptyHtml).toContain('href="/cn/auth/history"');

    // Helper formatting & prefill draft logic (pure user-confirmed prefill, no auto-save).
    expect(formatProvenStrategyStars(5)).toBe("★★★★★");
    expect(formatProvenStrategyStars(4)).toBe("★★★★☆");
    expect(formatProvenStrategyScore(4.5)).toBe("4.5");
    expect(formatProvenStrategyScore(5)).toBe("5");

    const draft = buildPlanDraftFromProvenStrategy({
      suggestion: "睡前 15 分钟把手机放到床外并做三次深呼吸",
      latestLocalDate: "2026-11-25",
      latestNote: "今晚入睡轻松不少",
    });
    expect(draft.title).toBe("睡前 15 分钟把手机放到床外并做三次深呼吸");
    expect(draft.description).toContain(
      "睡前 15 分钟把手机放到床外并做三次深呼吸",
    );
    expect(draft.description).toContain("2026-11-25");
    expect(draft.description).toContain("今晚入睡轻松不少");

    // Copy stays natural and omits forbidden internal/version terms.
    const copyBlob = JSON.stringify(cnLongTermPlans.provenStrategies);
    expect(copyBlob).not.toContain("中国大陆版");
    expect(copyBlob).not.toContain("国际版");
    expect(copyBlob).not.toContain("非 AI");
  });
});
