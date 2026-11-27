import "server-only";
import { z } from "zod";

import { supportedLocales } from "@/i18n/config";
import { feedbackResultSchema } from "@/lib/validation/ai-feedback";
import {
  CHINA_P2B_EXPORT_LIMITS,
  chinaExportActionPlanSchema,
  chinaExportLongTermInsightSchema,
  chinaExportPlanActionSchema,
  chinaExportPlanSuggestionSchema,
  type ChinaActionPlanRecord,
  type ChinaLongTermInsightRecord,
  type ChinaPlanActionRecord,
  type ChinaPlanSuggestionRecord,
} from "@/lib/validation/china-long-term-plans";
import {
  CHINA_P2C_EXPORT_LIMITS,
  chinaExportMonthlyReportSchema,
  type ChinaMonthlyReportRecord,
} from "@/lib/validation/china-reports-billing";
import { MAX_SUGGESTION_INDEX } from "@/lib/validation/feedback-outcome-safety";
import { createJournalEntryInputSchema } from "@/lib/validation/journal";
import {
  localDateSchema,
  preciseInstantSchema,
  timeZoneSchema,
  type PreciseInstant,
} from "@/server/data/contracts/shared";

export const CHINA_EXPORT_SCHEMA_VERSION = 1 as const;
export const CHINA_EXPORT_FORMAT = "json" as const;
export const CHINA_EXPORT_REGION = "china_mainland" as const;

export const CHINA_EXPORT_LIMITS = {
  maxProductConsents: 100,
  maxAiConsents: 100,
  maxJournalEntries: 20_000,
  maxFeedbackEntries: 20_000,
  maxSuggestionOutcomes: 20_000,
  maxActionPlans: CHINA_P2B_EXPORT_LIMITS.maxActionPlans,
  maxPlanActionsPerPlan: CHINA_P2B_EXPORT_LIMITS.maxPlanActionsPerPlan,
  maxPlanSuggestions: CHINA_P2B_EXPORT_LIMITS.maxPlanSuggestions,
  maxLongTermInsights: CHINA_P2B_EXPORT_LIMITS.maxLongTermInsights,
  maxMonthlyReports: CHINA_P2C_EXPORT_LIMITS.maxMonthlyReports,
  maxPayloadBytes: 32 * 1024 * 1024,
  defaultRecentAuthWindowSeconds: 300,
  maxRequestBodyBytes: 2048,
  requestBodyTimeoutMs: 5000,
  maxFilenameLength: 96,
  maxMetadataValueLength: 120,
} as const;

export const CHINA_EXPORT_METADATA_ALLOWED_KEYS = [
  "sourceType",
  "modelVersion",
  "promptVersion",
  "safetyPolicyVersion",
] as const;

export const CHINA_EXPORT_FORBIDDEN_FIELD_NAMES = [
  "appUserId",
  "app_user_id",
  "uid",
  "ownerId",
  "owner_id",
  "subjectUid",
  "subject_uid",
  "providerSubject",
  "provider_subject",
  "email",
  "password",
  "passwordHash",
  "password_hash",
  "sessionId",
  "session_id",
  "sessionHandle",
  "session_handle",
  "cookie",
  "token",
  "apiKey",
  "api_key",
  "secret",
  "prompt",
  "rawPrompt",
  "raw_prompt",
  "rawOutput",
  "raw_output",
  "rawResponse",
  "raw_response",
  "providerError",
  "provider_error",
  "operationId",
  "operation_id",
  "ip",
  "ipAddress",
  "ip_address",
  "csrfToken",
  "csrf_token",
  "safetyEvents",
  "safety_events",
] as const;

const normalizedForbiddenKeys = new Set(
  CHINA_EXPORT_FORBIDDEN_FIELD_NAMES.map((name) =>
    name.replaceAll("_", "").toLowerCase(),
  ),
);

export type ChinaExportSchemaErrorCode =
  | "EXPORT_LIMIT_EXCEEDED"
  | "EXPORT_PAYLOAD_TOO_LARGE"
  | "FORBIDDEN_EXPORT_FIELD"
  | "INVALID_EXPORT_DATA";

export class ChinaExportSchemaError extends Error {
  constructor(readonly code: ChinaExportSchemaErrorCode) {
    super(code);
    this.name = "ChinaExportSchemaError";
  }
}

const utcIsoTimestampPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3}|\d{9})Z$/;

function isValidUtcIsoTimestamp(value: string): boolean {
  const match = utcIsoTimestampPattern.exec(value);
  if (!match) {
    return false;
  }

  const [, year, month, day, hour, minute, second, fraction] = match;
  const numericYear = Number(year);
  const numericMonth = Number(month);
  const numericDay = Number(day);
  const numericHour = Number(hour);
  const numericMinute = Number(minute);
  const numericSecond = Number(second);
  const numericMillisecond = Number(fraction.slice(0, 3));

  const utcTime = Date.UTC(
    numericYear,
    numericMonth - 1,
    numericDay,
    numericHour,
    numericMinute,
    numericSecond,
    numericMillisecond,
  );
  const utcDate = new Date(utcTime);

  return (
    utcDate.getUTCFullYear() === numericYear &&
    utcDate.getUTCMonth() === numericMonth - 1 &&
    utcDate.getUTCDate() === numericDay &&
    utcDate.getUTCHours() === numericHour &&
    utcDate.getUTCMinutes() === numericMinute &&
    utcDate.getUTCSeconds() === numericSecond &&
    utcDate.getUTCMilliseconds() === numericMillisecond
  );
}

export const exportIsoTimestampSchema = z
  .string()
  .min(24)
  .max(30)
  .refine(isValidUtcIsoTimestamp);

export function formatExportInstantIso(value: PreciseInstant): string {
  const instant = preciseInstantSchema.parse(value);
  const base = new Date(instant.seconds * 1000).toISOString().slice(0, 19);
  const digits = String(instant.nanoseconds).padStart(9, "0");
  return `${base}.${instant.nanoseconds % 1_000_000 === 0 ? digits.slice(0, 3) : digits}Z`;
}

const safeMetadataValueSchema = z
  .string()
  .trim()
  .min(1)
  .max(CHINA_EXPORT_LIMITS.maxMetadataValueLength)
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value));

export const chinaExportRequestSchema = z
  .object({
    format: z.literal(CHINA_EXPORT_FORMAT).default(CHINA_EXPORT_FORMAT),
  })
  .strict();

export type ChinaExportRequest = z.infer<typeof chinaExportRequestSchema>;

export const chinaExportAccountSchema = z
  .object({
    status: z.enum(["active", "deletion_requested"]),
    locale: z.enum(supportedLocales),
    timeZone: timeZoneSchema,
    displayName: z.string().max(120).nullable(),
    safetyRegion: z.string().max(64).nullable(),
    adultConfirmedAt: exportIsoTimestampSchema.nullable(),
    createdAt: exportIsoTimestampSchema.nullable(),
    updatedAt: exportIsoTimestampSchema.nullable(),
  })
  .strict();

export type ChinaExportAccount = z.infer<typeof chinaExportAccountSchema>;

export const chinaExportProductConsentSchema = z
  .object({
    consentId: z.string().min(1).max(128),
    privacyAccepted: z.boolean(),
    privacyVersion: z.string().min(1).max(64),
    productBoundaryAccepted: z.boolean(),
    productBoundaryVersion: z.string().min(1).max(64),
    locale: z.enum(supportedLocales),
    acceptedAt: exportIsoTimestampSchema,
  })
  .strict();

export type ChinaExportProductConsent = z.infer<
  typeof chinaExportProductConsentSchema
>;

export const chinaExportAiConsentSchema = z
  .object({
    consentId: z.string().min(1).max(128),
    accepted: z.boolean(),
    aiProcessingVersion: z.string().min(1).max(64),
    locale: z.enum(supportedLocales),
    decidedAt: exportIsoTimestampSchema,
  })
  .strict();

export type ChinaExportAiConsent = z.infer<typeof chinaExportAiConsentSchema>;

export const chinaExportJournalEntrySchema = z
  .object({
    id: z.string().min(1).max(128),
    occurredAt: exportIsoTimestampSchema,
    localDate: localDateSchema,
    timeZone: timeZoneSchema,
    mood: createJournalEntryInputSchema.shape.mood,
    stress: createJournalEntryInputSchema.shape.stress,
    energy: createJournalEntryInputSchema.shape.energy,
    sleepHours: createJournalEntryInputSchema.shape.sleepHours,
    sleepQuality: createJournalEntryInputSchema.shape.sleepQuality,
    eventTags: createJournalEntryInputSchema.shape.eventTags,
    note: createJournalEntryInputSchema.shape.note,
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    createdAt: exportIsoTimestampSchema,
    updatedAt: exportIsoTimestampSchema,
  })
  .strict();

export type ChinaExportJournalEntry = z.infer<
  typeof chinaExportJournalEntrySchema
>;

export const chinaExportFeedbackMetadataSchema = z
  .object({
    sourceType: safeMetadataValueSchema.optional(),
    modelVersion: safeMetadataValueSchema.optional(),
    promptVersion: safeMetadataValueSchema.optional(),
    safetyPolicyVersion: safeMetadataValueSchema.optional(),
  })
  .strict();

export type ChinaExportFeedbackMetadata = z.infer<
  typeof chinaExportFeedbackMetadataSchema
>;

export const chinaExportFeedbackEntrySchema = z
  .object({
    entryId: z.string().min(1).max(128),
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    result: feedbackResultSchema,
    metadata: chinaExportFeedbackMetadataSchema,
    generatedAt: exportIsoTimestampSchema,
  })
  .strict();

export type ChinaExportFeedbackEntry = z.infer<
  typeof chinaExportFeedbackEntrySchema
>;

export const chinaExportSuggestionOutcomeSchema = z
  .object({
    entryId: z.string().min(1).max(128),
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    suggestionIndex: z.literal(MAX_SUGGESTION_INDEX),
    attempted: z.boolean(),
    helpfulnessRating: z.number().int().min(1).max(5).nullable(),
    createdAt: exportIsoTimestampSchema,
    updatedAt: exportIsoTimestampSchema,
  })
  .strict()
  .refine((value) => value.attempted || value.helpfulnessRating === null, {
    message: "helpfulnessRating must be null when attempted is false",
    path: ["helpfulnessRating"],
  });

export type ChinaExportSuggestionOutcome = z.infer<
  typeof chinaExportSuggestionOutcomeSchema
>;

export {
  chinaExportActionPlanSchema,
  chinaExportLongTermInsightSchema,
  chinaExportMonthlyReportSchema,
  chinaExportPlanActionSchema,
  chinaExportPlanSuggestionSchema,
};

export type ChinaExportPlanAction = ChinaPlanActionRecord;
export type ChinaExportActionPlan = ChinaActionPlanRecord;
export type ChinaExportPlanSuggestion = ChinaPlanSuggestionRecord;
export type ChinaExportLongTermInsight = ChinaLongTermInsightRecord;
export type ChinaExportMonthlyReport = ChinaMonthlyReportRecord;

export const chinaAccountExportDocumentSchema = z
  .object({
    schemaVersion: z.literal(CHINA_EXPORT_SCHEMA_VERSION),
    format: z.literal(CHINA_EXPORT_FORMAT),
    region: z.literal(CHINA_EXPORT_REGION),
    exportedAt: exportIsoTimestampSchema,
    account: chinaExportAccountSchema,
    consents: z
      .object({
        product: z
          .array(chinaExportProductConsentSchema)
          .max(CHINA_EXPORT_LIMITS.maxProductConsents),
        aiProcessing: z
          .array(chinaExportAiConsentSchema)
          .max(CHINA_EXPORT_LIMITS.maxAiConsents),
      })
      .strict(),
    journalEntries: z
      .array(chinaExportJournalEntrySchema)
      .max(CHINA_EXPORT_LIMITS.maxJournalEntries),
    entryFeedback: z
      .array(chinaExportFeedbackEntrySchema)
      .max(CHINA_EXPORT_LIMITS.maxFeedbackEntries),
    suggestionOutcomes: z
      .array(chinaExportSuggestionOutcomeSchema)
      .max(CHINA_EXPORT_LIMITS.maxSuggestionOutcomes),
    actionPlans: z
      .array(chinaExportActionPlanSchema)
      .max(CHINA_EXPORT_LIMITS.maxActionPlans),
    planSuggestions: z
      .array(chinaExportPlanSuggestionSchema)
      .max(CHINA_EXPORT_LIMITS.maxPlanSuggestions),
    longTermInsights: z
      .array(chinaExportLongTermInsightSchema)
      .max(CHINA_EXPORT_LIMITS.maxLongTermInsights),
    monthlyReports: z
      .array(chinaExportMonthlyReportSchema)
      .max(CHINA_EXPORT_LIMITS.maxMonthlyReports),
  })
  .strict();

export type ChinaAccountExportDocument = z.infer<
  typeof chinaAccountExportDocumentSchema
>;

export function sanitizeChinaExportFeedbackMetadata(
  raw: Record<string, unknown> | null | undefined,
): ChinaExportFeedbackMetadata {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const projected: Record<string, string> = {};
  for (const key of CHINA_EXPORT_METADATA_ALLOWED_KEYS) {
    const candidate = raw[key];
    if (typeof candidate !== "string") {
      continue;
    }
    const parsed = safeMetadataValueSchema.safeParse(candidate);
    if (parsed.success) {
      projected[key] = parsed.data;
    }
  }

  return chinaExportFeedbackMetadataSchema.parse(projected);
}

export function assertNoForbiddenExportKeys(value: unknown): void {
  const stack: unknown[] = [value];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || typeof current !== "object") {
      continue;
    }

    if (Array.isArray(current)) {
      for (const item of current) {
        stack.push(item);
      }
      continue;
    }

    for (const [key, nested] of Object.entries(current)) {
      const normalized = key.replaceAll("_", "").toLowerCase();
      if (normalizedForbiddenKeys.has(normalized)) {
        throw new ChinaExportSchemaError("FORBIDDEN_EXPORT_FIELD");
      }
      stack.push(nested);
    }
  }
}

export function serializeChinaExportDocument(
  candidate: unknown,
  maxPayloadBytes = CHINA_EXPORT_LIMITS.maxPayloadBytes,
): {
  readonly document: ChinaAccountExportDocument;
  readonly json: string;
  readonly byteLength: number;
} {
  if (
    !Number.isInteger(maxPayloadBytes) ||
    maxPayloadBytes < 1 ||
    maxPayloadBytes > CHINA_EXPORT_LIMITS.maxPayloadBytes
  ) {
    throw new ChinaExportSchemaError("INVALID_EXPORT_DATA");
  }

  const parsed = chinaAccountExportDocumentSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new ChinaExportSchemaError("INVALID_EXPORT_DATA");
  }

  assertNoForbiddenExportKeys(parsed.data);

  const json = JSON.stringify(parsed.data, null, 2);
  const byteLength = Buffer.byteLength(json, "utf8");
  if (byteLength > maxPayloadBytes) {
    throw new ChinaExportSchemaError("EXPORT_PAYLOAD_TOO_LARGE");
  }

  return {
    document: parsed.data,
    json,
    byteLength,
  };
}

export function buildChinaExportFilename(exportedAtIso: string): string {
  const parsed = exportIsoTimestampSchema.safeParse(exportedAtIso);
  if (!parsed.success) {
    throw new ChinaExportSchemaError("INVALID_EXPORT_DATA");
  }

  const compactTimestamp = parsed.data.slice(0, 19).replaceAll(":", "-");
  const filename = `mindtrace-cn-export-${compactTimestamp}Z.json`;
  if (
    filename.length > CHINA_EXPORT_LIMITS.maxFilenameLength ||
    !/^[a-zA-Z0-9-]+\.json$/.test(filename)
  ) {
    throw new ChinaExportSchemaError("INVALID_EXPORT_DATA");
  }

  return filename;
}
