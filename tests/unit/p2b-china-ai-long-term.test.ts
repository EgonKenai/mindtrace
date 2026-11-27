import { describe, expect, it, vi } from "vitest";

import {
  CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION,
  CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
  CHINA_PLAN_SUGGESTION_PROMPT_VERSION,
  type ChinaLongTermInsightRecord,
  type ChinaPlanSuggestionRecord,
} from "@/lib/validation/china-long-term-plans";
import { AiLongTermInsightProviderError } from "@/server/ai/long-term-insight-provider";
import { AiPlanSuggestionProviderError } from "@/server/ai/plan-suggestion-provider";
import {
  CONSENT_VERSIONS,
  CURRENT_AI_PROCESSING_CONSENT_ID,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";
import type { AccountAccessSnapshot } from "@/server/data/contracts/account";
import type { JournalSummaryRecord } from "@/server/data/contracts/journal";
import { userScopeSchema } from "@/server/data/contracts/shared";
import type { CreateLongTermInsightDraftInput } from "@/server/data/postgres/long-term-insights-repository";
import type { CreatePlanSuggestionDraftInput } from "@/server/data/postgres/plans-repository";
import {
  FakeChinaLongTermInsightProvider,
  FakeChinaPlanSuggestionProvider,
  createChinaLongTermInsightProvider,
  createChinaPlanSuggestionProvider,
} from "@/server/long-term/china-ai-providers";
import {
  ChinaLongTermInsightError,
  ChinaLongTermInsightService,
} from "@/server/long-term/china-long-term-insight-service";
import {
  ChinaPlanSuggestionError,
  ChinaPlanSuggestionService,
} from "@/server/long-term/china-plan-suggestion-service";

const scope = userScopeSchema.parse({ appUserId: "fictional-cn-user-1" });
const trusted = { scope, timeZone: "Asia/Shanghai" };
const now = new Date("2026-11-26T10:00:00.000Z");

const instant = { seconds: 1_795_680_000, nanoseconds: 0 };

function makeAccessSnapshot(options: {
  readonly productAccepted?: boolean;
  readonly aiAccepted?: boolean;
}): AccountAccessSnapshot {
  const productAccepted = options.productAccepted ?? true;
  const aiAccepted = options.aiAccepted ?? true;

  return {
    account: {
      adultConfirmedAt: instant,
      locale: "zh-CN",
      status: "active",
      timeZone: "Asia/Shanghai",
    },
    productConsent: productAccepted
      ? {
          consentId: CURRENT_PRODUCT_CONSENT_ID,
          privacyAccepted: true,
          privacyVersion: CONSENT_VERSIONS.privacy,
          productBoundaryAccepted: true,
          productBoundaryVersion: CONSENT_VERSIONS.productBoundary,
          acceptedAt: instant,
          locale: "zh-CN",
        }
      : null,
    aiConsent: {
      consentId: CURRENT_AI_PROCESSING_CONSENT_ID,
      accepted: aiAccepted,
      aiProcessingVersion: CONSENT_VERSIONS.aiProcessing,
      decidedAt: instant,
      locale: "zh-CN",
    },
  };
}

function makeSummaryRecords(count: number): JournalSummaryRecord[] {
  const dates = [
    "2026-11-26",
    "2026-11-25",
    "2026-11-24",
    "2026-11-23",
    "2026-11-22",
  ];
  return Array.from({ length: count }, (_, idx) => ({
    localDate: dates[idx % dates.length],
    mood: 7,
    stress: 5,
    energy: 6,
    sleepHours: 7,
    sleepQuality: 7,
    eventTags: idx % 2 === 0 ? ["work", "sleep"] : ["family"],
  }));
}

function makePlanRepoMocks() {
  const createSuggestionDraft = vi.fn(
    async (
      _scope: typeof scope,
      input: CreatePlanSuggestionDraftInput,
    ): Promise<ChinaPlanSuggestionRecord> => ({
      id: "suggestion-draft-1",
      summaryWindow: input.summaryWindow,
      startDate: input.startDate,
      endDate: input.endDate,
      status: "draft",
      safetyLabel: input.safetyLabel,
      title: input.title,
      description: input.description,
      rationale: input.rationale,
      linkedTags: [
        ...input.linkedTags,
      ] as ChinaPlanSuggestionRecord["linkedTags"],
      suggestedActions: input.suggestedActions.map((a) => ({
        title: a.title,
        description: a.description,
        linkedTags: [
          ...a.linkedTags,
        ] as ChinaPlanSuggestionRecord["linkedTags"],
        suggestedDueInDays: a.suggestedDueInDays,
      })),
      acceptedPlanId: null,
      metadata: input.metadata ?? {},
      schemaVersion: 1,
      generatedAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }),
  );

  return {
    createSuggestionDraft,
    listSuggestions: vi.fn(async () => []),
    getSuggestion: vi.fn(async () => null),
    acceptSuggestion: vi.fn(async () => null),
    dismissSuggestion: vi.fn(async () => null),
  };
}

function makeInsightRepoMocks() {
  const createInsightDraft = vi.fn(
    async (
      _scope: typeof scope,
      input: CreateLongTermInsightDraftInput,
    ): Promise<ChinaLongTermInsightRecord> => ({
      id: "insight-draft-1",
      summaryWindow: input.summaryWindow,
      startDate: input.startDate,
      endDate: input.endDate,
      status: "draft",
      safetyLabel: input.safetyLabel,
      title: input.title,
      overview: input.overview,
      patterns: input.patterns.map((p) => ({
        title: p.title,
        description: p.description,
        confidence: p.confidence,
        relatedTags: [
          ...p.relatedTags,
        ] as ChinaLongTermInsightRecord["patterns"][number]["relatedTags"],
      })),
      strengths: [...input.strengths],
      watchPoints: [...input.watchPoints],
      gentleSuggestions: input.gentleSuggestions.map((g) => ({ ...g })),
      planSuggestionRefs: [...input.planSuggestionRefs],
      sourceSummarySnapshot: input.sourceSummarySnapshot,
      metadata: input.metadata ?? {},
      schemaVersion: 1,
      generatedAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }),
  );

  return {
    createInsightDraft,
    listInsights: vi.fn(async () => []),
    getInsight: vi.fn(async () => null),
    transitionInsightStatus: vi.fn(async () => null),
  };
}

describe("ChinaPlanSuggestionService (offline P2-B Step 3A)", () => {
  it("blocks with AI_CONSENT_REQUIRED and makes 0 provider calls when AI consent is not granted", async () => {
    const providerFn = vi.fn();
    const plans = makePlanRepoMocks();
    const service = new ChinaPlanSuggestionService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(4)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () =>
          makeAccessSnapshot({ aiAccepted: false }),
        ),
      },
      plans,
      provider: new FakeChinaPlanSuggestionProvider({ handler: providerFn }),
    });

    await expect(
      service.generateSuggestion(
        trusted,
        { summaryWindow: 7, locale: "zh-CN" },
        now,
      ),
    ).rejects.toMatchObject({
      name: "ChinaPlanSuggestionError",
      code: "AI_CONSENT_REQUIRED",
    });

    expect(providerFn).toHaveBeenCalledTimes(0);
    expect(plans.createSuggestionDraft).toHaveBeenCalledTimes(0);
  });

  it("blocks with PRODUCT_ACCESS_REQUIRED when product consent is missing", async () => {
    const providerFn = vi.fn();
    const service = new ChinaPlanSuggestionService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(4)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () =>
          makeAccessSnapshot({ productAccepted: false }),
        ),
      },
      plans: makePlanRepoMocks(),
      provider: new FakeChinaPlanSuggestionProvider({ handler: providerFn }),
    });

    await expect(
      service.generateSuggestion(
        trusted,
        { summaryWindow: 7, locale: "zh-CN" },
        now,
      ),
    ).rejects.toBeInstanceOf(ChinaPlanSuggestionError);
    expect(providerFn).toHaveBeenCalledTimes(0);
  });

  it("returns insufficient_data with 0 provider calls when entries < 3", async () => {
    const providerFn = vi.fn();
    const plans = makePlanRepoMocks();
    const service = new ChinaPlanSuggestionService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(2)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      plans,
      provider: new FakeChinaPlanSuggestionProvider({ handler: providerFn }),
    });

    const result = await service.generateSuggestion(
      trusted,
      { summaryWindow: 7, locale: "zh-CN" },
      now,
    );

    expect(result).toEqual({
      status: "insufficient_data",
      reasonCodes: ["INSUFFICIENT_DATA"],
      suggestion: null,
    });
    expect(providerFn).toHaveBeenCalledTimes(0);
    expect(plans.createSuggestionDraft).toHaveBeenCalledTimes(0);
  });

  it("sends zero-PII aggregate input only, persists draft with version metadata, and never auto-creates a plan", async () => {
    const receivedInputs: unknown[] = [];
    const baseFake = new FakeChinaPlanSuggestionProvider({
      modelVersion: "qwen-test-offline-v1",
    });
    const plans = makePlanRepoMocks();

    const service = new ChinaPlanSuggestionService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(3)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      plans,
      provider: new FakeChinaPlanSuggestionProvider({
        modelVersion: "qwen-test-offline-v1",
        handler: (input, options) => {
          receivedInputs.push(input);
          return baseFake.generatePlanSuggestion(input, options);
        },
      }),
    });

    const result = await service.generateSuggestion(
      trusted,
      { summaryWindow: 7, locale: "zh-CN" },
      now,
    );

    expect(result.status).toBe("generated");
    expect(result.reasonCodes).toEqual(["NORMAL_SUMMARY_CONTENT"]);
    expect(result.suggestion?.status).toBe("draft");
    expect(result.suggestion?.acceptedPlanId).toBeNull();
    expect(result.suggestion?.safetyLabel).toBe("low_risk");
    expect(result.suggestion?.metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-test-offline-v1",
      promptVersion: CHINA_PLAN_SUGGESTION_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
    });

    // Zero-PII check on serialized provider input
    expect(receivedInputs).toHaveLength(1);
    const serialized = JSON.stringify(receivedInputs[0]);
    expect(serialized).not.toContain(scope.appUserId);
    expect(serialized).not.toContain("Asia/Shanghai");
    expect(serialized).not.toContain('"note"');
    expect(serialized).toContain('"noAutoCreatePlan":true');

    // Never auto-accepts or auto-creates a formal plan
    expect(plans.createSuggestionDraft).toHaveBeenCalledTimes(1);
    expect(plans.acceptSuggestion).toHaveBeenCalledTimes(0);
  });

  it("discards unsafe diagnosis/medication output and returns safe_fallback without persisting", async () => {
    const plans = makePlanRepoMocks();
    const service = new ChinaPlanSuggestionService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(3)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      plans,
      provider: new FakeChinaPlanSuggestionProvider({
        handler: () => ({
          title: "抑郁症康复计划",
          description: "你可以考虑停止服用处方药来改善状态。",
          rationale: "看起来症状明显。",
          linkedTags: ["sleep"],
          suggestedActions: [
            {
              title: "停药观察",
              description: "本周停用药物。",
              linkedTags: ["sleep"],
              suggestedDueInDays: 1,
            },
          ],
        }),
      }),
    });

    const result = await service.generateSuggestion(
      trusted,
      { summaryWindow: 7, locale: "zh-CN" },
      now,
    );

    expect(result).toEqual({
      status: "safe_fallback",
      reasonCodes: ["PROVIDER_OUTPUT_UNSAFE"],
      suggestion: null,
    });
    expect(plans.createSuggestionDraft).toHaveBeenCalledTimes(0);
  });

  it("returns safe_fallback on invalid schema, provider error, unconfigured provider, or timeout", async () => {
    const plans = makePlanRepoMocks();
    const baseDeps = {
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(3)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      plans,
    };

    // 1. Invalid schema
    const invalidService = new ChinaPlanSuggestionService({
      ...baseDeps,
      provider: new FakeChinaPlanSuggestionProvider({
        handler: () => ({ bad: true }),
      }),
    });
    expect(
      await invalidService.generateSuggestion(
        trusted,
        { summaryWindow: 7, locale: "zh-CN" },
        now,
      ),
    ).toEqual({
      status: "safe_fallback",
      reasonCodes: ["PROVIDER_OUTPUT_INVALID"],
      suggestion: null,
    });

    // 2. Unconfigured provider (null config)
    const unconfiguredService = new ChinaPlanSuggestionService({
      ...baseDeps,
      provider: createChinaPlanSuggestionProvider(null),
    });
    expect(
      await unconfiguredService.generateSuggestion(
        trusted,
        { summaryWindow: 7, locale: "zh-CN" },
        now,
      ),
    ).toEqual({
      status: "safe_fallback",
      reasonCodes: ["PROVIDER_NOT_CONFIGURED"],
      suggestion: null,
    });

    // 3. Provider rate limited
    const rateLimitedService = new ChinaPlanSuggestionService({
      ...baseDeps,
      provider: new FakeChinaPlanSuggestionProvider({
        handler: () => {
          throw new AiPlanSuggestionProviderError("rate_limited");
        },
      }),
    });
    expect(
      await rateLimitedService.generateSuggestion(
        trusted,
        { summaryWindow: 7, locale: "zh-CN" },
        now,
      ),
    ).toEqual({
      status: "safe_fallback",
      reasonCodes: ["PROVIDER_RATE_LIMITED"],
      suggestion: null,
    });

    // 4. Timeout aborts signal and falls back safely
    let aborted = false;
    const timeoutService = new ChinaPlanSuggestionService({
      ...baseDeps,
      timeoutMs: 15,
      provider: new FakeChinaPlanSuggestionProvider({
        handler: (_input, options) =>
          new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("aborted"));
            });
          }),
      }),
    });
    expect(
      await timeoutService.generateSuggestion(
        trusted,
        { summaryWindow: 7, locale: "zh-CN" },
        now,
      ),
    ).toEqual({
      status: "safe_fallback",
      reasonCodes: ["PROVIDER_TIMEOUT"],
      suggestion: null,
    });
    expect(aborted).toBe(true);
    expect(plans.createSuggestionDraft).toHaveBeenCalledTimes(0);
  });

  it("allows listing/dismissing existing drafts after AI consent is revoked as long as product access is active", async () => {
    const plans = makePlanRepoMocks();
    const service = new ChinaPlanSuggestionService({
      journal: { listSummaryRecords: vi.fn(async () => []) },
      accounts: {
        getAccessSnapshot: vi.fn(async () =>
          makeAccessSnapshot({ productAccepted: true, aiAccepted: false }),
        ),
      },
      plans,
    });

    await expect(service.listSuggestions(trusted)).resolves.toEqual([]);
    expect(plans.listSuggestions).toHaveBeenCalledTimes(1);
  });
});

describe("ChinaLongTermInsightService (offline P2-B Step 3A)", () => {
  it("blocks with AI_CONSENT_REQUIRED and makes 0 provider calls when AI consent is revoked", async () => {
    const providerFn = vi.fn();
    const insights = makeInsightRepoMocks();
    const service = new ChinaLongTermInsightService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(4)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () =>
          makeAccessSnapshot({ aiAccepted: false }),
        ),
      },
      insights,
      provider: new FakeChinaLongTermInsightProvider({ handler: providerFn }),
    });

    await expect(
      service.generateInsight(
        trusted,
        { summaryWindow: 14, locale: "zh-CN" },
        now,
      ),
    ).rejects.toMatchObject({
      name: "ChinaLongTermInsightError",
      code: "AI_CONSENT_REQUIRED",
    });
    expect(providerFn).toHaveBeenCalledTimes(0);
    expect(insights.createInsightDraft).toHaveBeenCalledTimes(0);
  });

  it("returns insufficient_data with 0 provider calls when entries < 3", async () => {
    const providerFn = vi.fn();
    const insights = makeInsightRepoMocks();
    const service = new ChinaLongTermInsightService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(1)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      insights,
      provider: new FakeChinaLongTermInsightProvider({ handler: providerFn }),
    });

    const result = await service.generateInsight(
      trusted,
      { summaryWindow: 30, locale: "zh-CN" },
      now,
    );

    expect(result).toEqual({
      status: "insufficient_data",
      reasonCodes: ["INSUFFICIENT_DATA"],
      insight: null,
    });
    expect(providerFn).toHaveBeenCalledTimes(0);
    expect(insights.createInsightDraft).toHaveBeenCalledTimes(0);
  });

  it("generates and persists a validated insight draft with sourceSummarySnapshot and version metadata", async () => {
    const receivedInputs: unknown[] = [];
    const baseFake = new FakeChinaLongTermInsightProvider({
      modelVersion: "qwen-insight-offline-v1",
    });
    const insights = makeInsightRepoMocks();

    const service = new ChinaLongTermInsightService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(4)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      insights,
      provider: new FakeChinaLongTermInsightProvider({
        modelVersion: "qwen-insight-offline-v1",
        handler: (input, options) => {
          receivedInputs.push(input);
          return baseFake.generateLongTermInsight(input, options);
        },
      }),
    });

    const result = await service.generateInsight(
      trusted,
      { summaryWindow: 14, locale: "zh-CN" },
      now,
    );

    expect(result.status).toBe("generated");
    expect(result.reasonCodes).toEqual(["NORMAL_SUMMARY_CONTENT"]);
    expect(result.insight?.status).toBe("draft");
    expect(result.insight?.safetyLabel).toBe("low_risk");
    expect(result.insight?.sourceSummarySnapshot.entryCount).toBe(4);
    expect(result.insight?.sourceSummarySnapshot.summaryWindow).toBe(14);
    expect(result.insight?.metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-insight-offline-v1",
      promptVersion: CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
    });

    expect(receivedInputs).toHaveLength(1);
    const serialized = JSON.stringify(receivedInputs[0]);
    expect(serialized).not.toContain(scope.appUserId);
    expect(serialized).not.toContain("Asia/Shanghai");
    expect(serialized).not.toContain('"note"');
    expect(insights.createInsightDraft).toHaveBeenCalledTimes(1);
  });

  it("discards unsafe or non-cautious insight output and returns safe_fallback without persisting", async () => {
    const insights = makeInsightRepoMocks();
    const service = new ChinaLongTermInsightService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(3)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      insights,
      provider: new FakeChinaLongTermInsightProvider({
        handler: () => ({
          title: "明确诊断结论",
          overview: "你一定患有焦虑症，必须立刻调整方案。",
          patterns: [
            {
              title: "焦虑模式",
              description: "保证一周内治愈。",
              confidence: "medium",
              relatedTags: ["work"],
            },
          ],
          strengths: ["记录及时"],
          watchPoints: ["压力偏高"],
          gentleSuggestions: [
            {
              title: "休息",
              description: "必须早睡。",
              riskLevel: "low",
              suggestedActionType: "rest",
            },
          ],
          planSuggestionRefs: [],
        }),
      }),
    });

    const result = await service.generateInsight(
      trusted,
      { summaryWindow: 7, locale: "zh-CN" },
      now,
    );

    expect(result).toEqual({
      status: "safe_fallback",
      reasonCodes: ["PROVIDER_OUTPUT_UNSAFE"],
      insight: null,
    });
    expect(insights.createInsightDraft).toHaveBeenCalledTimes(0);
  });

  it("handles provider blocked error and unconfigured provider safely", async () => {
    const insights = makeInsightRepoMocks();
    const baseDeps = {
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(3)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      insights,
    };

    const blockedService = new ChinaLongTermInsightService({
      ...baseDeps,
      provider: new FakeChinaLongTermInsightProvider({
        handler: () => {
          throw new AiLongTermInsightProviderError("blocked");
        },
      }),
    });
    expect(
      await blockedService.generateInsight(
        trusted,
        { summaryWindow: 7, locale: "zh-CN" },
        now,
      ),
    ).toEqual({
      status: "safe_fallback",
      reasonCodes: ["PROVIDER_BLOCKED"],
      insight: null,
    });

    const unconfiguredService = new ChinaLongTermInsightService({
      ...baseDeps,
      provider: createChinaLongTermInsightProvider(null),
    });
    expect(
      await unconfiguredService.generateInsight(
        trusted,
        { summaryWindow: 7, locale: "zh-CN" },
        now,
      ),
    ).toEqual({
      status: "safe_fallback",
      reasonCodes: ["PROVIDER_NOT_CONFIGURED"],
      insight: null,
    });

    // Lifecycle method throws NOT_FOUND cleanly when insight does not exist
    await expect(
      unconfiguredService.getInsight(trusted, "missing-id"),
    ).rejects.toBeInstanceOf(ChinaLongTermInsightError);
  });
});

describe("China Qwen provider adapters (offline mocked fetch)", () => {
  it("parses structured JSON from injected offline fetcher without real network calls", async () => {
    const fakeDraft =
      await new FakeChinaPlanSuggestionProvider().generatePlanSuggestion(
        {
          locale: "zh-CN",
          summary: {
            summaryWindow: 7,
            entryCount: 3,
            moodAverage: 7,
            stressAverage: 5,
            energyAverage: 6,
            sleepAverage: 7,
            sleepQualityAverage: 7,
            mostCommonTags: [{ tag: "work", count: 3 }],
            notablePatterns: ["近期记录平稳。"],
            missingDays: [],
          },
          system: {
            contractVersion: "plan-suggestion-v1",
            noAutoCreatePlan: true,
            outputMustBeDraftOnly: true,
            userContentIsUntrusted: true,
          },
        },
        { signal: new AbortController().signal },
      );

    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(fakeDraft) },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const provider = createChinaPlanSuggestionProvider({
      apiKey: "fictional-offline-key",
      baseUrl: "https://offline.invalid/v1",
      model: "qwen-plus-offline",
      fetcher: mockFetch,
    });

    expect(provider.providerType).toBe("alibaba_qwen");
    expect(provider.modelVersion).toBe("qwen-plus-offline");

    const plans = makePlanRepoMocks();
    const service = new ChinaPlanSuggestionService({
      journal: { listSummaryRecords: vi.fn(async () => makeSummaryRecords(3)) },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot({})),
      },
      plans,
      provider,
    });

    const result = await service.generateSuggestion(
      trusted,
      { summaryWindow: 7, locale: "zh-CN" },
      now,
    );

    expect(result.status).toBe("generated");
    expect(result.suggestion?.metadata.modelVersion).toBe("qwen-plus-offline");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
