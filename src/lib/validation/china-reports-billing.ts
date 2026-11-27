import { z } from "zod";

import {
  JOURNAL_EVENT_TAG_IDS,
  JOURNAL_MAX_EVENT_TAGS,
} from "@/features/journal/model";
import { supportedLocales } from "@/i18n/config";
import type { UserScope } from "@/server/data/contracts/shared";

export const CHINA_REPORT_SCHEMA_VERSION = 1 as const;
export const CHINA_REPORT_WINDOW_DAYS = 30 as const;
export const CHINA_REPORT_MIN_ENTRY_DAYS = 14 as const;
export const CHINA_REPORT_MIN_CORRELATION_SAMPLES = 7 as const;
export const CHINA_REPORT_GOALS_COUNT = 3 as const;

export const CHINA_REPORT_PROMPT_VERSION = "2026-11-27-v1" as const;
export const CHINA_REPORT_SAFETY_POLICY_VERSION = "2026-11-27-v2" as const;
export const CHINA_REPORT_FEATURE_FLAG_KEY = "report30Day" as const;

export const CHINA_P2C_TABLES = [
  "mindtrace.feature_flags",
  "mindtrace.entitlements",
  "mindtrace.monthly_reports",
] as const;

export const CHINA_P2C_USER_OWNED_TABLES = [
  "mindtrace.entitlements",
  "mindtrace.monthly_reports",
] as const;

export const CHINA_P2C_EXPORT_LIMITS = {
  maxMonthlyReports: 240,
} as const;

export const CHINA_BILLING_PROVIDERS = [
  "test",
  "manual_grant",
  "stripe",
  "alipay",
  "wechat_pay",
] as const;
export type ChinaBillingProviderName = (typeof CHINA_BILLING_PROVIDERS)[number];

export const CHINA_MONTHLY_REPORT_STATUSES = [
  "pending",
  "ready",
  "insufficient_data",
  "failed",
] as const;
export type ChinaMonthlyReportStatus =
  (typeof CHINA_MONTHLY_REPORT_STATUSES)[number];

export const CHINA_MONTHLY_REPORT_SOURCE_TYPES = [
  "ai_generated",
  "rules_fallback",
  "insufficient_data",
  "pending",
] as const;
export type ChinaMonthlyReportSourceType =
  (typeof CHINA_MONTHLY_REPORT_SOURCE_TYPES)[number];

export const CHINA_MONTHLY_REPORT_SAFETY_LABELS = [
  "low_risk",
  "safe_fallback",
  "insufficient_data",
  "pending",
] as const;
export type ChinaMonthlyReportSafetyLabel =
  (typeof CHINA_MONTHLY_REPORT_SAFETY_LABELS)[number];

export const CHINA_CORRELATION_PAIR_KEYS = [
  "sleep_hours_vs_mood",
  "sleep_hours_vs_stress",
  "sleep_quality_vs_mood",
  "sleep_quality_vs_energy",
  "stress_vs_mood",
  "stress_vs_energy",
] as const;
export type ChinaCorrelationPairKey =
  (typeof CHINA_CORRELATION_PAIR_KEYS)[number];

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

function diffLocalDays(startDate: string, endDate: string): number {
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const endUtc = Date.UTC(ey, em - 1, ed);
  return Math.round((endUtc - startUtc) / 86_400_000);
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

const chinaEventTagsSchema = z
  .array(z.enum(JOURNAL_EVENT_TAG_IDS))
  .max(JOURNAL_MAX_EVENT_TAGS)
  .refine((tags) => new Set(tags).size === tags.length, {
    message: "Duplicate tags are not allowed",
  });

const safeMetadataValueSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value));

export const chinaFeatureFlagKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);

export const chinaFeatureFlagRecordSchema = z
  .object({
    flagKey: chinaFeatureFlagKeySchema,
    enabled: z.boolean(),
    rolloutPercent: z.number().int().min(0).max(100),
    description: z.string().max(240),
    schemaVersion: z.literal(CHINA_REPORT_SCHEMA_VERSION),
    createdAt: chinaTimestampTextSchema,
    updatedAt: chinaTimestampTextSchema,
  })
  .strict();

export type ChinaFeatureFlagRecord = z.infer<
  typeof chinaFeatureFlagRecordSchema
>;

export const chinaEntitlementFeaturesSchema = z
  .object({
    report30Day: z.boolean(),
  })
  .strict();

export type ChinaEntitlementFeatures = z.infer<
  typeof chinaEntitlementFeaturesSchema
>;

export const chinaUserEntitlementsSchema = z
  .object({
    provider: z.enum(CHINA_BILLING_PROVIDERS),
    features: chinaEntitlementFeaturesSchema,
    validUntil: chinaTimestampTextSchema.nullable(),
    reason: z.string().max(240),
    schemaVersion: z.literal(CHINA_REPORT_SCHEMA_VERSION),
    createdAt: chinaTimestampTextSchema,
    updatedAt: chinaTimestampTextSchema,
  })
  .strict();

export type ChinaUserEntitlements = z.infer<typeof chinaUserEntitlementsSchema>;

export interface BillingCheckoutInput {
  readonly scope: UserScope;
  readonly featureKey: keyof ChinaEntitlementFeatures;
  readonly locale: (typeof supportedLocales)[number];
  readonly returnUrl: string;
}

export interface BillingCheckoutResult {
  readonly checkoutUrl: string;
  readonly sessionId: string;
  readonly provider: ChinaBillingProviderName;
}

export interface BillingWebhookInput {
  readonly rawBody: string;
  readonly signatureHeader: string;
}

/**
 * Provider-agnostic server-side billing boundary.
 * Report services depend solely on this interface, never on TestBillingProvider internals.
 */
export interface BillingProvider {
  readonly providerName: ChinaBillingProviderName;
  getEntitlements(scope: UserScope): Promise<ChinaUserEntitlements | null>;
  createCheckoutSession?(
    input: BillingCheckoutInput,
  ): Promise<BillingCheckoutResult>;
  handleWebhook?(input: BillingWebhookInput): Promise<void>;
}

export function isEntitlementActive(
  entitlements: ChinaUserEntitlements | null | undefined,
  featureKey: keyof ChinaEntitlementFeatures,
  now: Date = new Date(),
): boolean {
  if (!entitlements || !entitlements.features[featureKey]) {
    return false;
  }
  if (entitlements.validUntil === null) {
    return true;
  }
  const expiresAtMs = Date.parse(entitlements.validUntil);
  if (Number.isNaN(expiresAtMs)) {
    return false;
  }
  return expiresAtMs > now.getTime();
}

export const chinaReportMetadataSchema = z
  .object({
    sourceType: safeMetadataValueSchema.optional(),
    modelVersion: safeMetadataValueSchema.optional(),
    promptVersion: safeMetadataValueSchema.optional(),
    safetyPolicyVersion: safeMetadataValueSchema.optional(),
  })
  .strict();

export type ChinaReportMetadata = z.infer<typeof chinaReportMetadataSchema>;

export const chinaReportCorrelationStatSchema = z
  .object({
    pairKey: z.enum(CHINA_CORRELATION_PAIR_KEYS),
    sampleCount: z.number().int().min(0).max(30),
    direction: z.enum(["positive", "negative", "mixed", "insufficient"]),
    strength: z.enum(["weak", "moderate", "insufficient"]),
    nonCausalNote: z.string().min(1).max(200),
  })
  .strict()
  .refine(
    (value) =>
      value.sampleCount >= CHINA_REPORT_MIN_CORRELATION_SAMPLES ||
      (value.direction === "insufficient" && value.strength === "insufficient"),
    {
      message:
        "Correlations below minimum sample threshold must be marked insufficient",
      path: ["direction"],
    },
  );

export type ChinaReportCorrelationStat = z.infer<
  typeof chinaReportCorrelationStatSchema
>;

export const chinaReportMethodOutcomeStatSchema = z
  .object({
    suggestionKey: z.string().min(1).max(120),
    triedCount: z.number().int().min(0).max(500),
    skippedCount: z.number().int().min(0).max(500),
    avgHelpfulness: z.number().min(1).max(5).nullable(),
    evidenceLevel: z.enum(["helpful", "mixed", "unhelpful", "insufficient"]),
  })
  .strict()
  .refine((value) => value.triedCount > 0 || value.avgHelpfulness === null, {
    message: "avgHelpfulness must be null when triedCount is 0",
    path: ["avgHelpfulness"],
  });

export type ChinaReportMethodOutcomeStat = z.infer<
  typeof chinaReportMethodOutcomeStatSchema
>;

export const chinaMonthlyReportStatisticsSchema = z
  .object({
    windowDays: z.literal(CHINA_REPORT_WINDOW_DAYS),
    periodStart: chinaLocalDateSchema,
    periodEnd: chinaLocalDateSchema,
    timeZone: z.string().min(1).max(100),
    entryDayCount: z.number().int().min(0).max(CHINA_REPORT_WINDOW_DAYS),
    entryCount: z.number().int().min(0),
    missingDayCount: z.number().int().min(0).max(CHINA_REPORT_WINDOW_DAYS),
    averages: z
      .object({
        mood: z.number().min(1).max(10).nullable(),
        stress: z.number().min(1).max(10).nullable(),
        energy: z.number().min(1).max(10).nullable(),
        sleepHours: z.number().min(0).max(24).nullable(),
        sleepQuality: z.number().min(1).max(10).nullable(),
      })
      .strict(),
    topStressTags: z
      .array(
        z
          .object({
            tag: z.enum(JOURNAL_EVENT_TAG_IDS),
            count: z.number().int().min(1),
            avgStress: z.number().min(1).max(10),
          })
          .strict(),
      )
      .max(5),
    correlations: z.array(chinaReportCorrelationStatSchema).max(6),
    methodOutcomes: z.array(chinaReportMethodOutcomeStatSchema).max(10),
  })
  .strict()
  .refine(
    (value) =>
      diffLocalDays(value.periodStart, value.periodEnd) ===
      CHINA_REPORT_WINDOW_DAYS - 1,
    {
      message: "30-day report period must span exactly 30 local calendar days",
      path: ["periodEnd"],
    },
  )
  .refine(
    (value) =>
      value.entryDayCount + value.missingDayCount === CHINA_REPORT_WINDOW_DAYS,
    {
      message: "entryDayCount + missingDayCount must equal 30",
      path: ["missingDayCount"],
    },
  )
  .refine((value) => value.entryCount >= value.entryDayCount, {
    message: "entryCount cannot be smaller than entryDayCount",
    path: ["entryCount"],
  });

export type ChinaMonthlyReportStatistics = z.infer<
  typeof chinaMonthlyReportStatisticsSchema
>;

export const chinaMonthlyReportGoalSchema = z
  .object({
    title: z.string().min(1).max(120),
    action: z.string().min(1).max(300),
    riskLevel: z.literal("low"),
    pausable: z.literal(true),
  })
  .strict();

export type ChinaMonthlyReportGoal = z.infer<
  typeof chinaMonthlyReportGoalSchema
>;

export const chinaPersonalCopingCardSchema = z
  .object({
    helpfulMethods: z.array(z.string().min(1).max(160)).max(5),
    trustedSupportReminders: z.array(z.string().min(1).max(160)).min(1).max(3),
    groundingSteps: z.array(z.string().min(1).max(160)).min(1).max(4),
    nonCrisisDisclaimer: z.string().min(1).max(240),
    isCrisisPlan: z.literal(false),
  })
  .strict();

export type ChinaPersonalCopingCard = z.infer<
  typeof chinaPersonalCopingCardSchema
>;

export const chinaMonthlyReportContentSchema = z
  .object({
    overview: z.string().min(1).max(1000),
    recurringStressors: z
      .array(
        z
          .object({
            label: z.string().min(1).max(120),
            observation: z.string().min(1).max(320),
            relatedTags: chinaEventTagsSchema,
          })
          .strict(),
      )
      .max(5),
    possibleAssociations: z
      .array(
        z
          .object({
            title: z.string().min(1).max(120),
            description: z.string().min(1).max(360),
            sampleCount: z.number().int().min(0).max(30),
            nonCausalDisclaimer: z.string().min(1).max(200),
          })
          .strict(),
      )
      .max(6),
    triedMethodsSummary: z
      .object({
        triedMethods: z.array(z.string().min(1).max(160)).max(10),
        potentiallyHelpful: z.array(z.string().min(1).max(160)).max(5),
        unhelpfulOrInsufficient: z.array(z.string().min(1).max(160)).max(5),
      })
      .strict(),
    nextMonthGoals: z
      .array(chinaMonthlyReportGoalSchema)
      .length(CHINA_REPORT_GOALS_COUNT),
    personalCopingCard: chinaPersonalCopingCardSchema,
    nonMedicalDisclaimer: z.string().min(1).max(280),
  })
  .strict();

export type ChinaMonthlyReportContent = z.infer<
  typeof chinaMonthlyReportContentSchema
>;

/**
 * Strict zero-PII provider input for 30-day report generation.
 * Never carries raw journal notes, uid, email, cookies, tokens, or DB paths.
 */
export const chinaMonthlyReportProviderInputSchema = z
  .object({
    locale: z.enum(supportedLocales),
    statistics: chinaMonthlyReportStatisticsSchema,
    system: z
      .object({
        contractVersion: z.literal("1"),
        task: z.literal("monthly_30_day_report"),
        nonMedicalBoundary: z.literal(true),
        aggregatedStatisticsOnly: z.literal(true),
      })
      .strict(),
  })
  .strict();

export type ChinaMonthlyReportProviderInput = z.infer<
  typeof chinaMonthlyReportProviderInputSchema
>;

export const chinaMonthlyReportRequestSchema = z
  .object({
    periodEnd: chinaLocalDateSchema.optional(),
  })
  .strict();

export type ChinaMonthlyReportRequest = z.infer<
  typeof chinaMonthlyReportRequestSchema
>;

export const chinaMonthlyReportRecordSchema = z
  .object({
    id: chinaResourceIdSchema,
    periodStart: chinaLocalDateSchema,
    periodEnd: chinaLocalDateSchema,
    timeZone: z.string().min(1).max(100),
    status: z.enum(CHINA_MONTHLY_REPORT_STATUSES),
    entryDayCount: z.number().int().min(0).max(CHINA_REPORT_WINDOW_DAYS),
    entryCount: z.number().int().min(0),
    statistics: chinaMonthlyReportStatisticsSchema,
    content: chinaMonthlyReportContentSchema.nullable(),
    sourceType: z.enum(CHINA_MONTHLY_REPORT_SOURCE_TYPES),
    safetyLabel: z.enum(CHINA_MONTHLY_REPORT_SAFETY_LABELS),
    metadata: chinaReportMetadataSchema,
    schemaVersion: z.literal(CHINA_REPORT_SCHEMA_VERSION),
    generatedAt: chinaTimestampTextSchema.nullable(),
    createdAt: chinaTimestampTextSchema,
    updatedAt: chinaTimestampTextSchema,
  })
  .strict()
  .refine(
    (value) =>
      diffLocalDays(value.periodStart, value.periodEnd) ===
      CHINA_REPORT_WINDOW_DAYS - 1,
    {
      message: "periodEnd must be 29 days after periodStart (30 local days)",
      path: ["periodEnd"],
    },
  )
  .refine((value) => (value.status === "ready") === (value.content !== null), {
    message: "content must be present if and only if status is ready",
    path: ["content"],
  })
  .refine(
    (value) =>
      value.status !== "ready" ||
      value.entryDayCount >= CHINA_REPORT_MIN_ENTRY_DAYS,
    {
      message: "ready report requires at least 14 recorded days",
      path: ["entryDayCount"],
    },
  )
  .refine(
    (value) =>
      value.status !== "insufficient_data" ||
      value.entryDayCount < CHINA_REPORT_MIN_ENTRY_DAYS,
    {
      message: "insufficient_data status requires fewer than 14 recorded days",
      path: ["entryDayCount"],
    },
  )
  .refine(
    (value) =>
      (value.status === "ready" || value.status === "insufficient_data") ===
      (value.generatedAt !== null),
    {
      message:
        "generatedAt must be set for ready/insufficient_data and null otherwise",
      path: ["generatedAt"],
    },
  );

export type ChinaMonthlyReportRecord = z.infer<
  typeof chinaMonthlyReportRecordSchema
>;

export function canTransitionMonthlyReportStatus(
  from: ChinaMonthlyReportStatus,
  to: ChinaMonthlyReportStatus,
): boolean {
  return (
    from === "pending" &&
    (to === "ready" || to === "insufficient_data" || to === "failed")
  );
}

export function buildMonthlyReportPeriodKey(
  periodStart: string,
  periodEnd: string,
): string {
  const start = chinaLocalDateSchema.parse(periodStart);
  const end = chinaLocalDateSchema.parse(periodEnd);
  if (diffLocalDays(start, end) !== CHINA_REPORT_WINDOW_DAYS - 1) {
    throw new Error("INVALID_MONTHLY_REPORT_PERIOD");
  }
  return `${start}_${end}`;
}

// Export coverage schema (aligned with china-export-schema.ts zero-PII whitelist).
export const chinaExportMonthlyReportSchema = chinaMonthlyReportRecordSchema;
export type ChinaExportMonthlyReport = ChinaMonthlyReportRecord;
