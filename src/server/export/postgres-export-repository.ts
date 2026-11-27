import "server-only";
import { z } from "zod";

import { feedbackResultSchema } from "@/lib/validation/ai-feedback";
import {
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
  chinaExportMonthlyReportSchema,
  type ChinaMonthlyReportRecord,
} from "@/lib/validation/china-reports-billing";
import { MAX_SUGGESTION_INDEX } from "@/lib/validation/feedback-outcome-safety";
import {
  accountDataSchema,
  aiProcessingConsentDataSchema,
  productConsentDataSchema,
  type AccountData,
  type AiProcessingConsentData,
  type ProductConsentData,
} from "@/server/data/contracts/account";
import type { JournalRecord } from "@/server/data/contracts/journal";
import {
  userScopeSchema,
  type PreciseInstant,
  type UserScope,
} from "@/server/data/contracts/shared";
import {
  type DatabaseRow,
  type DriverClient,
  PostgresPool,
} from "@/server/data/postgres/connection";
import {
  classifyDatabaseError,
  PostgresError,
  reportDatabaseFailure,
} from "@/server/data/postgres/errors";
import {
  journalColumns,
  mapJournalRow,
} from "@/server/data/postgres/journal-row";
import { parseRepositoryData } from "@/server/data/postgres/repository-data";
import {
  instantFromColumns,
  instantFromTimestamp,
} from "@/server/data/postgres/time";
import type { TransactionQuery } from "@/server/data/postgres/transaction";

import {
  CHINA_EXPORT_LIMITS,
  ChinaExportSchemaError,
  formatExportInstantIso,
  sanitizeChinaExportFeedbackMetadata,
} from "./china-export-schema";

export type ChinaExportFeedbackResult = z.infer<typeof feedbackResultSchema>;

export interface ChinaExportRawFeedbackRecord {
  readonly entryId: string;
  readonly revision: number;
  readonly result: ChinaExportFeedbackResult;
  readonly metadata: Record<string, unknown>;
  readonly generatedAt: PreciseInstant;
}

export interface ChinaExportRawSuggestionOutcomeRecord {
  readonly entryId: string;
  readonly revision: number;
  readonly suggestionIndex: typeof MAX_SUGGESTION_INDEX;
  readonly attempted: boolean;
  readonly helpfulnessRating: number | null;
  readonly createdAt: PreciseInstant;
  readonly updatedAt: PreciseInstant;
}

export interface ChinaExportSnapshot {
  readonly account: AccountData;
  readonly productConsents: readonly ProductConsentData[];
  readonly aiConsents: readonly AiProcessingConsentData[];
  readonly journalEntries: readonly JournalRecord[];
  readonly feedbackEntries: readonly ChinaExportRawFeedbackRecord[];
  readonly suggestionOutcomes?: readonly ChinaExportRawSuggestionOutcomeRecord[];
  readonly actionPlans?: readonly ChinaActionPlanRecord[];
  readonly planSuggestions?: readonly ChinaPlanSuggestionRecord[];
  readonly longTermInsights?: readonly ChinaLongTermInsightRecord[];
  readonly monthlyReports?: readonly ChinaMonthlyReportRecord[];
}

export interface ChinaExportRepository {
  readExportSnapshot(
    scope: UserScope,
    signal?: AbortSignal,
  ): Promise<ChinaExportSnapshot | null>;
}

export interface ChinaExportRepositoryLimits {
  readonly maxProductConsents?: number;
  readonly maxAiConsents?: number;
  readonly maxJournalEntries?: number;
  readonly maxFeedbackEntries?: number;
  readonly maxSuggestionOutcomes?: number;
  readonly maxActionPlans?: number;
  readonly maxPlanActionsPerPlan?: number;
  readonly maxPlanSuggestions?: number;
  readonly maxLongTermInsights?: number;
  readonly maxMonthlyReports?: number;
}

const positiveRevisionSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform((value) => Number(value))
  .refine((value) => Number.isSafeInteger(value));

const feedbackEntryIdSchema = z.string().min(1).max(128);
const suggestionIndexSchema = z.literal(MAX_SUGGESTION_INDEX);
const suggestionAttemptedSchema = z.boolean();
const suggestionHelpfulnessRatingSchema = z
  .number()
  .int()
  .min(1)
  .max(5)
  .nullable();

const exportRepositoryLimitsSchema = z
  .object({
    maxProductConsents: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxProductConsents)
      .default(CHINA_EXPORT_LIMITS.maxProductConsents),
    maxAiConsents: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxAiConsents)
      .default(CHINA_EXPORT_LIMITS.maxAiConsents),
    maxJournalEntries: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxJournalEntries)
      .default(CHINA_EXPORT_LIMITS.maxJournalEntries),
    maxFeedbackEntries: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxFeedbackEntries)
      .default(CHINA_EXPORT_LIMITS.maxFeedbackEntries),
    maxSuggestionOutcomes: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxSuggestionOutcomes)
      .default(CHINA_EXPORT_LIMITS.maxSuggestionOutcomes),
    maxActionPlans: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxActionPlans)
      .default(CHINA_EXPORT_LIMITS.maxActionPlans),
    maxPlanActionsPerPlan: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxPlanActionsPerPlan)
      .default(CHINA_EXPORT_LIMITS.maxPlanActionsPerPlan),
    maxPlanSuggestions: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxPlanSuggestions)
      .default(CHINA_EXPORT_LIMITS.maxPlanSuggestions),
    maxLongTermInsights: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxLongTermInsights)
      .default(CHINA_EXPORT_LIMITS.maxLongTermInsights),
    maxMonthlyReports: z
      .number()
      .int()
      .min(1)
      .max(CHINA_EXPORT_LIMITS.maxMonthlyReports)
      .default(CHINA_EXPORT_LIMITS.maxMonthlyReports),
  })
  .strict();

const roleCheckSql = `SELECT current_user = session_user
 AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
 AND pg_has_role(current_user, $1, 'USAGE')
 AND NOT pg_has_role(current_user, 'mindtrace_owner', 'MEMBER')
 AND NOT pg_has_role(current_user, $2, 'MEMBER')
 AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='mindtrace' AND c.relowner=r.oid) AS allowed
 FROM pg_roles r WHERE r.rolname=current_user`;

const accountColumns = `app_user_id,locale,time_zone,status,display_name,safety_region,
 adult_confirmed_at_seconds::text AS adult_confirmed_at_seconds,adult_confirmed_at_nanoseconds::integer AS adult_confirmed_at_nanoseconds,
 created_at_seconds::text AS created_at_seconds,created_at_nanoseconds::integer AS created_at_nanoseconds,
 updated_at_seconds::text AS updated_at_seconds,updated_at_nanoseconds::integer AS updated_at_nanoseconds`;

const productConsentColumns = `app_user_id,consent_id,privacy_accepted,privacy_version,product_boundary_accepted,product_boundary_version,locale,
 accepted_at_seconds::text AS accepted_at_seconds,accepted_at_nanoseconds::integer AS accepted_at_nanoseconds`;

const aiConsentColumns = `app_user_id,consent_id,accepted,ai_processing_version,locale,
 decided_at_seconds::text AS decided_at_seconds,decided_at_nanoseconds::integer AS decided_at_nanoseconds`;

const journalOrder = `occurred_at_seconds DESC,occurred_at_nanoseconds DESC,created_at_seconds DESC,created_at_nanoseconds DESC,entry_id COLLATE "C" DESC`;

const feedbackColumns = `app_user_id,entry_id,revision::text AS revision,state,result,metadata,
 to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at`;

const suggestionOutcomeColumns = `app_user_id,entry_id,revision::text AS revision,suggestion_index::integer AS suggestion_index,attempted,helpfulness_rating::integer AS helpfulness_rating,
 to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
 to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;

const actionPlanColumns = `app_user_id,plan_id,title,description,status,source_type,source_suggestion_id,
 to_char(start_date, 'YYYY-MM-DD') AS start_date,
 to_char(target_date, 'YYYY-MM-DD') AS target_date,
 check_in_frequency,linked_tags,schema_version::integer AS schema_version,
 to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
 to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;

const planActionColumns = `app_user_id,plan_id,action_id,title,description,status,
 to_char(due_date, 'YYYY-MM-DD') AS due_date,
 to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at,
 schema_version::integer AS schema_version,
 to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
 to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;

const planSuggestionColumns = `app_user_id,suggestion_id,summary_window::integer AS summary_window,
 to_char(start_date, 'YYYY-MM-DD') AS start_date,
 to_char(end_date, 'YYYY-MM-DD') AS end_date,
 status,safety_label,title,description,rationale,linked_tags,suggested_actions,
 accepted_plan_id,metadata,schema_version::integer AS schema_version,
 to_char(generated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at,
 to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;

const longTermInsightColumns = `app_user_id,insight_id,summary_window::integer AS summary_window,
 to_char(start_date, 'YYYY-MM-DD') AS start_date,
 to_char(end_date, 'YYYY-MM-DD') AS end_date,
 status,safety_label,title,overview,patterns,strengths,watch_points,
 gentle_suggestions,plan_suggestion_refs,source_summary_snapshot,metadata,
 schema_version::integer AS schema_version,
 to_char(generated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at,
 to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;

const monthlyReportColumns = `app_user_id,report_id,
 to_char(period_start, 'YYYY-MM-DD') AS period_start,
 to_char(period_end, 'YYYY-MM-DD') AS period_end,
 time_zone,status,entry_day_count::integer AS entry_day_count,entry_count::integer AS entry_count,
 statistics,content,source_type,safety_label,metadata,
 schema_version::integer AS schema_version,
 to_char(generated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at,
 to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
 to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;

function assertRowBelongsToScope(row: DatabaseRow, scope: UserScope): void {
  if (row.app_user_id !== scope.appUserId) {
    throw new PostgresError("permission");
  }
}

function mapAccountRow(row: DatabaseRow, scope: UserScope): AccountData {
  assertRowBelongsToScope(row, scope);
  const adultAbsent =
    row.adult_confirmed_at_seconds === null &&
    row.adult_confirmed_at_nanoseconds === null;
  return parseRepositoryData(accountDataSchema, {
    locale: row.locale,
    timeZone: row.time_zone,
    status: row.status,
    displayName: row.display_name,
    safetyRegion: row.safety_region,
    ...(adultAbsent
      ? {}
      : {
          adultConfirmedAt: instantFromColumns(
            row.adult_confirmed_at_seconds,
            row.adult_confirmed_at_nanoseconds,
          ),
        }),
    createdAt: instantFromColumns(
      row.created_at_seconds,
      row.created_at_nanoseconds,
    ),
    updatedAt: instantFromColumns(
      row.updated_at_seconds,
      row.updated_at_nanoseconds,
    ),
  });
}

function mapProductConsentRow(
  row: DatabaseRow,
  scope: UserScope,
): ProductConsentData {
  assertRowBelongsToScope(row, scope);
  return parseRepositoryData(productConsentDataSchema, {
    consentId: row.consent_id,
    privacyAccepted: row.privacy_accepted,
    privacyVersion: row.privacy_version,
    productBoundaryAccepted: row.product_boundary_accepted,
    productBoundaryVersion: row.product_boundary_version,
    locale: row.locale,
    acceptedAt: instantFromColumns(
      row.accepted_at_seconds,
      row.accepted_at_nanoseconds,
    ),
  });
}

function mapAiConsentRow(
  row: DatabaseRow,
  scope: UserScope,
): AiProcessingConsentData {
  assertRowBelongsToScope(row, scope);
  return parseRepositoryData(aiProcessingConsentDataSchema, {
    consentId: row.consent_id,
    accepted: row.accepted,
    aiProcessingVersion: row.ai_processing_version,
    locale: row.locale,
    decidedAt: instantFromColumns(
      row.decided_at_seconds,
      row.decided_at_nanoseconds,
    ),
  });
}

function mapFeedbackRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaExportRawFeedbackRecord {
  assertRowBelongsToScope(row, scope);
  if (row.state !== "succeeded") {
    throw new PostgresError("invalid_data");
  }
  const entryId = parseRepositoryData(feedbackEntryIdSchema, row.entry_id);
  const revision = parseRepositoryData(positiveRevisionSchema, row.revision);
  const result = parseRepositoryData(feedbackResultSchema, row.result);
  if (
    row.metadata !== null &&
    row.metadata !== undefined &&
    (typeof row.metadata !== "object" || Array.isArray(row.metadata))
  ) {
    throw new PostgresError("invalid_data");
  }
  const metadata = sanitizeChinaExportFeedbackMetadata(
    row.metadata as Record<string, unknown> | null | undefined,
  );
  const generatedAt = instantFromTimestamp(row.generated_at);

  return {
    entryId,
    revision,
    result,
    metadata,
    generatedAt,
  };
}

function mapSuggestionOutcomeRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaExportRawSuggestionOutcomeRecord {
  assertRowBelongsToScope(row, scope);
  const entryId = parseRepositoryData(feedbackEntryIdSchema, row.entry_id);
  const revision = parseRepositoryData(positiveRevisionSchema, row.revision);
  const suggestionIndex = parseRepositoryData(
    suggestionIndexSchema,
    row.suggestion_index,
  );
  const attempted = parseRepositoryData(
    suggestionAttemptedSchema,
    row.attempted,
  );
  const helpfulnessRating = parseRepositoryData(
    suggestionHelpfulnessRatingSchema,
    row.helpfulness_rating,
  );
  if (!attempted && helpfulnessRating !== null) {
    throw new PostgresError("invalid_data");
  }
  const createdAt = instantFromTimestamp(row.created_at);
  const updatedAt = instantFromTimestamp(row.updated_at);

  return {
    entryId,
    revision,
    suggestionIndex,
    attempted,
    helpfulnessRating,
    createdAt,
    updatedAt,
  };
}

function formatPgDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  throw new PostgresError("invalid_data");
}

function formatOptionalTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return formatExportInstantIso(instantFromTimestamp(value));
}

function mapPlanActionRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaPlanActionRecord {
  assertRowBelongsToScope(row, scope);
  return parseRepositoryData(chinaExportPlanActionSchema, {
    id: row.action_id,
    planId: row.plan_id,
    title: row.title,
    description: row.description,
    status: row.status,
    dueDate: formatPgDate(row.due_date),
    completedAt: formatOptionalTimestamp(row.completed_at),
    schemaVersion: Number(row.schema_version),
    createdAt: formatExportInstantIso(instantFromTimestamp(row.created_at)),
    updatedAt: formatExportInstantIso(instantFromTimestamp(row.updated_at)),
  });
}

function mapActionPlanRow(
  row: DatabaseRow,
  scope: UserScope,
  actions: readonly ChinaPlanActionRecord[],
): ChinaActionPlanRecord {
  assertRowBelongsToScope(row, scope);
  return parseRepositoryData(chinaExportActionPlanSchema, {
    id: row.plan_id,
    title: row.title,
    description: row.description,
    status: row.status,
    sourceType: row.source_type,
    sourceSuggestionId: row.source_suggestion_id ?? null,
    startDate: formatPgDate(row.start_date),
    targetDate: formatPgDate(row.target_date),
    checkInFrequency: row.check_in_frequency,
    linkedTags: row.linked_tags,
    actions: [...actions],
    schemaVersion: Number(row.schema_version),
    createdAt: formatExportInstantIso(instantFromTimestamp(row.created_at)),
    updatedAt: formatExportInstantIso(instantFromTimestamp(row.updated_at)),
  });
}

function mapPlanSuggestionRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaPlanSuggestionRecord {
  assertRowBelongsToScope(row, scope);
  if (
    row.metadata !== null &&
    row.metadata !== undefined &&
    (typeof row.metadata !== "object" || Array.isArray(row.metadata))
  ) {
    throw new PostgresError("invalid_data");
  }
  const metadata = sanitizeChinaExportFeedbackMetadata(
    row.metadata as Record<string, unknown> | null | undefined,
  );
  return parseRepositoryData(chinaExportPlanSuggestionSchema, {
    id: row.suggestion_id,
    summaryWindow: Number(row.summary_window),
    startDate: formatPgDate(row.start_date),
    endDate: formatPgDate(row.end_date),
    status: row.status,
    safetyLabel: row.safety_label,
    title: row.title,
    description: row.description,
    rationale: row.rationale,
    linkedTags: row.linked_tags,
    suggestedActions: row.suggested_actions,
    acceptedPlanId: row.accepted_plan_id ?? null,
    metadata,
    schemaVersion: Number(row.schema_version),
    generatedAt: formatExportInstantIso(instantFromTimestamp(row.generated_at)),
    updatedAt: formatExportInstantIso(instantFromTimestamp(row.updated_at)),
  });
}

function mapLongTermInsightRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaLongTermInsightRecord {
  assertRowBelongsToScope(row, scope);
  if (
    row.metadata !== null &&
    row.metadata !== undefined &&
    (typeof row.metadata !== "object" || Array.isArray(row.metadata))
  ) {
    throw new PostgresError("invalid_data");
  }
  const metadata = sanitizeChinaExportFeedbackMetadata(
    row.metadata as Record<string, unknown> | null | undefined,
  );
  return parseRepositoryData(chinaExportLongTermInsightSchema, {
    id: row.insight_id,
    summaryWindow: Number(row.summary_window),
    startDate: formatPgDate(row.start_date),
    endDate: formatPgDate(row.end_date),
    status: row.status,
    safetyLabel: row.safety_label,
    title: row.title,
    overview: row.overview,
    patterns: row.patterns,
    strengths: row.strengths,
    watchPoints: row.watch_points,
    gentleSuggestions: row.gentle_suggestions,
    planSuggestionRefs: row.plan_suggestion_refs,
    sourceSummarySnapshot: row.source_summary_snapshot,
    metadata,
    schemaVersion: Number(row.schema_version),
    generatedAt: formatExportInstantIso(instantFromTimestamp(row.generated_at)),
    updatedAt: formatExportInstantIso(instantFromTimestamp(row.updated_at)),
  });
}

function mapMonthlyReportRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaMonthlyReportRecord {
  assertRowBelongsToScope(row, scope);
  if (
    row.metadata !== null &&
    row.metadata !== undefined &&
    (typeof row.metadata !== "object" || Array.isArray(row.metadata))
  ) {
    throw new PostgresError("invalid_data");
  }
  const metadata = sanitizeChinaExportFeedbackMetadata(
    row.metadata as Record<string, unknown> | null | undefined,
  );
  return parseRepositoryData(chinaExportMonthlyReportSchema, {
    id: row.report_id,
    periodStart: formatPgDate(row.period_start),
    periodEnd: formatPgDate(row.period_end),
    timeZone: row.time_zone,
    status: row.status,
    entryDayCount: Number(row.entry_day_count),
    entryCount: Number(row.entry_count),
    statistics: row.statistics,
    content: row.content ?? null,
    sourceType: row.source_type,
    safetyLabel: row.safety_label,
    metadata,
    schemaVersion: Number(row.schema_version),
    generatedAt: formatOptionalTimestamp(row.generated_at),
    createdAt: formatExportInstantIso(instantFromTimestamp(row.created_at)),
    updatedAt: formatExportInstantIso(instantFromTimestamp(row.updated_at)),
  });
}

async function runReadOnlyUserTransaction<T>(
  pool: PostgresPool,
  scope: UserScope,
  operation: (transaction: TransactionQuery) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new PostgresError("cancelled");
  }

  let client: DriverClient | undefined;
  let released = false;
  let releaseFailed = false;
  let active = true;
  let begun = false;
  let committing = false;
  let pending = false;
  let queryFailure: PostgresError | undefined;
  let rejectStop!: (reason: PostgresError) => void;
  const stopped = new Promise<never>((_, reject) => {
    rejectStop = reject;
  });

  const release = (destroy: boolean) => {
    if (client && !released) {
      released = true;
      try {
        client.release(destroy);
      } catch {
        releaseFailed = true;
      }
    }
  };

  const stop = (category: "timeout" | "cancelled") => {
    active = false;
    release(true);
    rejectStop(new PostgresError(committing ? "outcome_unknown" : category));
  };

  const onAbort = () => stop("cancelled");
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    () => stop("timeout"),
    pool.config.transactionTimeoutMs,
  );
  const guarded = <R>(promise: Promise<R>) => Promise.race([promise, stopped]);

  try {
    const acquisition = pool.acquire().then((acquired) => {
      if (!active) {
        acquired.release(true);
        throw new PostgresError("cancelled");
      }
      client = acquired;
      return acquired;
    });
    const connection = await guarded(acquisition);

    await guarded(
      connection.query("BEGIN READ ONLY, ISOLATION LEVEL REPEATABLE READ"),
    );
    begun = true;

    const check = await guarded(
      connection.query(roleCheckSql, ["mindtrace_app", "mindtrace_identity"]),
    );
    if (check.rows.length !== 1 || check.rows[0].allowed !== true) {
      throw new PostgresError("permission");
    }

    await guarded(
      connection.query("SELECT mindtrace.set_local_user($1)", [
        scope.appUserId,
      ]),
    );

    const transaction: TransactionQuery = {
      query<Row extends DatabaseRow>(
        sql: string,
        parameters: readonly unknown[] = [],
      ) {
        const task = (async () => {
          if (!active || pending || queryFailure) {
            throw new PostgresError("transaction");
          }
          if (
            /^\s*(BEGIN|START|COMMIT|END|ROLLBACK|ABORT|SET|RESET|DISCARD|INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE)\b/i.test(
              sql,
            )
          ) {
            throw new PostgresError("transaction");
          }
          pending = true;
          try {
            const result = await guarded(
              connection.query(sql, [...parameters]),
            );
            return { rows: result.rows as Row[], rowCount: result.rowCount };
          } catch (error) {
            queryFailure = classifyDatabaseError(error);
            if (
              ["timeout", "connection", "transaction", "cancelled"].includes(
                queryFailure.category,
              )
            ) {
              release(true);
            }
            throw queryFailure;
          } finally {
            pending = false;
          }
        })();
        void task.catch(() => {});
        return task;
      },
    };

    const result = await guarded(
      Promise.resolve().then(() => operation(transaction)),
    );
    if (pending || queryFailure) {
      throw queryFailure ?? new PostgresError("transaction");
    }

    active = false;
    committing = true;
    await guarded(connection.query("COMMIT"));
    committing = false;
    begun = false;
    return result;
  } catch (error) {
    const isSchemaLimitError = error instanceof ChinaExportSchemaError;
    const safe = committing
      ? new PostgresError("outcome_unknown")
      : isSchemaLimitError
        ? error
        : classifyDatabaseError(error);
    active = false;
    if (client && !released) {
      if (begun && !pending && !committing) {
        try {
          await guarded(client.query("ROLLBACK"));
        } catch {
          release(true);
        }
      } else {
        release(true);
      }
      if (
        safe instanceof PostgresError &&
        [
          "timeout",
          "connection",
          "transaction",
          "cancelled",
          "outcome_unknown",
        ].includes(safe.category)
      ) {
        release(true);
      }
    }
    if (safe instanceof PostgresError) {
      reportDatabaseFailure(pool.logger, "transaction", safe);
    }
    throw safe;
  } finally {
    active = false;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    release(false);
    if (releaseFailed) {
      const safe = new PostgresError("connection");
      reportDatabaseFailure(pool.logger, "transaction", safe);
      throw safe;
    }
  }
}

export class PostgresExportRepository implements ChinaExportRepository {
  private readonly limits: Required<ChinaExportRepositoryLimits>;

  constructor(
    private readonly pool: PostgresPool,
    limits: ChinaExportRepositoryLimits = {},
  ) {
    if (pool.config.role !== "application") {
      throw new PostgresError("permission");
    }
    const parsedLimits = exportRepositoryLimitsSchema.safeParse(limits);
    if (!parsedLimits.success) {
      throw new PostgresError("invalid_data");
    }
    this.limits = parsedLimits.data;
  }

  readExportSnapshot(
    scope: UserScope,
    signal?: AbortSignal,
  ): Promise<ChinaExportSnapshot | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);

    return runReadOnlyUserTransaction(
      this.pool,
      owner,
      async (tx) => {
        const accountResult = await tx.query(
          `SELECT ${accountColumns} FROM mindtrace.accounts WHERE app_user_id=$1`,
          [owner.appUserId],
        );
        if (accountResult.rows.length > 1) {
          throw new PostgresError("invalid_data");
        }
        if (accountResult.rows.length === 0) {
          return null;
        }
        const account = mapAccountRow(accountResult.rows[0], owner);

        const productResult = await tx.query(
          `SELECT ${productConsentColumns} FROM mindtrace.product_consents WHERE app_user_id=$1 ORDER BY accepted_at_seconds ASC, accepted_at_nanoseconds ASC, consent_id COLLATE "C" ASC LIMIT $2`,
          [owner.appUserId, this.limits.maxProductConsents + 1],
        );
        if (productResult.rows.length > this.limits.maxProductConsents) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }
        const productConsents = productResult.rows.map((row) =>
          mapProductConsentRow(row, owner),
        );

        const aiResult = await tx.query(
          `SELECT ${aiConsentColumns} FROM mindtrace.ai_processing_consents WHERE app_user_id=$1 ORDER BY decided_at_seconds ASC, decided_at_nanoseconds ASC, consent_id COLLATE "C" ASC LIMIT $2`,
          [owner.appUserId, this.limits.maxAiConsents + 1],
        );
        if (aiResult.rows.length > this.limits.maxAiConsents) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }
        const aiConsents = aiResult.rows.map((row) =>
          mapAiConsentRow(row, owner),
        );

        const journalResult = await tx.query(
          `SELECT ${journalColumns} FROM mindtrace.journal_entries WHERE app_user_id=$1 ORDER BY ${journalOrder} LIMIT $2`,
          [owner.appUserId, this.limits.maxJournalEntries + 1],
        );
        if (journalResult.rows.length > this.limits.maxJournalEntries) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }
        const journalEntries = journalResult.rows.map((row) =>
          mapJournalRow(row, owner),
        );

        const feedbackResult = await tx.query(
          `SELECT ${feedbackColumns} FROM mindtrace_feedback.entries WHERE app_user_id=$1 AND state='succeeded' ORDER BY updated_at DESC, entry_id COLLATE "C" DESC, revision DESC LIMIT $2`,
          [owner.appUserId, this.limits.maxFeedbackEntries + 1],
        );
        if (feedbackResult.rows.length > this.limits.maxFeedbackEntries) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }
        const feedbackEntries = feedbackResult.rows.map((row) =>
          mapFeedbackRow(row, owner),
        );

        const suggestionOutcomeResult = await tx.query(
          `SELECT ${suggestionOutcomeColumns} FROM mindtrace_feedback.suggestion_outcomes WHERE app_user_id=$1 ORDER BY updated_at DESC, entry_id COLLATE "C" DESC, revision DESC, suggestion_index ASC LIMIT $2`,
          [owner.appUserId, this.limits.maxSuggestionOutcomes + 1],
        );
        if (
          suggestionOutcomeResult.rows.length >
          this.limits.maxSuggestionOutcomes
        ) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }
        const suggestionOutcomes = suggestionOutcomeResult.rows.map((row) =>
          mapSuggestionOutcomeRow(row, owner),
        );

        const actionPlansResult = await tx.query(
          `SELECT ${actionPlanColumns} FROM mindtrace.action_plans WHERE app_user_id=$1 ORDER BY updated_at DESC, plan_id COLLATE "C" DESC LIMIT $2`,
          [owner.appUserId, this.limits.maxActionPlans + 1],
        );
        if (actionPlansResult.rows.length > this.limits.maxActionPlans) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }

        const actionsByPlan = new Map<string, ChinaPlanActionRecord[]>();
        if (actionPlansResult.rows.length > 0) {
          const planIds = actionPlansResult.rows.map((row) => {
            assertRowBelongsToScope(row, owner);
            return parseRepositoryData(feedbackEntryIdSchema, row.plan_id);
          });
          const maxTotalActions =
            this.limits.maxActionPlans * this.limits.maxPlanActionsPerPlan;
          const planActionsResult = await tx.query(
            `SELECT ${planActionColumns} FROM mindtrace.plan_actions WHERE app_user_id=$1 AND plan_id = ANY($2::text[]) ORDER BY created_at ASC, action_id COLLATE "C" ASC LIMIT $3`,
            [owner.appUserId, planIds, maxTotalActions + 1],
          );
          if (planActionsResult.rows.length > maxTotalActions) {
            throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
          }
          for (const row of planActionsResult.rows) {
            const action = mapPlanActionRow(row, owner);
            const list = actionsByPlan.get(action.planId) ?? [];
            if (list.length >= this.limits.maxPlanActionsPerPlan) {
              throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
            }
            list.push(action);
            actionsByPlan.set(action.planId, list);
          }
        }
        const actionPlans = actionPlansResult.rows.map((row) =>
          mapActionPlanRow(
            row,
            owner,
            actionsByPlan.get(String(row.plan_id)) ?? [],
          ),
        );

        const planSuggestionsResult = await tx.query(
          `SELECT ${planSuggestionColumns} FROM mindtrace.plan_suggestions WHERE app_user_id=$1 ORDER BY generated_at DESC, suggestion_id COLLATE "C" DESC LIMIT $2`,
          [owner.appUserId, this.limits.maxPlanSuggestions + 1],
        );
        if (
          planSuggestionsResult.rows.length > this.limits.maxPlanSuggestions
        ) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }
        const planSuggestions = planSuggestionsResult.rows.map((row) =>
          mapPlanSuggestionRow(row, owner),
        );

        const longTermInsightsResult = await tx.query(
          `SELECT ${longTermInsightColumns} FROM mindtrace.long_term_insights WHERE app_user_id=$1 ORDER BY generated_at DESC, insight_id COLLATE "C" DESC LIMIT $2`,
          [owner.appUserId, this.limits.maxLongTermInsights + 1],
        );
        if (
          longTermInsightsResult.rows.length > this.limits.maxLongTermInsights
        ) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }
        const longTermInsights = longTermInsightsResult.rows.map((row) =>
          mapLongTermInsightRow(row, owner),
        );

        const monthlyReportsResult = await tx.query(
          `SELECT ${monthlyReportColumns} FROM mindtrace.monthly_reports WHERE app_user_id=$1 ORDER BY period_end DESC, report_id COLLATE "C" DESC LIMIT $2`,
          [owner.appUserId, this.limits.maxMonthlyReports + 1],
        );
        if (monthlyReportsResult.rows.length > this.limits.maxMonthlyReports) {
          throw new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED");
        }
        const monthlyReports = monthlyReportsResult.rows.map((row) =>
          mapMonthlyReportRow(row, owner),
        );

        return {
          account,
          productConsents,
          aiConsents,
          journalEntries,
          feedbackEntries,
          suggestionOutcomes,
          actionPlans,
          planSuggestions,
          longTermInsights,
          monthlyReports,
        };
      },
      signal,
    );
  }
}
