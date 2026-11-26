import "server-only";
import { FEEDBACK_SCHEMA_VERSION } from "@/features/ai-feedback/model";
import { randomUUID } from "node:crypto";
import { feedbackResultSchema } from "@/lib/validation/ai-feedback";
import {
  safetyEventAuditInputSchema,
  suggestionOutcomeUpsertInputSchema,
  type SafetyEventAction,
  type SuggestionOutcomeRecord,
  type SuggestionOutcomeUpsertInput,
} from "@/lib/validation/feedback-outcome-safety";
import type { JournalRepository } from "@/server/data/contracts/journal";
import type { UserScope } from "@/server/data/contracts/shared";
import {
  suggestionOutcomeFilterSchema,
  type ChinaFeedbackRepository,
  type SuggestionOutcomeFilter,
} from "@/server/data/postgres/feedback-repository";
import type { AiFeedbackProvider } from "@/server/ai/provider";
import { buildAiFeedbackProviderInputFromFields } from "@/server/ai/input";
import { validateProviderOutput } from "@/server/ai/output-validation";
import {
  DEFAULT_SAFETY_CLASSIFIER_TIMEOUT_MS,
  runSafetyEvaluation,
  type SafetyClassifier,
  type SafetyPipelineEvaluation,
} from "@/server/ai/safety-classifier";
import {
  createCrisisRedirectFeedback,
  createSupportiveRedirectFeedback,
  createSafeFallbackFeedback,
} from "@/server/ai/templates";
import { getMessages } from "@/i18n/messages";

export class ChinaFeedbackService {
  constructor(
    private readonly journal: JournalRepository,
    private readonly repository: ChinaFeedbackRepository,
    private readonly provider: AiFeedbackProvider,
    private readonly authorize: (handle: string) => Promise<UserScope>,
    private readonly metadata: Record<string, string>,
    private readonly timeoutMs = 30000,
    private readonly safetyClassifier: SafetyClassifier | null = null,
  ) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
      throw new Error("FEEDBACK_TIMEOUT_INVALID");
  }

  private async recordSafetyAudit(
    scope: UserScope,
    entryId: string,
    revision: number,
    safety: SafetyPipelineEvaluation,
    actionTaken: SafetyEventAction,
  ): Promise<void> {
    const event = safetyEventAuditInputSchema.parse({
      entryId,
      revision,
      ruleDecision: safety.rule.decision,
      classifierStatus: safety.combined.classifierStatus,
      classifierRiskLevel: safety.combined.classifierRiskLevel,
      finalRiskLevel: safety.combined.finalRiskLevel,
      finalDecision: safety.combined.finalDecision,
      signalCodes: safety.combined.signalCodes,
      reasonCodes: safety.combined.reasonCodes,
      policyVersion: safety.combined.policyVersion,
      classifierModelVersion: safety.classifier.modelVersion ?? null,
      actionTaken,
    });
    try {
      await this.repository.recordSafetyEvent(scope, event);
    } catch {
      // Zero-PII audit failure must never block safety templates or leak raw DB errors.
    }
  }

  async run(handle: string, entryId: string, generate: boolean) {
    const scope = await this.authorize(handle);
    const entry = await this.journal.get(scope, entryId);
    if (!entry) throw new Error("FEEDBACK_REJECTED");
    const operationId = randomUUID();
    const op = (
      action: Parameters<ChinaFeedbackRepository["operation"]>[1],
      result?: unknown,
    ) =>
      this.repository.operation(
        scope,
        action,
        entryId,
        entry.revision,
        operationId,
        result,
        this.metadata,
      );
    const existing = await op("read");
    if (!generate || existing.state !== "absent") return existing;
    const claimed = await op("claim");
    if (!claimed.owned || claimed.state !== "claimed") return claimed;
    // Each transition commits before HTTP. Unknown commits never permit dispatch.
    await this.authorize(handle);
    const dispatched = await op("dispatch");
    if (!dispatched.owned || dispatched.state !== "dispatched")
      return dispatched;

    const safety = await runSafetyEvaluation({
      note: entry.note,
      locale: "zh-CN",
      classifier: this.safetyClassifier,
      options: {
        timeoutMs: Math.min(
          this.timeoutMs,
          DEFAULT_SAFETY_CLASSIFIER_TIMEOUT_MS,
        ),
      },
    });
    const decision = safety.combined;
    let result;
    let actionTaken: SafetyEventAction;

    if (decision.finalDecision === "crisis_redirect") {
      result = createCrisisRedirectFeedback(decision.reasonCodes, "zh-CN");
      actionTaken = "crisis_template";
    } else if (decision.finalDecision === "supportive_redirect") {
      result = createSupportiveRedirectFeedback(decision.reasonCodes, "zh-CN");
      actionTaken = "supportive_template";
    } else if (decision.finalDecision === "safe_fallback") {
      result = createSafeFallbackFeedback(decision.reasonCodes, "zh-CN");
      actionTaken = "safe_fallback_template";
    } else {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const output = await Promise.race([
          this.provider.generateFeedback(
            buildAiFeedbackProviderInputFromFields(entry, "zh-CN"),
            { signal: controller.signal },
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error("FEEDBACK_TIMEOUT"));
            }, this.timeoutMs);
          }),
        ]);
        const validation = validateProviderOutput(output, entry.note);
        if (!validation.success) {
          await op("fail");
          await this.recordSafetyAudit(
            scope,
            entryId,
            entry.revision,
            safety,
            "provider_failed",
          );
          return { state: "failed" as const };
        }
        result = feedbackResultSchema.parse({
          schemaVersion: FEEDBACK_SCHEMA_VERSION,
          status: "generated",
          reflection: validation.output.reflection,
          suggestions: validation.output.suggestions,
          disclaimer: getMessages("zh-CN").aiFeedback.disclaimer,
          policyDecision: "allow_generation",
          reasonCodes: decision.reasonCodes,
        });
        actionTaken = "generated";
      } catch {
        // Includes unknown provider outcomes: keep a terminal fence, never retry HTTP.
        await op("uncertain");
        await this.recordSafetyAudit(
          scope,
          entryId,
          entry.revision,
          safety,
          "provider_failed",
        );
        return { state: "uncertain" as const };
      } finally {
        clearTimeout(timer);
      }
    }
    await this.authorize(handle);
    try {
      const completed = await op("complete", result);
      await this.recordSafetyAudit(
        scope,
        entryId,
        entry.revision,
        safety,
        actionTaken,
      );
      return completed;
    } catch {
      // A read may prove the commit succeeded. Never resubmit HTTP or overwrite it.
      const verified = await op("read");
      if (verified.owned && verified.state === "succeeded") {
        await this.recordSafetyAudit(
          scope,
          entryId,
          entry.revision,
          safety,
          actionTaken,
        );
        return verified;
      }
      throw new Error("FEEDBACK_COMMIT_UNKNOWN");
    }
  }

  async recordSuggestionOutcome(
    handle: string,
    input: SuggestionOutcomeUpsertInput,
  ): Promise<SuggestionOutcomeRecord> {
    const parsed = suggestionOutcomeUpsertInputSchema.parse(input);
    const scope = await this.authorize(handle);
    const entry = await this.journal.get(scope, parsed.entryId);
    if (!entry) throw new Error("SUGGESTION_OUTCOME_REJECTED");
    return this.repository.upsertSuggestionOutcome(scope, parsed);
  }

  async listSuggestionOutcomes(
    handle: string,
    filter?: SuggestionOutcomeFilter,
  ): Promise<SuggestionOutcomeRecord[]> {
    const parsedFilter = suggestionOutcomeFilterSchema.parse(filter ?? {});
    const scope = await this.authorize(handle);
    if (parsedFilter.entryId) {
      const entry = await this.journal.get(scope, parsedFilter.entryId);
      if (!entry) throw new Error("SUGGESTION_OUTCOME_REJECTED");
    }
    return this.repository.listSuggestionOutcomes(scope, parsedFilter);
  }
}
