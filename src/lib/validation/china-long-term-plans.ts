import { z } from "zod";

import {
  JOURNAL_EVENT_TAG_IDS,
  JOURNAL_MAX_EVENT_TAGS,
} from "@/features/journal/model";
import {
  LONG_TERM_INSIGHT_STATUSES,
  LONG_TERM_SUMMARY_WINDOWS,
} from "@/features/long-term/model";
import {
  PLAN_ACTION_STATUSES,
  PLAN_CHECK_IN_FREQUENCIES,
  PLAN_STATUSES,
  PLAN_SUGGESTION_STATUSES,
} from "@/features/plans/model";
import { supportedLocales } from "@/i18n/config";
import {
  longTermInsightGentleSuggestionSchema,
  longTermInsightPatternSchema,
  longTermInsightRequestSchema,
  providerLongTermInsightOutputSchema,
} from "@/lib/validation/long-term-insights";
import { longTermSummaryQuerySchema } from "@/lib/validation/long-term";
import {
  planSuggestionRequestSchema,
  providerPlanSuggestionOutputSchema,
  suggestedPlanActionSchema,
} from "@/lib/validation/plan-suggestions";
import {
  createPlanActionInputSchema,
  createPlanInputSchema,
  updatePlanActionInputSchema,
  updatePlanInputSchema,
} from "@/lib/validation/plans";

export const CHINA_LONG_TERM_SCHEMA_VERSION = 1 as const;
export const CHINA_PLAN_SUGGESTION_PROMPT_VERSION = "2026-11-26-v1" as const;
export const CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION = "2026-11-26-v1" as const;
export const CHINA_LONG_TERM_SAFETY_POLICY_VERSION = "2026-11-26-v2" as const;
export const MIN_CHINA_LONG_TERM_INSIGHT_ENTRIES = 3 as const;
export const MIN_CHINA_PLAN_SUGGESTION_ENTRIES = 3 as const;

export const CHINA_P2B_EXPORT_LIMITS = {
  maxActionPlans: 2_000,
  maxPlanActionsPerPlan: 200,
  maxPlanSuggestions: 2_000,
  maxLongTermInsights: 2_000,
} as const;

export const CHINA_P2B_AI_METADATA_ALLOWED_KEYS = [
  "sourceType",
  "modelVersion",
  "promptVersion",
  "safetyPolicyVersion",
] as const;

export const CHINA_P2B_TABLES = [
  "mindtrace.action_plans",
  "mindtrace.plan_actions",
  "mindtrace.plan_suggestions",
  "mindtrace.long_term_insights",
] as const;

export const CHINA_PLAN_SOURCE_TYPES = ["manual", "ai_suggested"] as const;
export type ChinaPlanSourceType = (typeof CHINA_PLAN_SOURCE_TYPES)[number];

export const CHINA_AI_DRAFT_SAFETY_LABELS = [
  "low_risk",
  "safe_fallback",
] as const;
export type ChinaAiDraftSafetyLabel =
  (typeof CHINA_AI_DRAFT_SAFETY_LABELS)[number];

const localDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidLocalDate(value: string): boolean {
  const match = localDatePattern.exec(value);
  if (!match) {
    return false;
  }
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

const chinaResourceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

const chinaLocalDateSchema = z.string().refine(isValidLocalDate, {
  message: "Invalid YYYY-MM-DD local date",
});

const chinaTimestampTextSchema = z.string().min(1).max(64);

const chinaLinkedTagsSchema = z
  .array(z.enum(JOURNAL_EVENT_TAG_IDS))
  .max(JOURNAL_MAX_EVENT_TAGS)
  .refine((tags) => new Set(tags).size === tags.length, {
    message: "Duplicate tags are not allowed",
  });

const chinaSummaryWindowSchema = z.union([
  z.literal(LONG_TERM_SUMMARY_WINDOWS[0]),
  z.literal(LONG_TERM_SUMMARY_WINDOWS[1]),
  z.literal(LONG_TERM_SUMMARY_WINDOWS[2]),
]);

const safeMetadataValueSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value));

export const chinaAiDraftMetadataSchema = z
  .object({
    sourceType: safeMetadataValueSchema.optional(),
    modelVersion: safeMetadataValueSchema.optional(),
    promptVersion: safeMetadataValueSchema.optional(),
    safetyPolicyVersion: safeMetadataValueSchema.optional(),
  })
  .strict();

export type ChinaAiDraftMetadata = z.infer<typeof chinaAiDraftMetadataSchema>;

// Re-export shared validated request schemas for P2-B HTTP routes.
export {
  createPlanActionInputSchema,
  createPlanInputSchema,
  longTermInsightRequestSchema,
  longTermSummaryQuerySchema,
  planSuggestionRequestSchema,
  providerLongTermInsightOutputSchema,
  providerPlanSuggestionOutputSchema,
  suggestedPlanActionSchema,
  updatePlanActionInputSchema,
  updatePlanInputSchema,
};

export const chinaPlanActionRecordSchema = z
  .object({
    id: chinaResourceIdSchema,
    planId: chinaResourceIdSchema,
    title: z.string().min(1).max(120),
    description: z.string().max(1000),
    status: z.enum(PLAN_ACTION_STATUSES),
    dueDate: chinaLocalDateSchema.nullable(),
    completedAt: chinaTimestampTextSchema.nullable(),
    schemaVersion: z.literal(CHINA_LONG_TERM_SCHEMA_VERSION),
    createdAt: chinaTimestampTextSchema,
    updatedAt: chinaTimestampTextSchema,
  })
  .strict()
  .refine(
    (value) => (value.status === "done") === (value.completedAt !== null),
    {
      message: "completedAt must be set if and only if status is done",
      path: ["completedAt"],
    },
  );

export type ChinaPlanActionRecord = z.infer<typeof chinaPlanActionRecordSchema>;

export const chinaActionPlanRecordSchema = z
  .object({
    id: chinaResourceIdSchema,
    title: z.string().min(1).max(120),
    description: z.string().max(1000),
    status: z.enum(PLAN_STATUSES),
    sourceType: z.enum(CHINA_PLAN_SOURCE_TYPES),
    sourceSuggestionId: chinaResourceIdSchema.nullable(),
    startDate: chinaLocalDateSchema,
    targetDate: chinaLocalDateSchema.nullable(),
    checkInFrequency: z.enum(PLAN_CHECK_IN_FREQUENCIES),
    linkedTags: chinaLinkedTagsSchema,
    actions: z
      .array(chinaPlanActionRecordSchema)
      .max(CHINA_P2B_EXPORT_LIMITS.maxPlanActionsPerPlan),
    schemaVersion: z.literal(CHINA_LONG_TERM_SCHEMA_VERSION),
    createdAt: chinaTimestampTextSchema,
    updatedAt: chinaTimestampTextSchema,
  })
  .strict()
  .refine(
    (value) =>
      value.sourceType === "ai_suggested" || value.sourceSuggestionId === null,
    {
      message: "manual plans cannot reference a sourceSuggestionId",
      path: ["sourceSuggestionId"],
    },
  );

export type ChinaActionPlanRecord = z.infer<typeof chinaActionPlanRecordSchema>;

export const chinaLongTermSummarySnapshotSchema = z
  .object({
    summaryWindow: chinaSummaryWindowSchema,
    startDate: chinaLocalDateSchema,
    endDate: chinaLocalDateSchema,
    entryCount: z.number().int().min(0),
    moodAverage: z.number().min(1).max(10).nullable(),
    stressAverage: z.number().min(1).max(10).nullable(),
    energyAverage: z.number().min(1).max(10).nullable(),
    sleepAverage: z.number().min(0).max(24).nullable(),
    sleepQualityAverage: z.number().min(1).max(10).nullable(),
    mostCommonTags: z
      .array(
        z
          .object({
            tag: z.enum(JOURNAL_EVENT_TAG_IDS),
            count: z.number().int().min(1),
          })
          .strict(),
      )
      .max(JOURNAL_EVENT_TAG_IDS.length),
    notablePatterns: z.array(z.string().min(1).max(240)).max(10),
    missingDays: z.array(chinaLocalDateSchema).max(30),
  })
  .strict()
  .refine((value) => value.endDate >= value.startDate, {
    message: "endDate must be on or after startDate",
    path: ["endDate"],
  });

export type ChinaLongTermSummarySnapshot = z.infer<
  typeof chinaLongTermSummarySnapshotSchema
>;

/**
 * Strict zero-PII provider input for AI plan suggestions and 7/14/30-day AI insights.
 * Never carries raw journal notes, uid, email, cookies, tokens, or DB paths.
 */
export const chinaLongTermAiProviderInputSchema = z
  .object({
    locale: z.enum(supportedLocales),
    summary: chinaLongTermSummarySnapshotSchema,
    system: z
      .object({
        contractVersion: z.literal("1"),
        task: z.enum(["plan_suggestion_draft", "long_term_insight_draft"]),
        nonMedicalBoundary: z.literal(true),
        aggregatedSummaryOnly: z.literal(true),
      })
      .strict(),
  })
  .strict();

export type ChinaLongTermAiProviderInput = z.infer<
  typeof chinaLongTermAiProviderInputSchema
>;

export const chinaPlanSuggestionRecordSchema = z
  .object({
    id: chinaResourceIdSchema,
    summaryWindow: chinaSummaryWindowSchema,
    startDate: chinaLocalDateSchema,
    endDate: chinaLocalDateSchema,
    status: z.enum(PLAN_SUGGESTION_STATUSES),
    safetyLabel: z.enum(CHINA_AI_DRAFT_SAFETY_LABELS),
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(800),
    rationale: z.string().min(1).max(800),
    linkedTags: chinaLinkedTagsSchema,
    suggestedActions: z.array(suggestedPlanActionSchema).min(1).max(5),
    acceptedPlanId: chinaResourceIdSchema.nullable(),
    metadata: chinaAiDraftMetadataSchema,
    schemaVersion: z.literal(CHINA_LONG_TERM_SCHEMA_VERSION),
    generatedAt: chinaTimestampTextSchema,
    updatedAt: chinaTimestampTextSchema,
  })
  .strict()
  .refine((value) => value.endDate >= value.startDate, {
    message: "endDate must be on or after startDate",
    path: ["endDate"],
  })
  .refine(
    (value) => value.status === "accepted" || value.acceptedPlanId === null,
    {
      message: "acceptedPlanId is only allowed when status is accepted",
      path: ["acceptedPlanId"],
    },
  );

export type ChinaPlanSuggestionRecord = z.infer<
  typeof chinaPlanSuggestionRecordSchema
>;

export const chinaLongTermInsightRecordSchema = z
  .object({
    id: chinaResourceIdSchema,
    summaryWindow: chinaSummaryWindowSchema,
    startDate: chinaLocalDateSchema,
    endDate: chinaLocalDateSchema,
    status: z.enum(LONG_TERM_INSIGHT_STATUSES),
    safetyLabel: z.enum(CHINA_AI_DRAFT_SAFETY_LABELS),
    title: z.string().min(1).max(140),
    overview: z.string().min(1).max(1000),
    patterns: z.array(longTermInsightPatternSchema).min(1).max(5),
    strengths: z.array(z.string().min(1).max(300)).max(5),
    watchPoints: z.array(z.string().min(1).max(300)).max(5),
    gentleSuggestions: z
      .array(longTermInsightGentleSuggestionSchema)
      .min(1)
      .max(3),
    planSuggestionRefs: z.array(chinaResourceIdSchema).max(5),
    sourceSummarySnapshot: chinaLongTermSummarySnapshotSchema,
    metadata: chinaAiDraftMetadataSchema,
    schemaVersion: z.literal(CHINA_LONG_TERM_SCHEMA_VERSION),
    generatedAt: chinaTimestampTextSchema,
    updatedAt: chinaTimestampTextSchema,
  })
  .strict()
  .refine((value) => value.endDate >= value.startDate, {
    message: "endDate must be on or after startDate",
    path: ["endDate"],
  });

export type ChinaLongTermInsightRecord = z.infer<
  typeof chinaLongTermInsightRecordSchema
>;

export function canTransitionPlanSuggestionStatus(
  from: ChinaPlanSuggestionRecord["status"],
  to: ChinaPlanSuggestionRecord["status"],
): boolean {
  return from === "draft" && (to === "accepted" || to === "dismissed");
}

export function canTransitionLongTermInsightStatus(
  from: ChinaLongTermInsightRecord["status"],
  to: ChinaLongTermInsightRecord["status"],
): boolean {
  return from === "draft" && (to === "saved" || to === "dismissed");
}

// Export coverage schemas (aligned with china-export-schema.ts zero-PII whitelist).
export const chinaExportPlanActionSchema = chinaPlanActionRecordSchema;
export const chinaExportActionPlanSchema = chinaActionPlanRecordSchema;
export const chinaExportPlanSuggestionSchema = chinaPlanSuggestionRecordSchema;
export const chinaExportLongTermInsightSchema =
  chinaLongTermInsightRecordSchema;
