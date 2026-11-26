import "server-only";
import { FEEDBACK_SCHEMA_VERSION } from "@/features/ai-feedback/model";
import { randomUUID } from "node:crypto";
import { feedbackResultSchema } from "@/lib/validation/ai-feedback";
import type { JournalRepository } from "@/server/data/contracts/journal";
import type { UserScope } from "@/server/data/contracts/shared";
import type { ChinaFeedbackRepository } from "@/server/data/postgres/feedback-repository";
import type { AiFeedbackProvider } from "@/server/ai/provider";
import { buildAiFeedbackProviderInputFromFields } from "@/server/ai/input";
import { routeFeedbackSafety } from "@/server/ai/policy";
import { validateProviderOutput } from "@/server/ai/output-validation";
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
  ) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
      throw new Error("FEEDBACK_TIMEOUT_INVALID");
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
    const policy = routeFeedbackSafety(entry.note);
    let result;
    if (policy.decision === "crisis_redirect")
      result = createCrisisRedirectFeedback(policy.reasonCodes, "zh-CN");
    else if (policy.decision === "supportive_redirect")
      result = createSupportiveRedirectFeedback(policy.reasonCodes, "zh-CN");
    else if (policy.decision === "safe_fallback")
      result = createSafeFallbackFeedback(policy.reasonCodes, "zh-CN");
    else {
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
          return { state: "failed" as const };
        }
        result = feedbackResultSchema.parse({
          schemaVersion: FEEDBACK_SCHEMA_VERSION,
          status: "generated",
          reflection: validation.output.reflection,
          suggestions: validation.output.suggestions,
          disclaimer: getMessages("zh-CN").aiFeedback.disclaimer,
          policyDecision: "allow_generation",
          reasonCodes: policy.reasonCodes,
        });
      } catch {
        // Includes unknown provider outcomes: keep a terminal fence, never retry HTTP.
        await op("uncertain");
        return { state: "uncertain" as const };
      } finally {
        clearTimeout(timer);
      }
    }
    await this.authorize(handle);
    try {
      return await op("complete", result);
    } catch {
      // A read may prove the commit succeeded. Never resubmit HTTP or overwrite it.
      const verified = await op("read");
      if (verified.owned && verified.state === "succeeded") return verified;
      throw new Error("FEEDBACK_COMMIT_UNKNOWN");
    }
  }
}
