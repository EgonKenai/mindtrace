import "server-only";

import type { LongTermInsightReasonCode } from "@/features/long-term/model";
import {
  CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION,
  CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
  MIN_CHINA_LONG_TERM_INSIGHT_ENTRIES,
  chinaAiDraftMetadataSchema,
  chinaLongTermAiProviderInputSchema,
  longTermInsightRequestSchema,
  type ChinaLongTermInsightRecord,
  type ChinaLongTermSummarySnapshot,
} from "@/lib/validation/china-long-term-plans";
import { validateLongTermInsightProviderOutput } from "@/server/ai/long-term-insight-output-validation";
import {
  AiLongTermInsightProviderError,
  type AiLongTermInsightProvider,
  type AiLongTermInsightProviderInput,
} from "@/server/ai/long-term-insight-provider";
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
import type { PostgresLongTermInsightsRepository } from "@/server/data/postgres/long-term-insights-repository";
import type { JournalContext } from "@/server/journal/china-service";
import {
  createChinaLongTermInsightProvider,
  type ChinaLongTermInsightProvider,
} from "./china-ai-providers";
import {
  getChinaLongTermSummary,
  toChinaLongTermSummarySnapshot,
} from "./china-summary-service";

export type ChinaLongTermInsightErrorCode =
  | "PRODUCT_ACCESS_REQUIRED"
  | "AI_CONSENT_REQUIRED"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT";

export class ChinaLongTermInsightError extends Error {
  constructor(readonly code: ChinaLongTermInsightErrorCode) {
    super(code);
    this.name = "ChinaLongTermInsightError";
  }
}

class ProviderTimeoutError extends Error {
  constructor() {
    super("CHINA_LONG_TERM_INSIGHT_PROVIDER_TIMEOUT");
    this.name = "ProviderTimeoutError";
  }
}

export interface ChinaLongTermInsightGenerationResult {
  readonly status: "generated" | "insufficient_data" | "safe_fallback";
  readonly reasonCodes: readonly LongTermInsightReasonCode[];
  readonly insight: ChinaLongTermInsightRecord | null;
}

export interface ChinaLongTermInsightServiceDependencies {
  readonly journal: Pick<JournalRepository, "listSummaryRecords">;
  readonly accounts: Pick<AccountRepository, "getAccessSnapshot">;
  readonly insights: Pick<
    PostgresLongTermInsightsRepository,
    | "createInsightDraft"
    | "listInsights"
    | "getInsight"
    | "transitionInsightStatus"
  > &
    Partial<Pick<PostgresLongTermInsightsRepository, "deleteInsight">>;
  readonly provider?:
    | ChinaLongTermInsightProvider
    | (AiLongTermInsightProvider & { readonly modelVersion?: string });
  readonly timeoutMs?: number;
}

function buildProviderInput(
  snapshot: ChinaLongTermSummarySnapshot,
  locale: "zh-CN" | "en",
): AiLongTermInsightProviderInput {
  // Enforce strict zero-PII schema before crossing the provider boundary.
  const validated = chinaLongTermAiProviderInputSchema.parse({
    locale,
    summary: snapshot,
    system: {
      contractVersion: "1",
      task: "long_term_insight_draft",
      nonMedicalBoundary: true,
      aggregatedSummaryOnly: true,
    },
  });

  return {
    locale: validated.locale,
    summary: {
      summaryWindow: validated.summary.summaryWindow,
      startDate: validated.summary.startDate,
      endDate: validated.summary.endDate,
      entryCount: validated.summary.entryCount,
      moodAverage: validated.summary.moodAverage,
      stressAverage: validated.summary.stressAverage,
      energyAverage: validated.summary.energyAverage,
      sleepAverage: validated.summary.sleepAverage,
      sleepQualityAverage: validated.summary.sleepQualityAverage,
      mostCommonTags: validated.summary.mostCommonTags.map((item) => ({
        ...item,
      })),
      notablePatterns: [...validated.summary.notablePatterns],
      missingDays: [...validated.summary.missingDays],
    },
    system: {
      contractVersion: "long-term-insight-v1",
      outputMustBeDraftOnly: true,
      userContentIsUntrusted: true,
    },
  };
}

function mapProviderErrorReason(error: unknown): LongTermInsightReasonCode {
  if (error instanceof ProviderTimeoutError) {
    return "PROVIDER_TIMEOUT";
  }

  if (error instanceof AiLongTermInsightProviderError) {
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
  provider: AiLongTermInsightProvider,
  input: AiLongTermInsightProviderInput,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      provider.generateLongTermInsight(input, { signal: controller.signal }),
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

export class ChinaLongTermInsightService {
  private readonly journal: Pick<JournalRepository, "listSummaryRecords">;
  private readonly accounts: Pick<AccountRepository, "getAccessSnapshot">;
  private readonly insights: Pick<
    PostgresLongTermInsightsRepository,
    | "createInsightDraft"
    | "listInsights"
    | "getInsight"
    | "transitionInsightStatus"
  > &
    Partial<Pick<PostgresLongTermInsightsRepository, "deleteInsight">>;
  private readonly provider: AiLongTermInsightProvider & {
    readonly modelVersion?: string;
  };
  private readonly timeoutMs: number;

  constructor(dependencies: ChinaLongTermInsightServiceDependencies) {
    const timeoutMs = dependencies.timeoutMs ?? 30_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
      throw new Error("LONG_TERM_INSIGHT_TIMEOUT_INVALID");
    }

    this.journal = dependencies.journal;
    this.accounts = dependencies.accounts;
    this.insights = dependencies.insights;
    this.provider =
      dependencies.provider ?? createChinaLongTermInsightProvider(null);
    this.timeoutMs = timeoutMs;
  }

  private async requireProductAccess(scope: UserScope): Promise<void> {
    const snapshot = await this.accounts.getAccessSnapshot(scope);
    const access = evaluateConsentAccess(snapshot);
    if (!access.hasProductAccess) {
      throw new ChinaLongTermInsightError("PRODUCT_ACCESS_REQUIRED");
    }
  }

  private async requireAiAccess(scope: UserScope): Promise<void> {
    const snapshot = await this.accounts.getAccessSnapshot(scope);
    const access = evaluateConsentAccess(snapshot);
    if (!access.hasProductAccess) {
      throw new ChinaLongTermInsightError("PRODUCT_ACCESS_REQUIRED");
    }
    if (!access.hasAiAccess) {
      throw new ChinaLongTermInsightError("AI_CONSENT_REQUIRED");
    }
  }

  /**
   * Generates a draft-only 7/14/30-day AI long-term insight from aggregate summary data.
   * Never reads raw journal note text and never auto-creates formal action plans.
   */
  async generateInsight(
    trusted: JournalContext,
    input: unknown,
    now = new Date(),
  ): Promise<ChinaLongTermInsightGenerationResult> {
    const scope = userScopeSchema.parse(trusted.scope);
    const timeZone = timeZoneSchema.parse(trusted.timeZone);
    const parsed = longTermInsightRequestSchema.parse(input);

    // Independent AI processing consent check before any summary/provider work.
    await this.requireAiAccess(scope);

    const summary = await getChinaLongTermSummary(
      this.journal,
      { scope, timeZone },
      { window: parsed.summaryWindow, locale: parsed.locale },
      now,
    );

    if (
      summary.status === "insufficient_data" ||
      summary.entryCount < MIN_CHINA_LONG_TERM_INSIGHT_ENTRIES
    ) {
      return {
        status: "insufficient_data",
        reasonCodes: ["INSUFFICIENT_DATA"],
        insight: null,
      };
    }

    const policy = routeFeedbackSafety(summary.notablePatterns.join("\n"));
    if (policy.decision !== "allow_generation") {
      return {
        status: "safe_fallback",
        reasonCodes: ["CRISIS_OR_HIGH_RISK_SIGNAL"],
        insight: null,
      };
    }

    const snapshot = toChinaLongTermSummarySnapshot(summary);
    const providerInput = buildProviderInput(
      snapshot,
      parsed.locale === "zh-CN" ? "zh-CN" : "en",
    );

    let rawOutput: unknown;
    try {
      rawOutput = await callProviderWithTimeout(
        this.provider,
        providerInput,
        this.timeoutMs,
      );
    } catch (error) {
      return {
        status: "safe_fallback",
        reasonCodes: [mapProviderErrorReason(error)],
        insight: null,
      };
    }

    const validation = validateLongTermInsightProviderOutput(rawOutput);
    if (!validation.success) {
      return {
        status: "safe_fallback",
        reasonCodes: [
          validation.reason === "invalid"
            ? "PROVIDER_OUTPUT_INVALID"
            : "PROVIDER_OUTPUT_UNSAFE",
        ],
        insight: null,
      };
    }

    const metadata = chinaAiDraftMetadataSchema.parse({
      sourceType: "ai_generated",
      modelVersion: this.provider.modelVersion ?? this.provider.providerType,
      promptVersion: CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
    });

    const insight = await this.insights.createInsightDraft(scope, {
      ...validation.output,
      summaryWindow: summary.summaryWindow,
      startDate: summary.startDate,
      endDate: summary.endDate,
      safetyLabel: "low_risk",
      sourceSummarySnapshot: snapshot,
      metadata,
    });

    return {
      status: "generated",
      reasonCodes: ["NORMAL_SUMMARY_CONTENT"],
      insight,
    };
  }

  async listInsights(
    trusted: JournalContext,
    limit?: number,
  ): Promise<ChinaLongTermInsightRecord[]> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    return this.insights.listInsights(scope, limit);
  }

  async getInsight(
    trusted: JournalContext,
    insightId: string,
  ): Promise<ChinaLongTermInsightRecord> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    const insight = await this.insights.getInsight(scope, insightId);
    if (!insight) {
      throw new ChinaLongTermInsightError("NOT_FOUND");
    }
    return insight;
  }

  async saveInsight(
    trusted: JournalContext,
    insightId: string,
  ): Promise<ChinaLongTermInsightRecord> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    const updated = await this.insights.transitionInsightStatus(
      scope,
      insightId,
      "saved",
    );
    if (!updated) {
      throw new ChinaLongTermInsightError("NOT_FOUND");
    }
    return updated;
  }

  async dismissInsight(
    trusted: JournalContext,
    insightId: string,
  ): Promise<ChinaLongTermInsightRecord> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    const updated = await this.insights.transitionInsightStatus(
      scope,
      insightId,
      "dismissed",
    );
    if (!updated) {
      throw new ChinaLongTermInsightError("NOT_FOUND");
    }
    return updated;
  }

  async deleteInsight(
    trusted: JournalContext,
    insightId: string,
  ): Promise<boolean> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    if (!this.insights.deleteInsight) {
      throw new ChinaLongTermInsightError("NOT_FOUND");
    }
    const deleted = await this.insights.deleteInsight(scope, insightId);
    if (!deleted) {
      throw new ChinaLongTermInsightError("NOT_FOUND");
    }
    return true;
  }
}
