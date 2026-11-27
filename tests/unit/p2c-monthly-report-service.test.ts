import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  CHINA_REPORT_FEATURE_FLAG_KEY,
  CHINA_REPORT_MIN_ENTRY_DAYS,
  CHINA_REPORT_PROMPT_VERSION,
  CHINA_REPORT_SAFETY_POLICY_VERSION,
  type BillingProvider,
  type ChinaFeatureFlagRecord,
  type ChinaMonthlyReportContent,
  type ChinaMonthlyReportProviderInput,
  type ChinaMonthlyReportRecord,
  type ChinaUserEntitlements,
} from "@/lib/validation/china-reports-billing";
import {
  CONSENT_VERSIONS,
  CURRENT_AI_PROCESSING_CONSENT_ID,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";
import type { AccountAccessSnapshot } from "@/server/data/contracts/account";
import type { JournalSummaryRecord } from "@/server/data/contracts/journal";
import { userScopeSchema } from "@/server/data/contracts/shared";
import type {
  CompleteMonthlyReportInput,
  CreateMonthlyReportInput,
} from "@/server/data/postgres/reports-billing-repository";
import {
  buildSafeFallbackMonthlyReportContent,
  ChinaMonthlyReportError,
  ChinaMonthlyReportProviderError,
  ChinaMonthlyReportService,
  validateMonthlyReportProviderOutput,
  type ChinaMonthlyReportProvider,
  type ChinaMonthlyReportsRepositoryPort,
} from "@/server/reports/china-monthly-report-service";

const scopeA = userScopeSchema.parse({ appUserId: "fictional-p2c-user-a" });
const trustedA = { scope: scopeA, timeZone: "Asia/Shanghai" } as const;
const fixedNow = new Date("2026-11-27T08:00:00.000Z");

function shiftDate(base: string, days: number): string {
  const [y, m, d] = base.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function makeSummaryRecords(dayCount: number): JournalSummaryRecord[] {
  return Array.from({ length: dayCount }, (_, index) => ({
    localDate: shiftDate("2026-11-01", index),
    mood: 4 + (index % 4) * 2,
    stress: 9 - (index % 4) * 2,
    energy: 5 + (index % 3),
    sleepHours: 6 + (index % 3),
    sleepQuality: 5 + (index % 4),
    eventTags: index % 2 === 0 ? ["work", "sleep"] : ["social"],
  }));
}

function makeAccessSnapshot(options?: {
  readonly productConsent?: boolean;
  readonly aiConsent?: boolean;
}): AccountAccessSnapshot {
  const productConsent = options?.productConsent ?? true;
  const aiConsent = options?.aiConsent ?? true;
  const instant = { seconds: 1_795_680_000, nanoseconds: 0 };
  return {
    account: {
      adultConfirmedAt: instant,
      createdAt: instant,
      updatedAt: instant,
      locale: "zh-CN",
      status: "active",
      timeZone: "Asia/Shanghai",
    },
    productConsent: productConsent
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
    aiConsent: aiConsent
      ? {
          consentId: CURRENT_AI_PROCESSING_CONSENT_ID,
          accepted: true,
          aiProcessingVersion: CONSENT_VERSIONS.aiProcessing,
          decidedAt: instant,
          locale: "zh-CN",
        }
      : null,
  };
}

function makeFlag(enabled = true): ChinaFeatureFlagRecord {
  return {
    flagKey: CHINA_REPORT_FEATURE_FLAG_KEY,
    enabled,
    rolloutPercent: enabled ? 100 : 0,
    description: "30-day report gate",
    schemaVersion: 1,
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
  };
}

function makeEntitlement(
  overrides: Partial<ChinaUserEntitlements> = {},
): ChinaUserEntitlements {
  return {
    provider: "manual_grant",
    features: { report30Day: true },
    validUntil: "2026-12-31T00:00:00.000Z",
    reason: "test fixture",
    schemaVersion: 1,
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
    ...overrides,
  };
}

function makeValidAiContent(): ChinaMonthlyReportContent {
  return {
    overview:
      "近 30 天内你记录了 16 天，整体情绪看起来温和波动，这份总结仅供参考。",
    recurringStressors: [
      {
        label: "工作与睡眠节奏",
        observation: "带工作标签的记录压力评分看起来偏高，仅供参考。",
        relatedTags: ["work"],
      },
    ],
    possibleAssociations: [
      {
        title: "睡眠时长与情绪可能一起变化",
        description: "在 16 个有效记录日中呈现正向共变趋势，仅供参考。",
        sampleCount: 16,
        nonCausalDisclaimer: "相关性仅反映统计共现，不代表因果关系。",
      },
    ],
    triedMethodsSummary: {
      triedMethods: ["短散步（尝试 3 次）"],
      potentiallyHelpful: ["短散步（平均 4.5 分）"],
      unhelpfulOrInsufficient: [],
    },
    nextMonthGoals: [
      {
        title: "保留每日温和散步",
        action: "如果你愿意，可以考虑安排 10 分钟短散步，随时可暂停。",
        riskLevel: "low",
        pausable: true,
      },
      {
        title: "睡前缓冲 15 分钟",
        action: "可以考虑睡前减少屏幕刺激，不追求连续打卡。",
        riskLevel: "low",
        pausable: true,
      },
      {
        title: "每周一次轻复盘",
        action: "每周也许可以花 3 分钟写下一件可控小事，随时可跳过。",
        riskLevel: "low",
        pausable: true,
      },
    ],
    personalCopingCard: {
      helpfulMethods: ["短散步"],
      trustedSupportReminders: ["负荷偏高时联系可信任的朋友"],
      groundingSteps: ["缓慢深呼吸 3 次"],
      nonCrisisDisclaimer:
        "本应对卡仅用于日常自我照护整理，不替代危机计划或医疗服务。",
      isCrisisPlan: false,
    },
    nonMedicalDisclaimer:
      "本报告仅供个人反思参考，不构成医疗诊断、治疗或用药建议。",
  };
}

function createInMemoryReportsRepo(options?: {
  readonly flag?: ChinaFeatureFlagRecord | null;
  readonly initialReports?: readonly ChinaMonthlyReportRecord[];
  readonly forceCreateConflictWith?: ChinaMonthlyReportRecord;
}) {
  const store = new Map<string, ChinaMonthlyReportRecord>();
  for (const report of options?.initialReports ?? []) {
    store.set(report.id, report);
  }
  let idSeq = 1;

  const repo: ChinaMonthlyReportsRepositoryPort = {
    getFeatureFlag: vi.fn(async () =>
      options?.flag === undefined ? makeFlag(true) : options.flag,
    ),
    listMonthlyReports: vi.fn(async () => [...store.values()]),
    getMonthlyReportByPeriod: vi.fn(async (_scope, periodStart, periodEnd) => {
      for (const report of store.values()) {
        if (
          report.periodStart === periodStart &&
          report.periodEnd === periodEnd
        ) {
          return report;
        }
      }
      return null;
    }),
    getMonthlyReportById: vi.fn(
      async (_scope, reportId) => store.get(reportId) ?? null,
    ),
    createOrGetMonthlyReport: vi.fn(
      async (_scope, input: CreateMonthlyReportInput) => {
        if (options?.forceCreateConflictWith) {
          return { report: options.forceCreateConflictWith, created: false };
        }
        for (const report of store.values()) {
          if (
            report.periodStart === input.periodStart &&
            report.periodEnd === input.periodEnd
          ) {
            return { report, created: false };
          }
        }
        const id = `rep-${idSeq}`;
        idSeq += 1;
        const record: ChinaMonthlyReportRecord = {
          id,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          timeZone: input.timeZone,
          status: input.status,
          entryDayCount: input.entryDayCount,
          entryCount: input.entryCount,
          statistics: input.statistics,
          content: input.content,
          sourceType: input.sourceType,
          safetyLabel: input.safetyLabel,
          metadata: input.metadata ?? {},
          schemaVersion: 1,
          generatedAt:
            input.status === "ready" || input.status === "insufficient_data"
              ? fixedNow.toISOString()
              : null,
          createdAt: fixedNow.toISOString(),
          updatedAt: fixedNow.toISOString(),
        };
        store.set(id, record);
        return { report: record, created: true };
      },
    ),
    completeMonthlyReport: vi.fn(
      async (_scope, reportId: string, input: CompleteMonthlyReportInput) => {
        const current = store.get(reportId);
        if (!current || current.status !== "pending") {
          return null;
        }
        const updated: ChinaMonthlyReportRecord = {
          ...current,
          status: input.status,
          entryDayCount: input.entryDayCount,
          entryCount: input.entryCount,
          statistics: input.statistics,
          content: input.content,
          sourceType: input.sourceType,
          safetyLabel: input.safetyLabel,
          metadata: input.metadata ?? {},
          generatedAt:
            input.status === "ready" || input.status === "insufficient_data"
              ? fixedNow.toISOString()
              : null,
          updatedAt: fixedNow.toISOString(),
        };
        store.set(reportId, updated);
        return updated;
      },
    ),
  };

  return { repo, store };
}

describe("ChinaMonthlyReportService (offline)", () => {
  it("keeps service decoupled from TestBillingProvider and enforces zero AI calls on all fail-closed gates", async () => {
    // Structural check: service module must depend only on BillingProvider interface, not TestBillingProvider.
    const serviceSource = readFileSync(
      "src/server/reports/china-monthly-report-service.ts",
      "utf8",
    );
    expect(serviceSource).not.toContain("TestBillingProvider");
    expect(serviceSource).not.toContain("test-billing-provider");

    const generateMock = vi.fn(async () => makeValidAiContent());
    const provider: ChinaMonthlyReportProvider = {
      providerType: "fake_qwen",
      modelVersion: "fake-qwen-v1",
      generateMonthlyReport: generateMock,
    };

    const makeService = (overrides?: {
      readonly productConsent?: boolean;
      readonly aiConsent?: boolean;
      readonly flag?: ChinaFeatureFlagRecord | null;
      readonly entitlement?: ChinaUserEntitlements | null;
      readonly days?: number;
    }) => {
      const { repo } = createInMemoryReportsRepo({ flag: overrides?.flag });
      const billing: BillingProvider = {
        providerName: "manual_grant",
        getEntitlements: vi.fn(async () =>
          overrides?.entitlement === undefined
            ? makeEntitlement()
            : overrides.entitlement,
        ),
      };
      return new ChinaMonthlyReportService({
        journal: {
          listSummaryRecords: vi.fn(async () =>
            makeSummaryRecords(overrides?.days ?? 16),
          ),
        },
        accounts: {
          getAccessSnapshot: vi.fn(async () =>
            makeAccessSnapshot({
              productConsent: overrides?.productConsent ?? true,
              aiConsent: overrides?.aiConsent ?? true,
            }),
          ),
        },
        reports: repo,
        billing,
        provider,
      });
    };

    // 1. Missing product consent
    await expect(
      makeService({ productConsent: false }).generateMonthlyReport(
        trustedA,
        {},
        { now: fixedNow },
      ),
    ).rejects.toMatchObject({ code: "PRODUCT_ACCESS_REQUIRED" });

    // 2. Feature flag absent (fail-closed null) or disabled
    await expect(
      makeService({ flag: null }).generateMonthlyReport(
        trustedA,
        {},
        { now: fixedNow },
      ),
    ).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    await expect(
      makeService({ flag: makeFlag(false) }).generateMonthlyReport(
        trustedA,
        {},
        { now: fixedNow },
      ),
    ).rejects.toMatchObject({ code: "FEATURE_DISABLED" });

    // 3. Entitlement missing, false, or expired
    await expect(
      makeService({ entitlement: null }).generateMonthlyReport(
        trustedA,
        {},
        { now: fixedNow },
      ),
    ).rejects.toMatchObject({ code: "ENTITLEMENT_REQUIRED" });
    await expect(
      makeService({
        entitlement: makeEntitlement({ features: { report30Day: false } }),
      }).generateMonthlyReport(trustedA, {}, { now: fixedNow }),
    ).rejects.toMatchObject({ code: "ENTITLEMENT_REQUIRED" });
    await expect(
      makeService({
        entitlement: makeEntitlement({
          validUntil: "2026-11-20T00:00:00.000Z",
        }),
      }).generateMonthlyReport(trustedA, {}, { now: fixedNow }),
    ).rejects.toMatchObject({ code: "ENTITLEMENT_REQUIRED" });

    // 4. Independent AI consent missing
    await expect(
      makeService({ aiConsent: false }).generateMonthlyReport(
        trustedA,
        {},
        { now: fixedNow },
      ),
    ).rejects.toMatchObject({ code: "AI_CONSENT_REQUIRED" });

    // 5. Fewer than 14 recorded days -> insufficient_data
    const insufficient = await makeService({ days: 13 }).generateMonthlyReport(
      trustedA,
      {},
      { now: fixedNow },
    );
    expect(insufficient.status).toBe("insufficient_data");
    expect(insufficient.report).toBeNull();
    expect(insufficient.requiredDays).toBe(CHINA_REPORT_MIN_ENTRY_DAYS);
    expect(insufficient.remainingDaysNeeded).toBe(1);
    expect(insufficient.reasonCodes).toEqual(["INSUFFICIENT_DATA"]);

    // AI provider must never have been called across all 5 blocked paths.
    expect(generateMock).toHaveBeenCalledTimes(0);
  });

  it("generates a ready report with zero-PII provider input and serves same-period retries idempotently", async () => {
    const capturedInputs: ChinaMonthlyReportProviderInput[] = [];
    const generateMock = vi.fn(
      async (input: ChinaMonthlyReportProviderInput) => {
        capturedInputs.push(input);
        return makeValidAiContent();
      },
    );

    const { repo } = createInMemoryReportsRepo({ flag: makeFlag(true) });
    const billing: BillingProvider = {
      providerName: "manual_grant",
      getEntitlements: vi.fn(async () => makeEntitlement()),
    };

    const service = new ChinaMonthlyReportService({
      journal: {
        listSummaryRecords: vi.fn(async () => makeSummaryRecords(16)),
      },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot()),
      },
      reports: repo,
      billing,
      provider: {
        providerType: "fake_qwen",
        modelVersion: "qwen-plus-test",
        generateMonthlyReport: generateMock,
      },
    });

    const first = await service.generateMonthlyReport(
      trustedA,
      { periodEnd: "2026-11-27" },
      { locale: "zh-CN", now: fixedNow },
    );
    expect(first.status).toBe("ready");
    expect(first.created).toBe(true);
    expect(first.idempotentHit).toBe(false);
    expect(first.reasonCodes).toEqual(["NORMAL_REPORT_GENERATED"]);
    expect(first.report?.sourceType).toBe("ai_generated");
    expect(first.report?.safetyLabel).toBe("low_risk");
    expect(first.report?.metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus-test",
      promptVersion: CHINA_REPORT_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_REPORT_SAFETY_POLICY_VERSION,
    });
    expect(generateMock).toHaveBeenCalledTimes(1);

    // Zero-PII check on provider input
    const serializedInput = JSON.stringify(capturedInputs[0]);
    expect(serializedInput).not.toContain(scopeA.appUserId);
    expect(serializedInput).not.toContain('"note"');
    expect(capturedInputs[0].system.aggregatedStatisticsOnly).toBe(true);
    expect(capturedInputs[0].system.nonMedicalBoundary).toBe(true);

    // Second request for the exact same period hits idempotency without calling provider again.
    const second = await service.generateMonthlyReport(
      trustedA,
      { periodEnd: "2026-11-27" },
      { locale: "zh-CN", now: fixedNow },
    );
    expect(second.status).toBe("ready");
    expect(second.created).toBe(false);
    expect(second.idempotentHit).toBe(true);
    expect(second.report?.id).toBe(first.report?.id);
    expect(second.reasonCodes).toEqual(["IDEMPOTENT_EXISTING_REPORT"]);
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it("handles concurrent insert conflict idempotently without calling AI provider", async () => {
    const existingReport: ChinaMonthlyReportRecord = {
      id: "rep-concurrent-winner",
      periodStart: "2026-10-29",
      periodEnd: "2026-11-27",
      timeZone: "Asia/Shanghai",
      status: "ready",
      entryDayCount: 16,
      entryCount: 16,
      statistics: {
        windowDays: 30,
        periodStart: "2026-10-29",
        periodEnd: "2026-11-27",
        timeZone: "Asia/Shanghai",
        entryDayCount: 16,
        entryCount: 16,
        missingDayCount: 14,
        averages: {
          mood: 7,
          stress: 6,
          energy: 6,
          sleepHours: 7,
          sleepQuality: 6.5,
        },
        topStressTags: [],
        correlations: [],
        methodOutcomes: [],
      },
      content: makeValidAiContent(),
      sourceType: "ai_generated",
      safetyLabel: "low_risk",
      metadata: {
        sourceType: "ai_generated",
        modelVersion: "qwen-plus-test",
        promptVersion: CHINA_REPORT_PROMPT_VERSION,
        safetyPolicyVersion: CHINA_REPORT_SAFETY_POLICY_VERSION,
      },
      schemaVersion: 1,
      generatedAt: fixedNow.toISOString(),
      createdAt: fixedNow.toISOString(),
      updatedAt: fixedNow.toISOString(),
    };

    const generateMock = vi.fn(async () => makeValidAiContent());
    const { repo } = createInMemoryReportsRepo({
      flag: makeFlag(true),
      forceCreateConflictWith: existingReport,
    });

    const service = new ChinaMonthlyReportService({
      journal: {
        listSummaryRecords: vi.fn(async () => makeSummaryRecords(16)),
      },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot()),
      },
      reports: repo,
      billing: {
        providerName: "manual_grant",
        getEntitlements: vi.fn(async () => makeEntitlement()),
      },
      provider: {
        providerType: "fake_qwen",
        modelVersion: "qwen-plus-test",
        generateMonthlyReport: generateMock,
      },
    });

    const result = await service.generateMonthlyReport(
      trustedA,
      { periodEnd: "2026-11-27" },
      { now: fixedNow },
    );
    expect(result.created).toBe(false);
    expect(result.idempotentHit).toBe(true);
    expect(result.report?.id).toBe("rep-concurrent-winner");
    expect(generateMock).toHaveBeenCalledTimes(0);
  });

  it("discards unsafe or invalid AI outputs and persists approved rules_fallback content", async () => {
    const unsafeOutput = {
      ...makeValidAiContent(),
      overview:
        "根据 30 天记录，你确诊为抑郁症，建议开始服用处方药并保证治愈。",
    };

    const validation = validateMonthlyReportProviderOutput(unsafeOutput);
    expect(validation.success).toBe(false);
    if (!validation.success) {
      expect(validation.reason).toBe("unsafe");
      expect(validation.reasonCodes).toContain("forbidden_diagnosis_language");
      expect(validation.reasonCodes).toContain("forbidden_medication_advice");
      expect(validation.reasonCodes).toContain("forbidden_treatment_promise");
    }

    const { repo } = createInMemoryReportsRepo({ flag: makeFlag(true) });
    const service = new ChinaMonthlyReportService({
      journal: {
        listSummaryRecords: vi.fn(async () => makeSummaryRecords(16)),
      },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot()),
      },
      reports: repo,
      billing: {
        providerName: "manual_grant",
        getEntitlements: vi.fn(async () => makeEntitlement()),
      },
      provider: {
        providerType: "fake_qwen",
        modelVersion: "qwen-plus-test",
        generateMonthlyReport: vi.fn(async () => unsafeOutput),
      },
    });

    const result = await service.generateMonthlyReport(
      trustedA,
      { periodEnd: "2026-11-27" },
      { now: fixedNow },
    );
    expect(result.status).toBe("ready");
    expect(result.reasonCodes).toEqual(["PROVIDER_OUTPUT_UNSAFE"]);
    expect(result.report?.sourceType).toBe("rules_fallback");
    expect(result.report?.safetyLabel).toBe("safe_fallback");
    expect(JSON.stringify(result.report?.content)).not.toContain("抑郁症");
    expect(JSON.stringify(result.report?.content)).not.toContain("处方药");
    expect(
      validateMonthlyReportProviderOutput(result.report?.content).success,
    ).toBe(true);

    // Provider error (e.g. unavailable) also falls back cleanly.
    const { repo: repo2 } = createInMemoryReportsRepo({ flag: makeFlag(true) });
    const service2 = new ChinaMonthlyReportService({
      journal: {
        listSummaryRecords: vi.fn(async () => makeSummaryRecords(16)),
      },
      accounts: {
        getAccessSnapshot: vi.fn(async () => makeAccessSnapshot()),
      },
      reports: repo2,
      billing: {
        providerName: "manual_grant",
        getEntitlements: vi.fn(async () => makeEntitlement()),
      },
      provider: {
        providerType: "fake_qwen",
        modelVersion: "qwen-plus-test",
        generateMonthlyReport: vi.fn(async () => {
          throw new ChinaMonthlyReportProviderError("unavailable");
        }),
      },
    });

    const fallbackResult = await service2.generateMonthlyReport(
      trustedA,
      { periodEnd: "2026-11-27" },
      { locale: "en", now: fixedNow },
    );
    expect(fallbackResult.status).toBe("ready");
    expect(fallbackResult.reasonCodes).toEqual(["PROVIDER_UNAVAILABLE"]);
    expect(fallbackResult.report?.sourceType).toBe("rules_fallback");
    expect(
      validateMonthlyReportProviderOutput(fallbackResult.report?.content)
        .success,
    ).toBe(true);

    // Direct check of deterministic fallback validator compliance.
    expect(
      validateMonthlyReportProviderOutput(
        buildSafeFallbackMonthlyReportContent(
          fallbackResult.statistics,
          "zh-CN",
        ),
      ).success,
    ).toBe(true);
  });

  it("returns report overview fail-closed when feature flag is off and handles reportId lookup", async () => {
    const { repo: disabledRepo } = createInMemoryReportsRepo({
      flag: makeFlag(false),
    });
    const disabledService = new ChinaMonthlyReportService({
      journal: { listSummaryRecords: vi.fn(async () => []) },
      accounts: { getAccessSnapshot: vi.fn(async () => makeAccessSnapshot()) },
      reports: disabledRepo,
      billing: {
        providerName: "manual_grant",
        getEntitlements: vi.fn(async () => makeEntitlement()),
      },
    });

    const disabledOverview = await disabledService.getReportOverview(trustedA, {
      now: fixedNow,
    });
    expect(disabledOverview.featureEnabled).toBe(false);
    expect(disabledOverview.reports).toEqual([]);

    await expect(
      disabledService.getReportOverview(trustedA, {
        reportId: "rep-1",
        now: fixedNow,
      }),
    ).rejects.toBeInstanceOf(ChinaMonthlyReportError);

    const { repo: enabledRepo } = createInMemoryReportsRepo({
      flag: makeFlag(true),
    });
    const enabledService = new ChinaMonthlyReportService({
      journal: { listSummaryRecords: vi.fn(async () => []) },
      accounts: { getAccessSnapshot: vi.fn(async () => makeAccessSnapshot()) },
      reports: enabledRepo,
      billing: {
        providerName: "manual_grant",
        getEntitlements: vi.fn(async () => makeEntitlement()),
      },
    });

    await expect(
      enabledService.getReportOverview(trustedA, {
        reportId: "missing-rep",
        now: fixedNow,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
