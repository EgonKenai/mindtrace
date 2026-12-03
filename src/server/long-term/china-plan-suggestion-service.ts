import "server-only";

import type { PlanSuggestionReasonCode } from "@/features/plans/model";
import {
  CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
  CHINA_PLAN_SUGGESTION_PROMPT_VERSION,
  MIN_CHINA_PLAN_SUGGESTION_ENTRIES,
  chinaAiDraftMetadataSchema,
  chinaLongTermAiProviderInputSchema,
  planSuggestionRequestSchema,
  type ChinaActionPlanRecord,
  type ChinaLongTermSummarySnapshot,
  type ChinaPlanSuggestionRecord,
} from "@/lib/validation/china-long-term-plans";
import { getLocalDateForTimeZone } from "@/lib/validation/journal";
import { validatePlanSuggestionProviderOutput } from "@/server/ai/plan-suggestion-output-validation";
import {
  AiPlanSuggestionProviderError,
  type AiPlanSuggestionProvider,
  type AiPlanSuggestionProviderInput,
} from "@/server/ai/plan-suggestion-provider";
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
import type { PostgresPlansRepository } from "@/server/data/postgres/plans-repository";
import type { JournalContext } from "@/server/journal/china-service";
import {
  createChinaPlanSuggestionProvider,
  type ChinaPlanSuggestionProvider,
} from "./china-ai-providers";
import {
  getChinaLongTermSummary,
  toChinaLongTermSummarySnapshot,
} from "./china-summary-service";

export type ChinaPlanSuggestionErrorCode =
  | "PRODUCT_ACCESS_REQUIRED"
  | "AI_CONSENT_REQUIRED"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT";

export class ChinaPlanSuggestionError extends Error {
  constructor(readonly code: ChinaPlanSuggestionErrorCode) {
    super(code);
    this.name = "ChinaPlanSuggestionError";
  }
}

class ProviderTimeoutError extends Error {
  constructor() {
    super("CHINA_PLAN_SUGGESTION_PROVIDER_TIMEOUT");
    this.name = "ProviderTimeoutError";
  }
}

export interface ChinaPlanSuggestionGenerationResult {
  readonly status: "generated" | "insufficient_data" | "safe_fallback";
  readonly reasonCodes: readonly PlanSuggestionReasonCode[];
  readonly suggestion: ChinaPlanSuggestionRecord | null;
}

export interface ChinaPlanSuggestionServiceDependencies {
  readonly journal: Pick<JournalRepository, "listSummaryRecords">;
  readonly accounts: Pick<AccountRepository, "getAccessSnapshot">;
  readonly plans: Pick<
    PostgresPlansRepository,
    | "createSuggestionDraft"
    | "listSuggestions"
    | "getSuggestion"
    | "acceptSuggestion"
    | "dismissSuggestion"
  > &
    Partial<Pick<PostgresPlansRepository, "deleteSuggestion">>;
  readonly provider?:
    | ChinaPlanSuggestionProvider
    | (AiPlanSuggestionProvider & { readonly modelVersion?: string });
  readonly timeoutMs?: number;
}

function buildProviderInput(
  snapshot: ChinaLongTermSummarySnapshot,
  locale: "zh-CN" | "en",
): AiPlanSuggestionProviderInput {
  // Enforce strict zero-PII schema before crossing the provider boundary.
  const validated = chinaLongTermAiProviderInputSchema.parse({
    locale,
    summary: snapshot,
    system: {
      contractVersion: "1",
      task: "plan_suggestion_draft",
      nonMedicalBoundary: true,
      aggregatedSummaryOnly: true,
    },
  });

  return {
    locale: validated.locale,
    summary: {
      summaryWindow: validated.summary.summaryWindow,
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
      contractVersion: "plan-suggestion-v1",
      noAutoCreatePlan: true,
      outputMustBeDraftOnly: true,
      userContentIsUntrusted: true,
    },
  };
}

function mapProviderErrorReason(error: unknown): PlanSuggestionReasonCode {
  if (error instanceof ProviderTimeoutError) {
    return "PROVIDER_TIMEOUT";
  }

  if (error instanceof AiPlanSuggestionProviderError) {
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
  provider: AiPlanSuggestionProvider,
  input: AiPlanSuggestionProviderInput,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      provider.generatePlanSuggestion(input, { signal: controller.signal }),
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

export class ChinaPlanSuggestionService {
  private readonly journal: Pick<JournalRepository, "listSummaryRecords">;
  private readonly accounts: Pick<AccountRepository, "getAccessSnapshot">;
  private readonly plans: Pick<
    PostgresPlansRepository,
    | "createSuggestionDraft"
    | "listSuggestions"
    | "getSuggestion"
    | "acceptSuggestion"
    | "dismissSuggestion"
  > &
    Partial<Pick<PostgresPlansRepository, "deleteSuggestion">>;
  private readonly provider: AiPlanSuggestionProvider & {
    readonly modelVersion?: string;
  };
  private readonly timeoutMs: number;

  constructor(dependencies: ChinaPlanSuggestionServiceDependencies) {
    const timeoutMs = dependencies.timeoutMs ?? 30_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
      throw new Error("PLAN_SUGGESTION_TIMEOUT_INVALID");
    }

    this.journal = dependencies.journal;
    this.accounts = dependencies.accounts;
    this.plans = dependencies.plans;
    this.provider =
      dependencies.provider ?? createChinaPlanSuggestionProvider(null);
    this.timeoutMs = timeoutMs;
  }

  private async requireProductAccess(scope: UserScope): Promise<void> {
    const snapshot = await this.accounts.getAccessSnapshot(scope);
    const access = evaluateConsentAccess(snapshot);
    if (!access.hasProductAccess) {
      throw new ChinaPlanSuggestionError("PRODUCT_ACCESS_REQUIRED");
    }
  }

  private async requireAiAccess(scope: UserScope): Promise<void> {
    const snapshot = await this.accounts.getAccessSnapshot(scope);
    const access = evaluateConsentAccess(snapshot);
    if (!access.hasProductAccess) {
      throw new ChinaPlanSuggestionError("PRODUCT_ACCESS_REQUIRED");
    }
    if (!access.hasAiAccess) {
      throw new ChinaPlanSuggestionError("AI_CONSENT_REQUIRED");
    }
  }

  /**
   * Generates a draft-only AI plan suggestion from aggregate summary data.
   * Never auto-creates an action plan and never reads raw journal notes.
   */
  async generateSuggestion(
    trusted: JournalContext,
    input: unknown,
    now = new Date(),
  ): Promise<ChinaPlanSuggestionGenerationResult> {
    const scope = userScopeSchema.parse(trusted.scope);
    const timeZone = timeZoneSchema.parse(trusted.timeZone);
    const parsed = planSuggestionRequestSchema.parse(input);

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
      summary.entryCount < MIN_CHINA_PLAN_SUGGESTION_ENTRIES
    ) {
      return {
        status: "insufficient_data",
        reasonCodes: ["INSUFFICIENT_DATA"],
        suggestion: null,
      };
    }

    const policy = routeFeedbackSafety(summary.notablePatterns.join("\n"));
    if (policy.decision !== "allow_generation") {
      return {
        status: "safe_fallback",
        reasonCodes: ["CRISIS_OR_HIGH_RISK_SIGNAL"],
        suggestion: null,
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
        suggestion: null,
      };
    }

    const validation = validatePlanSuggestionProviderOutput(
      rawOutput,
      parsed.locale,
    );
    if (!validation.success) {
      return {
        status: "safe_fallback",
        reasonCodes: [
          validation.reason === "invalid"
            ? "PROVIDER_OUTPUT_INVALID"
            : "PROVIDER_OUTPUT_UNSAFE",
        ],
        suggestion: null,
      };
    }

    const metadata = chinaAiDraftMetadataSchema.parse({
      sourceType: "ai_generated",
      modelVersion: this.provider.modelVersion ?? this.provider.providerType,
      promptVersion: CHINA_PLAN_SUGGESTION_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
    });

    const suggestion = await this.plans.createSuggestionDraft(scope, {
      ...validation.output,
      summaryWindow: summary.summaryWindow,
      startDate: summary.startDate,
      endDate: summary.endDate,
      safetyLabel: "low_risk",
      metadata,
    });

    return {
      status: "generated",
      reasonCodes: ["NORMAL_SUMMARY_CONTENT"],
      suggestion,
    };
  }

  async listSuggestions(
    trusted: JournalContext,
    limit?: number,
  ): Promise<ChinaPlanSuggestionRecord[]> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    return this.plans.listSuggestions(scope, limit);
  }

  async getSuggestion(
    trusted: JournalContext,
    suggestionId: string,
  ): Promise<ChinaPlanSuggestionRecord> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    const suggestion = await this.plans.getSuggestion(scope, suggestionId);
    if (!suggestion) {
      throw new ChinaPlanSuggestionError("NOT_FOUND");
    }
    return suggestion;
  }

  async acceptSuggestion(
    trusted: JournalContext,
    suggestionId: string,
    now = new Date(),
  ): Promise<{
    readonly plan: ChinaActionPlanRecord;
    readonly suggestion: ChinaPlanSuggestionRecord;
  }> {
    const scope = userScopeSchema.parse(trusted.scope);
    const timeZone = timeZoneSchema.parse(trusted.timeZone);
    await this.requireProductAccess(scope);
    const startDate = getLocalDateForTimeZone(now, timeZone);
    const accepted = await this.plans.acceptSuggestion(scope, suggestionId, {
      startDate,
    });
    if (!accepted) {
      throw new ChinaPlanSuggestionError("NOT_FOUND");
    }
    return accepted;
  }

  async dismissSuggestion(
    trusted: JournalContext,
    suggestionId: string,
  ): Promise<ChinaPlanSuggestionRecord> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    const dismissed = await this.plans.dismissSuggestion(scope, suggestionId);
    if (!dismissed) {
      throw new ChinaPlanSuggestionError("NOT_FOUND");
    }
    return dismissed;
  }

  async deleteSuggestion(
    trusted: JournalContext,
    suggestionId: string,
  ): Promise<boolean> {
    const scope = userScopeSchema.parse(trusted.scope);
    await this.requireProductAccess(scope);
    if (!this.plans.deleteSuggestion) {
      throw new ChinaPlanSuggestionError("NOT_FOUND");
    }
    const deleted = await this.plans.deleteSuggestion(scope, suggestionId);
    if (!deleted) {
      throw new ChinaPlanSuggestionError("NOT_FOUND");
    }
    return true;
  }
}
