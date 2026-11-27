import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  canTransitionMonthlyReportStatus,
  CHINA_MONTHLY_REPORT_SAFETY_LABELS,
  CHINA_MONTHLY_REPORT_SOURCE_TYPES,
  CHINA_MONTHLY_REPORT_STATUSES,
  CHINA_P2C_EXPORT_LIMITS,
  chinaFeatureFlagKeySchema,
  chinaFeatureFlagRecordSchema,
  chinaMonthlyReportContentSchema,
  chinaMonthlyReportRecordSchema,
  chinaMonthlyReportStatisticsSchema,
  chinaReportMetadataSchema,
  chinaUserEntitlementsSchema,
  type ChinaFeatureFlagRecord,
  type ChinaMonthlyReportContent,
  type ChinaMonthlyReportRecord,
  type ChinaMonthlyReportSafetyLabel,
  type ChinaMonthlyReportSourceType,
  type ChinaMonthlyReportStatistics,
  type ChinaMonthlyReportStatus,
  type ChinaReportMetadata,
  type ChinaUserEntitlements,
} from "@/lib/validation/china-reports-billing";
import {
  localDateSchema,
  userScopeSchema,
  type UserScope,
} from "../contracts/shared";
import { PostgresPool, type DatabaseRow } from "./connection";
import { PostgresError } from "./errors";
import { parseRepositoryData } from "./repository-data";
import { createUserTransactions } from "./transaction";

const resourceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

const listLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(CHINA_P2C_EXPORT_LIMITS.maxMonthlyReports);

const createMonthlyReportInputSchema = z
  .object({
    periodStart: localDateSchema,
    periodEnd: localDateSchema,
    timeZone: z.string().min(1).max(100),
    status: z.enum(CHINA_MONTHLY_REPORT_STATUSES),
    entryDayCount: z.number().int().min(0).max(30),
    entryCount: z.number().int().min(0),
    statistics: chinaMonthlyReportStatisticsSchema,
    content: chinaMonthlyReportContentSchema.nullable(),
    sourceType: z.enum(CHINA_MONTHLY_REPORT_SOURCE_TYPES),
    safetyLabel: z.enum(CHINA_MONTHLY_REPORT_SAFETY_LABELS),
    metadata: chinaReportMetadataSchema.default({}),
  })
  .strict();

export type CreateMonthlyReportInput = {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly timeZone: string;
  readonly status: ChinaMonthlyReportStatus;
  readonly entryDayCount: number;
  readonly entryCount: number;
  readonly statistics: ChinaMonthlyReportStatistics;
  readonly content: ChinaMonthlyReportContent | null;
  readonly sourceType: ChinaMonthlyReportSourceType;
  readonly safetyLabel: ChinaMonthlyReportSafetyLabel;
  readonly metadata?: ChinaReportMetadata;
};

const completeMonthlyReportInputSchema = z
  .object({
    status: z.enum(["ready", "insufficient_data", "failed"]),
    entryDayCount: z.number().int().min(0).max(30),
    entryCount: z.number().int().min(0),
    statistics: chinaMonthlyReportStatisticsSchema,
    content: chinaMonthlyReportContentSchema.nullable(),
    sourceType: z.enum(CHINA_MONTHLY_REPORT_SOURCE_TYPES),
    safetyLabel: z.enum(CHINA_MONTHLY_REPORT_SAFETY_LABELS),
    metadata: chinaReportMetadataSchema.default({}),
  })
  .strict();

export type CompleteMonthlyReportInput = {
  readonly status: "ready" | "insufficient_data" | "failed";
  readonly entryDayCount: number;
  readonly entryCount: number;
  readonly statistics: ChinaMonthlyReportStatistics;
  readonly content: ChinaMonthlyReportContent | null;
  readonly sourceType: ChinaMonthlyReportSourceType;
  readonly safetyLabel: ChinaMonthlyReportSafetyLabel;
  readonly metadata?: ChinaReportMetadata;
};

const featureFlagColumns =
  "flag_key,enabled,rollout_percent,description,schema_version,created_at,updated_at";

const entitlementColumns =
  "app_user_id,provider,features,valid_until,reason,schema_version,created_at,updated_at";

const monthlyReportColumns =
  "app_user_id,report_id,period_start,period_end,time_zone,status,entry_day_count,entry_count,statistics,content,source_type,safety_label,metadata,schema_version,generated_at,created_at,updated_at";

function formatPgDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return value.length >= 10 ? value.slice(0, 10) : value;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  throw new PostgresError("invalid_data");
}

function formatPgTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  throw new PostgresError("invalid_data");
}

function mapFeatureFlagRow(row: DatabaseRow): ChinaFeatureFlagRecord {
  return parseRepositoryData(chinaFeatureFlagRecordSchema, {
    flagKey: row.flag_key,
    enabled: Boolean(row.enabled),
    rolloutPercent: Number(row.rollout_percent),
    description: row.description,
    schemaVersion: Number(row.schema_version),
    createdAt: formatPgTimestamp(row.created_at),
    updatedAt: formatPgTimestamp(row.updated_at),
  });
}

function mapEntitlementRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaUserEntitlements {
  if (row.app_user_id !== scope.appUserId) {
    throw new PostgresError("permission");
  }
  return parseRepositoryData(chinaUserEntitlementsSchema, {
    provider: row.provider,
    features: row.features,
    validUntil: formatPgTimestamp(row.valid_until),
    reason: row.reason,
    schemaVersion: Number(row.schema_version),
    createdAt: formatPgTimestamp(row.created_at),
    updatedAt: formatPgTimestamp(row.updated_at),
  });
}

function mapMonthlyReportRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaMonthlyReportRecord {
  if (row.app_user_id !== scope.appUserId) {
    throw new PostgresError("permission");
  }
  return parseRepositoryData(chinaMonthlyReportRecordSchema, {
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
    metadata: row.metadata ?? {},
    schemaVersion: Number(row.schema_version),
    generatedAt: formatPgTimestamp(row.generated_at),
    createdAt: formatPgTimestamp(row.created_at),
    updatedAt: formatPgTimestamp(row.updated_at),
  });
}

export class PostgresReportsBillingRepository {
  private readonly transactions;

  constructor(pool: PostgresPool) {
    this.transactions = createUserTransactions(pool);
  }

  /**
   * Reads a global feature flag under the least-privilege application role.
   * Returns null when absent (callers must treat absent as disabled / fail-closed).
   */
  async getFeatureFlag(
    scope: UserScope,
    flagKey: string,
  ): Promise<ChinaFeatureFlagRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const key = parseRepositoryData(chinaFeatureFlagKeySchema, flagKey);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${featureFlagColumns}
         FROM mindtrace.feature_flags
         WHERE flag_key = $1`,
        [key],
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapFeatureFlagRow(result.rows[0]);
    });
  }

  /**
   * Reads the verified user's billing/test entitlement record.
   * Returns null when no entitlement exists.
   */
  async getEntitlements(
    scope: UserScope,
  ): Promise<ChinaUserEntitlements | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${entitlementColumns}
         FROM mindtrace.entitlements
         WHERE app_user_id = $1`,
        [owner.appUserId],
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapEntitlementRow(result.rows[0], owner);
    });
  }

  async listMonthlyReports(
    scope: UserScope,
    limit = 24,
  ): Promise<ChinaMonthlyReportRecord[]> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const safeLimit = parseRepositoryData(listLimitSchema, limit);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${monthlyReportColumns}
         FROM mindtrace.monthly_reports
         WHERE app_user_id = $1
         ORDER BY period_end DESC, report_id COLLATE "C" DESC
         LIMIT $2`,
        [owner.appUserId, safeLimit],
      );
      return result.rows.map((row) => mapMonthlyReportRow(row, owner));
    });
  }

  async getMonthlyReportByPeriod(
    scope: UserScope,
    periodStart: string,
    periodEnd: string,
  ): Promise<ChinaMonthlyReportRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const start = parseRepositoryData(localDateSchema, periodStart);
    const end = parseRepositoryData(localDateSchema, periodEnd);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${monthlyReportColumns}
         FROM mindtrace.monthly_reports
         WHERE app_user_id = $1 AND period_start = $2 AND period_end = $3`,
        [owner.appUserId, start, end],
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapMonthlyReportRow(result.rows[0], owner);
    });
  }

  async getMonthlyReportById(
    scope: UserScope,
    reportId: string,
  ): Promise<ChinaMonthlyReportRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, reportId);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${monthlyReportColumns}
         FROM mindtrace.monthly_reports
         WHERE app_user_id = $1 AND report_id = $2`,
        [owner.appUserId, id],
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapMonthlyReportRow(result.rows[0], owner);
    });
  }

  /**
   * Idempotently inserts a monthly report for (app_user_id, period_start, period_end).
   * If a report already exists for the same user and period, returns it without creating a duplicate.
   */
  async createOrGetMonthlyReport(
    scope: UserScope,
    input: CreateMonthlyReportInput,
  ): Promise<{
    readonly report: ChinaMonthlyReportRecord;
    readonly created: boolean;
  }> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const parsed = parseRepositoryData(createMonthlyReportInputSchema, input);
    const reportId = randomUUID();

    return this.transactions.runActive(owner, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO mindtrace.monthly_reports(
          app_user_id,report_id,period_start,period_end,time_zone,status,
          entry_day_count,entry_count,statistics,content,source_type,safety_label,metadata
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13::jsonb)
        ON CONFLICT (app_user_id, period_start, period_end) DO NOTHING
        RETURNING ${monthlyReportColumns}`,
        [
          owner.appUserId,
          reportId,
          parsed.periodStart,
          parsed.periodEnd,
          parsed.timeZone,
          parsed.status,
          parsed.entryDayCount,
          parsed.entryCount,
          JSON.stringify(parsed.statistics),
          parsed.content === null ? null : JSON.stringify(parsed.content),
          parsed.sourceType,
          parsed.safetyLabel,
          JSON.stringify(parsed.metadata),
        ],
      );

      if (inserted.rows.length === 1) {
        return {
          report: mapMonthlyReportRow(inserted.rows[0], owner),
          created: true,
        };
      }

      if (inserted.rows.length > 1) {
        throw new PostgresError("invalid_data");
      }

      const existing = await tx.query(
        `SELECT ${monthlyReportColumns}
         FROM mindtrace.monthly_reports
         WHERE app_user_id = $1 AND period_start = $2 AND period_end = $3`,
        [owner.appUserId, parsed.periodStart, parsed.periodEnd],
      );
      if (existing.rows.length !== 1) {
        throw new PostgresError("conflict");
      }
      return {
        report: mapMonthlyReportRow(existing.rows[0], owner),
        created: false,
      };
    });
  }

  /**
   * Transitions a pending monthly report to a terminal state (ready / insufficient_data / failed).
   */
  async completeMonthlyReport(
    scope: UserScope,
    reportId: string,
    input: CompleteMonthlyReportInput,
  ): Promise<ChinaMonthlyReportRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, reportId);
    const parsed = parseRepositoryData(completeMonthlyReportInputSchema, input);

    return this.transactions.runActive(owner, async (tx) => {
      const locked = await tx.query(
        `SELECT ${monthlyReportColumns}
         FROM mindtrace.monthly_reports
         WHERE app_user_id = $1 AND report_id = $2
         FOR UPDATE`,
        [owner.appUserId, id],
      );
      if (locked.rows.length === 0) return null;
      if (locked.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }

      const current = mapMonthlyReportRow(locked.rows[0], owner);
      if (!canTransitionMonthlyReportStatus(current.status, parsed.status)) {
        throw new PostgresError("conflict");
      }

      const updated = await tx.query(
        `UPDATE mindtrace.monthly_reports
         SET status = $3,
             entry_day_count = $4,
             entry_count = $5,
             statistics = $6::jsonb,
             content = $7::jsonb,
             source_type = $8,
             safety_label = $9,
             metadata = $10::jsonb
         WHERE app_user_id = $1 AND report_id = $2
         RETURNING ${monthlyReportColumns}`,
        [
          owner.appUserId,
          id,
          parsed.status,
          parsed.entryDayCount,
          parsed.entryCount,
          JSON.stringify(parsed.statistics),
          parsed.content === null ? null : JSON.stringify(parsed.content),
          parsed.sourceType,
          parsed.safetyLabel,
          JSON.stringify(parsed.metadata),
        ],
      );
      if (updated.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapMonthlyReportRow(updated.rows[0], owner);
    });
  }
}
