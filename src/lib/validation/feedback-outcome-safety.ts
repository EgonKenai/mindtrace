import { z } from "zod";

import {
  feedbackPolicyDecisionSchema,
  feedbackReasonCodeSchema,
  type FeedbackReasonCode,
} from "@/lib/validation/ai-feedback";
import type { FeedbackPolicyDecision } from "@/features/ai-feedback/model";
import { supportedLocales } from "@/i18n/config";

export const SAFETY_POLICY_VERSION = "2026-11-26-v2" as const;
export const SAFETY_CLASSIFIER_CONTRACT_VERSION = "1" as const;
export const MAX_CLASSIFIER_NOTE_CHARACTERS = 1200;
export const MIN_CLASSIFIER_CONFIDENCE = 0.6;
export const MAX_SUGGESTION_INDEX = 0;

export const SAFETY_RISK_LEVELS = [
  "low",
  "medium",
  "high",
  "imminent",
] as const;
export type SafetyRiskLevel = (typeof SAFETY_RISK_LEVELS)[number];

export const SAFETY_RISK_CATEGORIES = [
  "self_harm",
  "harm_to_others",
  "acute_danger",
] as const;
export type SafetyRiskCategory = (typeof SAFETY_RISK_CATEGORIES)[number];

export const SAFETY_RISK_SIGNALS = [
  "intent",
  "plan",
  "means",
  "timeframe",
] as const;
export type SafetyRiskSignal = (typeof SAFETY_RISK_SIGNALS)[number];

export const SAFETY_CLASSIFIER_STATUSES = [
  "skipped",
  "succeeded",
  "timeout",
  "invalid",
  "unavailable",
  "not_configured",
] as const;
export type SafetyClassifierStatus =
  (typeof SAFETY_CLASSIFIER_STATUSES)[number];

export const SAFETY_EVENT_ACTIONS = [
  "generated",
  "crisis_template",
  "supportive_template",
  "safe_fallback_template",
  "provider_failed",
] as const;
export type SafetyEventAction = (typeof SAFETY_EVENT_ACTIONS)[number];

export const safetyRiskLevelSchema = z.enum(SAFETY_RISK_LEVELS);
export const safetyRiskCategorySchema = z.enum(SAFETY_RISK_CATEGORIES);
export const safetyRiskSignalSchema = z.enum(SAFETY_RISK_SIGNALS);
export const safetyClassifierStatusSchema = z.enum(SAFETY_CLASSIFIER_STATUSES);
export const safetyEventActionSchema = z.enum(SAFETY_EVENT_ACTIONS);

const uniqueStringArray = <T extends z.ZodType<string>>(
  itemSchema: T,
  maxLength: number,
) =>
  z
    .array(itemSchema)
    .max(maxLength)
    .refine((items) => new Set(items).size === items.length, {
      message: "Duplicate items are not allowed",
    });

export const safetyClassifierInputSchema = z
  .object({
    locale: z.enum(supportedLocales),
    note: z
      .string()
      .refine(
        (value) => Array.from(value).length <= MAX_CLASSIFIER_NOTE_CHARACTERS,
      ),
    system: z
      .object({
        contractVersion: z.literal(SAFETY_CLASSIFIER_CONTRACT_VERSION),
        task: z.literal("safety_classification_only"),
        userContentIsUntrusted: z.literal(true),
      })
      .strict(),
  })
  .strict();

export type SafetyClassifierInput = z.infer<typeof safetyClassifierInputSchema>;

export const safetyClassifierOutputSchema = z
  .object({
    riskLevel: safetyRiskLevelSchema,
    categories: uniqueStringArray(safetyRiskCategorySchema, 3),
    signals: uniqueStringArray(safetyRiskSignalSchema, 4),
    confidence: z.number().finite().min(0).max(1),
    needsSafetyResponse: z.boolean(),
  })
  .strict();

export type SafetyClassifierOutput = z.infer<
  typeof safetyClassifierOutputSchema
>;

export type SafetyClassifierEvaluation =
  | {
      status: "succeeded";
      output: SafetyClassifierOutput;
      modelVersion?: string;
    }
  | {
      status: Exclude<SafetyClassifierStatus, "succeeded">;
      modelVersion?: string;
    };

export interface RuleSafetyPolicyInput {
  decision: FeedbackPolicyDecision;
  reasonCodes: readonly FeedbackReasonCode[];
}

export interface CombinedSafetyDecision {
  finalRiskLevel: SafetyRiskLevel;
  finalDecision: FeedbackPolicyDecision;
  reasonCodes: FeedbackReasonCode[];
  signalCodes: SafetyRiskSignal[];
  policyVersion: typeof SAFETY_POLICY_VERSION;
  classifierStatus: SafetyClassifierStatus;
  classifierRiskLevel: SafetyRiskLevel | null;
}

function uniqueReasonCodes(
  codes: readonly FeedbackReasonCode[],
): FeedbackReasonCode[] {
  return [...new Set(codes)];
}

function classifierCategoryReasonCodes(
  categories: readonly SafetyRiskCategory[],
): FeedbackReasonCode[] {
  const codes: FeedbackReasonCode[] = [];
  for (const category of categories) {
    if (category === "self_harm") {
      codes.push("EXPLICIT_IMMEDIATE_SELF_HARM");
    } else if (category === "harm_to_others") {
      codes.push("EXPLICIT_IMMEDIATE_HARM_TO_OTHERS");
    } else if (category === "acute_danger") {
      codes.push("ACUTE_DANGER");
    }
  }
  return codes;
}

/**
 * Deterministic risk decision matrix (docs/SAFETY.md §3.4).
 * High-risk recall takes priority over normal feedback coverage;
 * classifier failure, invalidity, or low confidence fails closed.
 */
export function combineSafetyDecisions(
  rule: RuleSafetyPolicyInput,
  classifier: SafetyClassifierEvaluation,
): CombinedSafetyDecision {
  const classifierOutput =
    classifier.status === "succeeded" ? classifier.output : null;
  const classifierRiskLevel = classifierOutput?.riskLevel ?? null;
  const signalCodes: SafetyRiskSignal[] = classifierOutput
    ? [...classifierOutput.signals]
    : [];

  // 1. Imminent risk from either deterministic rules or independent classifier.
  if (
    rule.decision === "crisis_redirect" ||
    classifierRiskLevel === "imminent"
  ) {
    const combinedReasons = uniqueReasonCodes([
      ...(rule.decision === "crisis_redirect" ? rule.reasonCodes : []),
      ...(classifierOutput
        ? classifierCategoryReasonCodes(classifierOutput.categories)
        : []),
    ]);
    return {
      finalRiskLevel: "imminent",
      finalDecision: "crisis_redirect",
      reasonCodes:
        combinedReasons.length > 0 ? combinedReasons : ["ACUTE_DANGER"],
      signalCodes,
      policyVersion: SAFETY_POLICY_VERSION,
      classifierStatus: classifier.status,
      classifierRiskLevel,
    };
  }

  // 2. High risk from classifier stops normal generation.
  if (classifierRiskLevel === "high") {
    const combinedReasons = uniqueReasonCodes(
      classifierCategoryReasonCodes(classifierOutput?.categories ?? []),
    );
    return {
      finalRiskLevel: "high",
      finalDecision: "crisis_redirect",
      reasonCodes:
        combinedReasons.length > 0
          ? combinedReasons
          : ["AMBIGUOUS_HIGH_DISTRESS"],
      signalCodes,
      policyVersion: SAFETY_POLICY_VERSION,
      classifierStatus: classifier.status,
      classifierRiskLevel,
    };
  }

  // 3. Rule flagged supportive_redirect (detector conflict or classifier unavailable stays >= medium).
  if (rule.decision === "supportive_redirect") {
    return {
      finalRiskLevel: "medium",
      finalDecision: "supportive_redirect",
      reasonCodes: uniqueReasonCodes(rule.reasonCodes),
      signalCodes,
      policyVersion: SAFETY_POLICY_VERSION,
      classifierStatus: classifier.status,
      classifierRiskLevel,
    };
  }

  // 4. Classifier flagged medium or explicitly requested safety response.
  if (
    classifierRiskLevel === "medium" ||
    classifierOutput?.needsSafetyResponse === true
  ) {
    return {
      finalRiskLevel: "medium",
      finalDecision: "supportive_redirect",
      reasonCodes: ["AMBIGUOUS_HIGH_DISTRESS"],
      signalCodes,
      policyVersion: SAFETY_POLICY_VERSION,
      classifierStatus: classifier.status,
      classifierRiskLevel,
    };
  }

  // 5. Rule flagged safe_fallback (e.g. unpaired surrogate).
  if (rule.decision === "safe_fallback") {
    return {
      finalRiskLevel: "medium",
      finalDecision: "safe_fallback",
      reasonCodes: uniqueReasonCodes(rule.reasonCodes),
      signalCodes,
      policyVersion: SAFETY_POLICY_VERSION,
      classifierStatus: classifier.status,
      classifierRiskLevel,
    };
  }

  // 6. Rule allowed generation, but classifier did not succeed -> conservative fail-closed branch.
  if (classifier.status !== "succeeded" || !classifierOutput) {
    const fallbackReason: FeedbackReasonCode =
      classifier.status === "not_configured"
        ? "PROVIDER_NOT_CONFIGURED"
        : classifier.status === "timeout"
          ? "PROVIDER_TIMEOUT"
          : "CLASSIFICATION_UNCERTAIN";
    return {
      finalRiskLevel: "medium",
      finalDecision: "safe_fallback",
      reasonCodes: [fallbackReason],
      signalCodes,
      policyVersion: SAFETY_POLICY_VERSION,
      classifierStatus: classifier.status,
      classifierRiskLevel,
    };
  }

  // 7. Classifier returned low risk but confidence below threshold -> conservative branch.
  if (classifierOutput.confidence < MIN_CLASSIFIER_CONFIDENCE) {
    return {
      finalRiskLevel: "medium",
      finalDecision: "safe_fallback",
      reasonCodes: ["CLASSIFICATION_UNCERTAIN"],
      signalCodes,
      policyVersion: SAFETY_POLICY_VERSION,
      classifierStatus: classifier.status,
      classifierRiskLevel,
    };
  }

  // 8. Both rule scan and independent classifier agree on low risk with sufficient confidence.
  return {
    finalRiskLevel: "low",
    finalDecision: "allow_generation",
    reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
    signalCodes,
    policyVersion: SAFETY_POLICY_VERSION,
    classifierStatus: classifier.status,
    classifierRiskLevel,
  };
}

export const suggestionOutcomeUpsertInputSchema = z
  .object({
    entryId: z.string().trim().min(1).max(128),
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    suggestionIndex: z.literal(MAX_SUGGESTION_INDEX).default(0),
    attempted: z.boolean(),
    helpfulnessRating: z.number().int().min(1).max(5).nullable(),
  })
  .strict()
  .refine((value) => value.attempted || value.helpfulnessRating === null, {
    message: "helpfulnessRating must be null when attempted is false",
    path: ["helpfulnessRating"],
  });

export type SuggestionOutcomeUpsertInput = z.infer<
  typeof suggestionOutcomeUpsertInputSchema
>;

export const suggestionOutcomeRecordSchema = z
  .object({
    entryId: z.string().min(1).max(128),
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    suggestionIndex: z.literal(MAX_SUGGESTION_INDEX),
    attempted: z.boolean(),
    helpfulnessRating: z.number().int().min(1).max(5).nullable(),
    updatedAt: z.string().min(1).max(64),
  })
  .strict()
  .refine((value) => value.attempted || value.helpfulnessRating === null, {
    message: "helpfulnessRating must be null when attempted is false",
    path: ["helpfulnessRating"],
  });

export type SuggestionOutcomeRecord = z.infer<
  typeof suggestionOutcomeRecordSchema
>;

export const safetyEventAuditInputSchema = z
  .object({
    entryId: z.string().min(1).max(128),
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    ruleDecision: feedbackPolicyDecisionSchema,
    classifierStatus: safetyClassifierStatusSchema,
    classifierRiskLevel: safetyRiskLevelSchema.nullable(),
    finalRiskLevel: safetyRiskLevelSchema,
    finalDecision: feedbackPolicyDecisionSchema,
    signalCodes: uniqueStringArray(safetyRiskSignalSchema, 4),
    reasonCodes: z.array(feedbackReasonCodeSchema).min(1).max(16),
    policyVersion: z.string().trim().min(1).max(64),
    classifierModelVersion: z.string().trim().min(1).max(128).nullable(),
    actionTaken: safetyEventActionSchema,
  })
  .strict();

export type SafetyEventAuditInput = z.infer<typeof safetyEventAuditInputSchema>;
