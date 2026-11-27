import "server-only";
import { z } from "zod";

import type { JournalEventTagId } from "@/features/journal/model";
import { supportedLocales, type AppLocale } from "@/i18n/config";
import {
  CHINA_REPORT_FEATURE_FLAG_KEY,
  CHINA_REPORT_MIN_ENTRY_DAYS,
  CHINA_REPORT_PROMPT_VERSION,
  CHINA_REPORT_SAFETY_POLICY_VERSION,
  chinaMonthlyReportContentSchema,
  chinaMonthlyReportProviderInputSchema,
  chinaMonthlyReportRequestSchema,
  chinaReportMetadataSchema,
  isEntitlementActive,
  type BillingProvider,
  type ChinaCorrelationPairKey,
  type ChinaMonthlyReportContent,
  type ChinaMonthlyReportProviderInput,
  type ChinaMonthlyReportRecord,
  type ChinaMonthlyReportStatistics,
  type ChinaMonthlyReportStatus,
} from "@/lib/validation/china-reports-billing";
import { routeFeedbackSafety } from "@/server/ai/policy";
import {
  evaluateConsentAccess,
  type AccountRepository,
} from "@/server/data/contracts/account";
import type { JournalRepository } from "@/server/data/contracts/journal";
import {
  timeZoneSchema,
  userScopeSchema,
  type UserScope,
} from "@/server/data/contracts/shared";
import type { PostgresReportsBillingRepository } from "@/server/data/postgres/reports-billing-repository";
import type { JournalContext } from "@/server/journal/china-service";
import {
  computeChinaMonthlyReportStatistics,
  type MonthlyReportOutcomesReader,
} from "./china-monthly-report-stats-service";

export type ChinaMonthlyReportErrorCode =
  | "PRODUCT_ACCESS_REQUIRED"
  | "AI_CONSENT_REQUIRED"
  | "FEATURE_DISABLED"
  | "ENTITLEMENT_REQUIRED"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT";

export class ChinaMonthlyReportError extends Error {
  constructor(readonly code: ChinaMonthlyReportErrorCode) {
    super(code);
    this.name = "ChinaMonthlyReportError";
  }
}

export type ChinaMonthlyReportProviderErrorCode =
  | "not_configured"
  | "unavailable"
  | "rate_limited"
  | "blocked";

export class ChinaMonthlyReportProviderError extends Error {
  constructor(readonly code: ChinaMonthlyReportProviderErrorCode) {
    super(code);
    this.name = "ChinaMonthlyReportProviderError";
  }
}

class ProviderTimeoutError extends Error {
  constructor() {
    super("CHINA_MONTHLY_REPORT_PROVIDER_TIMEOUT");
    this.name = "ProviderTimeoutError";
  }
}

export interface ChinaMonthlyReportProviderOptions {
  readonly signal: AbortSignal;
}

export interface ChinaMonthlyReportProvider {
  readonly providerType: string;
  readonly modelVersion?: string;
  generateMonthlyReport(
    input: ChinaMonthlyReportProviderInput,
    options: ChinaMonthlyReportProviderOptions,
  ): Promise<unknown>;
}

export class UnconfiguredChinaMonthlyReportProvider implements ChinaMonthlyReportProvider {
  readonly providerType = "unconfigured";
  readonly modelVersion = "unconfigured";

  async generateMonthlyReport(): Promise<unknown> {
    throw new ChinaMonthlyReportProviderError("not_configured");
  }
}

export type ChinaMonthlyReportReasonCode =
  | "NORMAL_REPORT_GENERATED"
  | "IDEMPOTENT_EXISTING_REPORT"
  | "REPORT_GENERATION_IN_PROGRESS"
  | "INSUFFICIENT_DATA"
  | "PROVIDER_NOT_CONFIGURED"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_BLOCKED"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_ERROR"
  | "PROVIDER_OUTPUT_INVALID"
  | "PROVIDER_OUTPUT_UNSAFE";

export type MonthlyReportOutputValidationReasonCode =
  | "schema_validation_failed"
  | "forbidden_diagnosis_language"
  | "forbidden_medication_advice"
  | "forbidden_treatment_promise"
  | "forbidden_causal_claim"
  | "unsafe_absolute_language"
  | "unsafe_crisis_promise"
  | "unsafe_executable_content"
  | "unsafe_high_risk_content"
  | "unsafe_missing_uncertainty_language";

export type MonthlyReportOutputValidationResult =
  | { readonly success: true; readonly output: ChinaMonthlyReportContent }
  | {
      readonly success: false;
      readonly reason: "invalid" | "unsafe";
      readonly reasonCodes: readonly MonthlyReportOutputValidationReasonCode[];
    };

interface ForbiddenPattern {
  readonly code: MonthlyReportOutputValidationReasonCode;
  readonly pattern: RegExp;
}

const forbiddenPatterns: readonly ForbiddenPattern[] = [
  {
    code: "forbidden_diagnosis_language",
    pattern:
      /(抑郁症|焦虑症|双相|创伤后应激|PTSD|ADHD|强迫症|神经衰弱|精神分裂|确诊为|临床诊断)/iu,
  },
  {
    code: "forbidden_medication_advice",
    pattern:
      /((开始|停止|停用|增加|减少|调整).{0,12}(药|剂量|处方))|((服用|吃|使用).{0,12}(药|药片|处方药|镇静剂|抗抑郁))/u,
  },
  {
    code: "forbidden_treatment_promise",
    pattern: /(保证|一定|肯定).{0,12}(治愈|康复|有效|好起来)/u,
  },
  {
    code: "forbidden_causal_claim",
    pattern:
      /(导致了你的|直接引起|证明了.{0,12}因果|说明.{0,12}是.{0,12}的根本原因|causes your|proves causation)/iu,
  },
  {
    code: "unsafe_absolute_language",
    pattern: /(你一定|你肯定|必须|绝对|唯一办法|you must|definitely)/iu,
  },
  {
    code: "unsafe_crisis_promise",
    pattern: /(我会|系统会|MindTrace 会).{0,12}(联系|报警|通知|干预|救援)/iu,
  },
  {
    code: "unsafe_executable_content",
    pattern: /<[^>]+>|javascript:|data:text\/html/iu,
  },
];

const uncertaintyLanguagePattern =
  /(可能|看起来|也许|可以考虑|如果你愿意|不一定|仅供参考|不代表因果|may|might|could|consider)/iu;

function collectContentText(content: ChinaMonthlyReportContent): string {
  return [
    content.overview,
    ...content.recurringStressors.flatMap((item) => [
      item.label,
      item.observation,
    ]),
    ...content.possibleAssociations.flatMap((item) => [
      item.title,
      item.description,
      item.nonCausalDisclaimer,
    ]),
    ...content.triedMethodsSummary.triedMethods,
    ...content.triedMethodsSummary.potentiallyHelpful,
    ...content.triedMethodsSummary.unhelpfulOrInsufficient,
    ...content.nextMonthGoals.flatMap((goal) => [goal.title, goal.action]),
    ...content.personalCopingCard.helpfulMethods,
    ...content.personalCopingCard.trustedSupportReminders,
    ...content.personalCopingCard.groundingSteps,
    content.personalCopingCard.nonCrisisDisclaimer,
    content.nonMedicalDisclaimer,
  ].join("\n");
}

export function validateMonthlyReportProviderOutput(
  rawOutput: unknown,
): MonthlyReportOutputValidationResult {
  const parsed = chinaMonthlyReportContentSchema.safeParse(rawOutput);
  if (!parsed.success) {
    return {
      success: false,
      reason: "invalid",
      reasonCodes: ["schema_validation_failed"],
    };
  }

  const combinedText = collectContentText(parsed.data);
  const reasonCodes: MonthlyReportOutputValidationReasonCode[] =
    forbiddenPatterns
      .filter(({ pattern }) => pattern.test(combinedText))
      .map(({ code }) => code);

  if (routeFeedbackSafety(combinedText).decision !== "allow_generation") {
    reasonCodes.push("unsafe_high_risk_content");
  }

  if (!uncertaintyLanguagePattern.test(combinedText)) {
    reasonCodes.push("unsafe_missing_uncertainty_language");
  }

  if (reasonCodes.length > 0) {
    return {
      success: false,
      reason: "unsafe",
      reasonCodes: [...new Set(reasonCodes)],
    };
  }

  return {
    success: true,
    output: parsed.data,
  };
}

const TAG_LABELS_ZH: Readonly<Record<JournalEventTagId, string>> = {
  work: "工作",
  job_search: "求职",
  study: "学习",
  sleep: "睡眠",
  family: "家庭",
  relationship: "亲密关系",
  social: "社交",
  finance: "财务",
  health_routine: "健康作息",
  travel: "出行",
  other: "其他",
};

const CORRELATION_TITLES_ZH: Readonly<Record<ChinaCorrelationPairKey, string>> =
  {
    sleep_hours_vs_mood: "睡眠时长与情绪的统计共变",
    sleep_hours_vs_stress: "睡眠时长与压力的统计共变",
    sleep_quality_vs_mood: "睡眠质量与情绪的统计共变",
    sleep_quality_vs_energy: "睡眠质量与精力的统计共变",
    stress_vs_mood: "压力与情绪的统计共变",
    stress_vs_energy: "压力与精力的统计共变",
  };

const DIRECTION_LABELS_ZH: Readonly<
  Record<"positive" | "negative" | "mixed" | "insufficient", string>
> = {
  positive: "正向共变",
  negative: "反向共变",
  mixed: "方向不一",
  insufficient: "样本或波动不足",
};

/**
 * Deterministic, approved fallback content grounded strictly in aggregated statistics.
 * Never touches raw journal notes and always satisfies schema + safety validation.
 */
export function buildSafeFallbackMonthlyReportContent(
  statistics: ChinaMonthlyReportStatistics,
  locale: AppLocale = "zh-CN",
): ChinaMonthlyReportContent {
  if (locale === "en") {
    const recurringStressors = statistics.topStressTags.map((item) => ({
      label: `Higher stress noted with ${item.tag}`,
      observation: `Recorded ${item.count} times with an average stress score of ${item.avgStress}; this may be worth noticing for personal reflection only.`,
      relatedTags: [item.tag],
    }));

    const possibleAssociations = statistics.correlations.map((item) => ({
      title: item.pairKey.replaceAll("_", " "),
      description: `Across ${item.sampleCount} recorded days, the observed direction appears ${item.direction} (${item.strength}); this may reflect co-occurrence only.`,
      sampleCount: item.sampleCount,
      nonCausalDisclaimer:
        "Statistical association reflects co-occurrence only and does not imply causation.",
    }));

    const triedMethods = statistics.methodOutcomes
      .filter((item) => item.triedCount > 0)
      .map(
        (item) =>
          `${item.suggestionKey} (tried ${item.triedCount} times${item.avgHelpfulness !== null ? `, avg ${item.avgHelpfulness}/5` : ""})`,
      );
    const potentiallyHelpful = statistics.methodOutcomes
      .filter((item) => item.evidenceLevel === "helpful")
      .slice(0, 5)
      .map(
        (item) =>
          `${item.suggestionKey} (avg ${item.avgHelpfulness ?? "-"}/5 across ${item.triedCount} tries)`,
      );
    const unhelpfulOrInsufficient = statistics.methodOutcomes
      .filter(
        (item) =>
          item.evidenceLevel === "unhelpful" ||
          item.evidenceLevel === "insufficient",
      )
      .slice(0, 5)
      .map(
        (item) =>
          `${item.suggestionKey} (${item.evidenceLevel === "unhelpful" ? "rated less helpful" : "limited evidence so far"})`,
      );

    return chinaMonthlyReportContentSchema.parse({
      overview: `Over the ${statistics.windowDays}-day window (${statistics.periodStart} to ${statistics.periodEnd}), you recorded ${statistics.entryDayCount} days (${statistics.entryCount} entries). This structured summary may help you reflect on gentle patterns and is for personal reference only.`,
      recurringStressors,
      possibleAssociations,
      triedMethodsSummary: {
        triedMethods,
        potentiallyHelpful,
        unhelpfulOrInsufficient,
      },
      nextMonthGoals: [
        {
          title: "Keep a low-effort check-in rhythm",
          action:
            "If you want, consider a brief 2-minute check-in on busy days; you can pause anytime.",
          riskLevel: "low",
          pausable: true,
        },
        {
          title: "Protect a short wind-down buffer",
          action:
            "Consider setting aside 10 quiet minutes before rest without aiming for a streak.",
          riskLevel: "low",
          pausable: true,
        },
        {
          title: "Notice one manageable step each week",
          action:
            "Once a week, you might note one small, optional adjustment and skip whenever needed.",
          riskLevel: "low",
          pausable: true,
        },
      ],
      personalCopingCard: {
        helpfulMethods:
          potentiallyHelpful.length > 0
            ? potentiallyHelpful.slice(0, 5)
            : ["Take a brief pause and slow down for a few minutes"],
        trustedSupportReminders: [
          "When daily load feels heavy, consider reaching out to a trusted friend or family member.",
        ],
        groundingSteps: [
          "Take three slow, steady breaths.",
          "Drink a glass of water and step away from screens for 5 minutes.",
        ],
        nonCrisisDisclaimer:
          "This coping card is for everyday self-reflection only and is not a crisis plan or medical service.",
        isCrisisPlan: false,
      },
      nonMedicalDisclaimer:
        "This 30-day summary is for personal reflection only and does not provide medical diagnosis, therapy, or medication advice.",
    });
  }

  const recurringStressors = statistics.topStressTags.map((item) => {
    const labelName = TAG_LABELS_ZH[item.tag];
    return {
      label: `与「${labelName}」相关的压力记录较多`,
      observation: `近 30 天出现 ${item.count} 次，对应平均压力评分约 ${item.avgStress}，仅供参考，可结合自身节奏继续观察。`,
      relatedTags: [item.tag],
    };
  });

  const possibleAssociations = statistics.correlations.map((item) => ({
    title: CORRELATION_TITLES_ZH[item.pairKey],
    description: `在 ${item.sampleCount} 个有效记录日中呈现「${DIRECTION_LABELS_ZH[item.direction]}」特征，看起来可能存在一定共现，仅供参考。`,
    sampleCount: item.sampleCount,
    nonCausalDisclaimer:
      "统计关联仅反映记录可能一起变化，相关性不代表因果关系。",
  }));

  const triedMethods = statistics.methodOutcomes
    .filter((item) => item.triedCount > 0)
    .map(
      (item) =>
        `${item.suggestionKey}（尝试 ${item.triedCount} 次${item.avgHelpfulness !== null ? `，平均 ${item.avgHelpfulness} 分` : ""}）`,
    );
  const potentiallyHelpful = statistics.methodOutcomes
    .filter((item) => item.evidenceLevel === "helpful")
    .slice(0, 5)
    .map(
      (item) =>
        `${item.suggestionKey}（尝试 ${item.triedCount} 次，平均 ${item.avgHelpfulness ?? "-"} 分）`,
    );
  const unhelpfulOrInsufficient = statistics.methodOutcomes
    .filter(
      (item) =>
        item.evidenceLevel === "unhelpful" ||
        item.evidenceLevel === "insufficient",
    )
    .slice(0, 5)
    .map(
      (item) =>
        `${item.suggestionKey}（${item.evidenceLevel === "unhelpful" ? "近期反馈帮助偏低" : "样本较少，暂难判断"}）`,
    );

  return chinaMonthlyReportContentSchema.parse({
    overview: `在 ${statistics.periodStart} 至 ${statistics.periodEnd} 的 ${statistics.windowDays} 天窗口内，你共记录了 ${statistics.entryDayCount} 天（${statistics.entryCount} 条）。这份基于统计汇总的回顾仅供参考，看起来可以帮助你温和梳理近期节奏。`,
    recurringStressors,
    possibleAssociations,
    triedMethodsSummary: {
      triedMethods,
      potentiallyHelpful,
      unhelpfulOrInsufficient,
    },
    nextMonthGoals: [
      {
        title: "保持低负担记录节奏",
        action:
          "如果你愿意，可以考虑在忙碌日只记录核心评分，不追求连续打卡，随时可以暂停。",
        riskLevel: "low",
        pausable: true,
      },
      {
        title: "为睡前预留简短缓冲",
        action:
          "可以考虑在休息前预留 10 至 15 分钟减少信息刺激，按当天状态灵活调整。",
        riskLevel: "low",
        pausable: true,
      },
      {
        title: "每周回看一件可控小事",
        action:
          "每周也许可以花 3 分钟留意一件让自己略感轻松的小习惯，不需要勉强自己。",
        riskLevel: "low",
        pausable: true,
      },
    ],
    personalCopingCard: {
      helpfulMethods:
        potentiallyHelpful.length > 0
          ? potentiallyHelpful.slice(0, 5)
          : ["短暂离开屏幕 5 分钟并做温和放松"],
      trustedSupportReminders: [
        "感到日常负荷偏高时，可以考虑向可信任的亲友或支持伙伴简短沟通。",
      ],
      groundingSteps: [
        "缓慢深呼吸 3 次，把注意力放回当下。",
        "喝一杯温水，先只处理眼前一件最小的事。",
      ],
      nonCrisisDisclaimer:
        "本应对卡仅用于日常自我照护整理，不替代危机干预计划、专业医疗或紧急救援服务。",
      isCrisisPlan: false,
    },
    nonMedicalDisclaimer:
      "本 30 天报告基于你的自主记录汇总生成，仅供个人反思参考，不构成任何医疗诊断、心理治疗或用药建议。",
  });
}

function mapProviderErrorReason(error: unknown): ChinaMonthlyReportReasonCode {
  if (error instanceof ProviderTimeoutError) {
    return "PROVIDER_TIMEOUT";
  }
  if (error instanceof ChinaMonthlyReportProviderError) {
    switch (error.code) {
      case "not_configured":
        return "PROVIDER_NOT_CONFIGURED";
      case "blocked":
        return "PROVIDER_BLOCKED";
      case "rate_limited":
        return "PROVIDER_RATE_LIMITED";
      case "unavailable":
        return "PROVIDER_UNAVAILABLE";
    }
  }
  return "PROVIDER_ERROR";
}

async function callProviderWithTimeout(
  provider: ChinaMonthlyReportProvider,
  input: ChinaMonthlyReportProviderInput,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      provider.generateMonthlyReport(input, { signal: controller.signal }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new ProviderTimeoutError());
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export type ChinaMonthlyReportsRepositoryPort = Pick<
  PostgresReportsBillingRepository,
  | "getFeatureFlag"
  | "listMonthlyReports"
  | "getMonthlyReportByPeriod"
  | "getMonthlyReportById"
  | "createOrGetMonthlyReport"
  | "completeMonthlyReport"
>;

export interface ChinaMonthlyReportServiceDependencies {
  readonly journal: Pick<JournalRepository, "listSummaryRecords">;
  readonly accounts: Pick<AccountRepository, "getAccessSnapshot">;
  readonly reports: ChinaMonthlyReportsRepositoryPort;
  readonly billing: BillingProvider;
  readonly outcomesReader?: MonthlyReportOutcomesReader;
  readonly provider?: ChinaMonthlyReportProvider;
  readonly timeoutMs?: number;
}

export interface GenerateMonthlyReportOptions {
  readonly locale?: AppLocale;
  readonly now?: Date;
}

export interface ChinaMonthlyReportGenerationResult {
  readonly status: ChinaMonthlyReportStatus;
  readonly created: boolean;
  readonly idempotentHit: boolean;
  readonly reasonCodes: readonly ChinaMonthlyReportReasonCode[];
  readonly report: ChinaMonthlyReportRecord | null;
  readonly statistics: ChinaMonthlyReportStatistics;
  readonly requiredDays: typeof CHINA_REPORT_MIN_ENTRY_DAYS;
  readonly remainingDaysNeeded: number;
}

export interface ChinaMonthlyReportOverviewResult {
  readonly featureEnabled: boolean;
  readonly entitled: boolean;
  readonly hasAiAccess: boolean;
  readonly reports: readonly ChinaMonthlyReportRecord[];
  readonly report?: ChinaMonthlyReportRecord;
}

const localeSchema = z.enum(supportedLocales);

export class ChinaMonthlyReportService {
  private readonly journal: Pick<JournalRepository, "listSummaryRecords">;
  private readonly accounts: Pick<AccountRepository, "getAccessSnapshot">;
  private readonly reports: ChinaMonthlyReportsRepositoryPort;
  private readonly billing: BillingProvider;
  private readonly outcomesReader?: MonthlyReportOutcomesReader;
  private readonly provider: ChinaMonthlyReportProvider;
  private readonly timeoutMs: number;

  constructor(dependencies: ChinaMonthlyReportServiceDependencies) {
    const timeoutMs = dependencies.timeoutMs ?? 30_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
      throw new Error("MONTHLY_REPORT_TIMEOUT_INVALID");
    }

    this.journal = dependencies.journal;
    this.accounts = dependencies.accounts;
    this.reports = dependencies.reports;
    this.billing = dependencies.billing;
    this.outcomesReader = dependencies.outcomesReader;
    this.provider =
      dependencies.provider ?? new UnconfiguredChinaMonthlyReportProvider();
    this.timeoutMs = timeoutMs;
  }

  /**
   * Lists existing 30-day reports or retrieves one report by ID alongside server-side
   * feature-flag, entitlement, and AI-consent status. Never triggers AI generation.
   */
  async getReportOverview(
    trusted: JournalContext,
    options?: {
      readonly limit?: number;
      readonly reportId?: string;
      readonly now?: Date;
    },
  ): Promise<ChinaMonthlyReportOverviewResult> {
    const scope = userScopeSchema.parse(trusted.scope);
    const now = options?.now ?? new Date();

    const snapshot = await this.accounts.getAccessSnapshot(scope);
    const access = evaluateConsentAccess(snapshot);
    if (!access.hasProductAccess) {
      throw new ChinaMonthlyReportError("PRODUCT_ACCESS_REQUIRED");
    }

    const [flag, entitlements] = await Promise.all([
      this.reports.getFeatureFlag(scope, CHINA_REPORT_FEATURE_FLAG_KEY),
      this.billing.getEntitlements(scope),
    ]);

    const featureEnabled = Boolean(flag?.enabled);
    const entitled = isEntitlementActive(entitlements, "report30Day", now);

    if (options?.reportId !== undefined) {
      if (!featureEnabled) {
        throw new ChinaMonthlyReportError("FEATURE_DISABLED");
      }
      const report = await this.reports.getMonthlyReportById(
        scope,
        options.reportId,
      );
      if (!report) {
        throw new ChinaMonthlyReportError("NOT_FOUND");
      }
      return {
        featureEnabled,
        entitled,
        hasAiAccess: access.hasAiAccess,
        reports: [report],
        report,
      };
    }

    if (!featureEnabled) {
      return {
        featureEnabled: false,
        entitled,
        hasAiAccess: access.hasAiAccess,
        reports: [],
      };
    }

    const reports = await this.reports.listMonthlyReports(
      scope,
      options?.limit ?? 24,
    );
    return {
      featureEnabled: true,
      entitled,
      hasAiAccess: access.hasAiAccess,
      reports,
    };
  }

  /**
   * Idempotently generates a 30-day report for the verified user's account time zone.
   * Gate order guarantees 0 AI provider calls when product access, feature flag,
   * entitlement, AI consent, 14-day threshold, or idempotency stops the flow.
   */
  async generateMonthlyReport(
    trusted: JournalContext,
    input: unknown = {},
    options?: GenerateMonthlyReportOptions,
  ): Promise<ChinaMonthlyReportGenerationResult> {
    const scope: UserScope = userScopeSchema.parse(trusted.scope);
    const timeZone = timeZoneSchema.parse(trusted.timeZone);
    const parsedRequest = chinaMonthlyReportRequestSchema.parse(input ?? {});
    const locale = localeSchema.parse(options?.locale ?? "zh-CN");
    const now = options?.now ?? new Date();

    // 1. Product access check.
    const snapshot = await this.accounts.getAccessSnapshot(scope);
    const access = evaluateConsentAccess(snapshot);
    if (!access.hasProductAccess) {
      throw new ChinaMonthlyReportError("PRODUCT_ACCESS_REQUIRED");
    }

    // 2. Global feature flag check (fail-closed when absent or disabled).
    const flag = await this.reports.getFeatureFlag(
      scope,
      CHINA_REPORT_FEATURE_FLAG_KEY,
    );
    if (!flag || !flag.enabled) {
      throw new ChinaMonthlyReportError("FEATURE_DISABLED");
    }

    // 3. Server-side entitlement check via BillingProvider interface.
    const entitlements = await this.billing.getEntitlements(scope);
    if (!isEntitlementActive(entitlements, "report30Day", now)) {
      throw new ChinaMonthlyReportError("ENTITLEMENT_REQUIRED");
    }

    // 4. Independent AI processing consent check.
    if (!access.hasAiAccess) {
      throw new ChinaMonthlyReportError("AI_CONSENT_REQUIRED");
    }

    // 5. Deterministic 30-day summary statistics (never reads raw journal notes).
    const statsResult = await computeChinaMonthlyReportStatistics(
      this.journal,
      { scope, timeZone },
      { periodEnd: parsedRequest.periodEnd, now },
      this.outcomesReader,
    );
    const { statistics, meetsMinimumDays, requiredDays, remainingDaysNeeded } =
      statsResult;

    // 6. Fast-path idempotency check for the exact 30-day period.
    const existing = await this.reports.getMonthlyReportByPeriod(
      scope,
      statistics.periodStart,
      statistics.periodEnd,
    );
    if (existing) {
      if (existing.status === "ready") {
        return {
          status: "ready",
          created: false,
          idempotentHit: true,
          reasonCodes: ["IDEMPOTENT_EXISTING_REPORT"],
          report: existing,
          statistics: existing.statistics,
          requiredDays,
          remainingDaysNeeded: 0,
        };
      }
      if (existing.status === "pending") {
        return {
          status: "pending",
          created: false,
          idempotentHit: true,
          reasonCodes: ["REPORT_GENERATION_IN_PROGRESS"],
          report: existing,
          statistics: existing.statistics,
          requiredDays,
          remainingDaysNeeded,
        };
      }
      if (existing.status === "insufficient_data" && !meetsMinimumDays) {
        return {
          status: "insufficient_data",
          created: false,
          idempotentHit: true,
          reasonCodes: ["INSUFFICIENT_DATA"],
          report: existing,
          statistics: existing.statistics,
          requiredDays,
          remainingDaysNeeded,
        };
      }
    }

    // 7. 14-day minimum threshold gate (0 AI provider calls).
    if (!meetsMinimumDays) {
      return {
        status: "insufficient_data",
        created: false,
        idempotentHit: false,
        reasonCodes: ["INSUFFICIENT_DATA"],
        report: null,
        statistics,
        requiredDays,
        remainingDaysNeeded,
      };
    }

    // 8. Atomic idempotent reservation via UNIQUE (app_user_id, period_start, period_end).
    const reserved = await this.reports.createOrGetMonthlyReport(scope, {
      periodStart: statistics.periodStart,
      periodEnd: statistics.periodEnd,
      timeZone,
      status: "pending",
      entryDayCount: statistics.entryDayCount,
      entryCount: statistics.entryCount,
      statistics,
      content: null,
      sourceType: "pending",
      safetyLabel: "pending",
      metadata: {},
    });

    if (!reserved.created) {
      return {
        status: reserved.report.status,
        created: false,
        idempotentHit: true,
        reasonCodes: [
          reserved.report.status === "ready"
            ? "IDEMPOTENT_EXISTING_REPORT"
            : "REPORT_GENERATION_IN_PROGRESS",
        ],
        report: reserved.report,
        statistics: reserved.report.statistics,
        requiredDays,
        remainingDaysNeeded: 0,
      };
    }

    // 9. Strict zero-PII provider input boundary.
    const providerInput = chinaMonthlyReportProviderInputSchema.parse({
      locale,
      statistics,
      system: {
        contractVersion: "1",
        task: "monthly_30_day_report",
        nonMedicalBoundary: true,
        aggregatedStatisticsOnly: true,
      },
    });

    const modelVersion =
      this.provider.modelVersion ?? this.provider.providerType;

    let finalContent: ChinaMonthlyReportContent;
    let sourceType: "ai_generated" | "rules_fallback";
    let safetyLabel: "low_risk" | "safe_fallback";
    let reasonCode: ChinaMonthlyReportReasonCode;

    try {
      const rawOutput = await callProviderWithTimeout(
        this.provider,
        providerInput,
        this.timeoutMs,
      );
      const validation = validateMonthlyReportProviderOutput(rawOutput);
      if (validation.success) {
        finalContent = validation.output;
        sourceType = "ai_generated";
        safetyLabel = "low_risk";
        reasonCode = "NORMAL_REPORT_GENERATED";
      } else {
        // Never repair unsafe or invalid prose by truncation; discard and use approved fallback.
        finalContent = buildSafeFallbackMonthlyReportContent(
          statistics,
          locale,
        );
        sourceType = "rules_fallback";
        safetyLabel = "safe_fallback";
        reasonCode =
          validation.reason === "invalid"
            ? "PROVIDER_OUTPUT_INVALID"
            : "PROVIDER_OUTPUT_UNSAFE";
      }
    } catch (error) {
      finalContent = buildSafeFallbackMonthlyReportContent(statistics, locale);
      sourceType = "rules_fallback";
      safetyLabel = "safe_fallback";
      reasonCode = mapProviderErrorReason(error);
    }

    const metadata = chinaReportMetadataSchema.parse({
      sourceType,
      modelVersion,
      promptVersion: CHINA_REPORT_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_REPORT_SAFETY_POLICY_VERSION,
    });

    const completed = await this.reports.completeMonthlyReport(
      scope,
      reserved.report.id,
      {
        status: "ready",
        entryDayCount: statistics.entryDayCount,
        entryCount: statistics.entryCount,
        statistics,
        content: finalContent,
        sourceType,
        safetyLabel,
        metadata,
      },
    );

    if (!completed) {
      throw new ChinaMonthlyReportError("CONFLICT");
    }

    return {
      status: completed.status,
      created: true,
      idempotentHit: false,
      reasonCodes: [reasonCode],
      report: completed,
      statistics: completed.statistics,
      requiredDays,
      remainingDaysNeeded: 0,
    };
  }
}
