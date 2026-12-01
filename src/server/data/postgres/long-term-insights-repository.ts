import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  canTransitionLongTermInsightStatus,
  CHINA_P2B_EXPORT_LIMITS,
  chinaAiDraftMetadataSchema,
  chinaLongTermInsightRecordSchema,
  chinaLongTermSummarySnapshotSchema,
  providerLongTermInsightOutputSchema,
  type ChinaAiDraftMetadata,
  type ChinaAiDraftSafetyLabel,
  type ChinaLongTermInsightRecord,
  type ChinaLongTermSummarySnapshot,
} from "@/lib/validation/china-long-term-plans";
import type { LongTermSummaryWindow } from "@/features/long-term/model";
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
  .max(CHINA_P2B_EXPORT_LIMITS.maxLongTermInsights);

const targetStatusSchema = z.enum(["saved", "dismissed"]);

const createInsightDraftInputSchema = providerLongTermInsightOutputSchema
  .extend({
    summaryWindow: z.union([z.literal(7), z.literal(14), z.literal(30)]),
    startDate: localDateSchema,
    endDate: localDateSchema,
    safetyLabel: z.enum(["low_risk", "safe_fallback"]),
    sourceSummarySnapshot: chinaLongTermSummarySnapshotSchema,
    metadata: chinaAiDraftMetadataSchema.default({}),
  })
  .strict()
  .refine((value) => value.endDate >= value.startDate);

export type CreateLongTermInsightDraftInput = {
  readonly summaryWindow: LongTermSummaryWindow;
  readonly startDate: string;
  readonly endDate: string;
  readonly safetyLabel: ChinaAiDraftSafetyLabel;
  readonly title: string;
  readonly overview: string;
  readonly patterns: readonly {
    readonly title: string;
    readonly description: string;
    readonly confidence: "low" | "medium";
    readonly relatedTags: readonly string[];
  }[];
  readonly strengths: readonly string[];
  readonly watchPoints: readonly string[];
  readonly gentleSuggestions: readonly {
    readonly title: string;
    readonly description: string;
    readonly riskLevel: "low";
    readonly suggestedActionType:
      | "rest"
      | "reflection"
      | "planning"
      | "routine"
      | "social"
      | "learning"
      | "other";
  }[];
  readonly planSuggestionRefs: readonly string[];
  readonly sourceSummarySnapshot: ChinaLongTermSummarySnapshot;
  readonly metadata?: ChinaAiDraftMetadata;
};

const insightColumns =
  "app_user_id,insight_id,summary_window,start_date,end_date,status,safety_label,title,overview,patterns,strengths,watch_points,gentle_suggestions,plan_suggestion_refs,source_summary_snapshot,metadata,schema_version,generated_at,updated_at";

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

function mapInsightRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaLongTermInsightRecord {
  if (row.app_user_id !== scope.appUserId) {
    throw new PostgresError("permission");
  }
  return parseRepositoryData(chinaLongTermInsightRecordSchema, {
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
    metadata: row.metadata ?? {},
    schemaVersion: Number(row.schema_version),
    generatedAt: formatPgTimestamp(row.generated_at),
    updatedAt: formatPgTimestamp(row.updated_at),
  });
}

export class PostgresLongTermInsightsRepository {
  private readonly transactions;

  constructor(pool: PostgresPool) {
    this.transactions = createUserTransactions(pool);
  }

  async listInsights(
    scope: UserScope,
    limit = 50,
  ): Promise<ChinaLongTermInsightRecord[]> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const safeLimit = parseRepositoryData(listLimitSchema, limit);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${insightColumns}
         FROM mindtrace.long_term_insights
         WHERE app_user_id = $1
         ORDER BY generated_at DESC, insight_id COLLATE "C" DESC
         LIMIT $2`,
        [owner.appUserId, safeLimit],
      );
      return result.rows.map((row) => mapInsightRow(row, owner));
    });
  }

  async getInsight(
    scope: UserScope,
    insightId: string,
  ): Promise<ChinaLongTermInsightRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, insightId);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${insightColumns}
         FROM mindtrace.long_term_insights
         WHERE app_user_id = $1 AND insight_id = $2`,
        [owner.appUserId, id],
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapInsightRow(result.rows[0], owner);
    });
  }

  async createInsightDraft(
    scope: UserScope,
    input: CreateLongTermInsightDraftInput,
  ): Promise<ChinaLongTermInsightRecord> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const parsed = parseRepositoryData(createInsightDraftInputSchema, input);
    const insightId = randomUUID();

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `INSERT INTO mindtrace.long_term_insights(
          app_user_id,insight_id,summary_window,start_date,end_date,status,
          safety_label,title,overview,patterns,strengths,watch_points,
          gentle_suggestions,plan_suggestion_refs,source_summary_snapshot,metadata
        )
        VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14::jsonb,$15::jsonb)
        RETURNING ${insightColumns}`,
        [
          owner.appUserId,
          insightId,
          parsed.summaryWindow,
          parsed.startDate,
          parsed.endDate,
          parsed.safetyLabel,
          parsed.title,
          parsed.overview,
          JSON.stringify(parsed.patterns),
          JSON.stringify(parsed.strengths),
          JSON.stringify(parsed.watchPoints),
          JSON.stringify(parsed.gentleSuggestions),
          parsed.planSuggestionRefs,
          JSON.stringify(parsed.sourceSummarySnapshot),
          JSON.stringify(parsed.metadata),
        ],
      );
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapInsightRow(result.rows[0], owner);
    });
  }

  async transitionInsightStatus(
    scope: UserScope,
    insightId: string,
    targetStatus: "saved" | "dismissed",
  ): Promise<ChinaLongTermInsightRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, insightId);
    const nextStatus = parseRepositoryData(targetStatusSchema, targetStatus);

    return this.transactions.runActive(owner, async (tx) => {
      const locked = await tx.query(
        `SELECT ${insightColumns}
         FROM mindtrace.long_term_insights
         WHERE app_user_id = $1 AND insight_id = $2
         FOR UPDATE`,
        [owner.appUserId, id],
      );
      if (locked.rows.length === 0) return null;
      if (locked.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }

      const current = mapInsightRow(locked.rows[0], owner);
      if (!canTransitionLongTermInsightStatus(current.status, nextStatus)) {
        throw new PostgresError("conflict");
      }

      const updated = await tx.query(
        `UPDATE mindtrace.long_term_insights
         SET status = $3
         WHERE app_user_id = $1 AND insight_id = $2
         RETURNING ${insightColumns}`,
        [owner.appUserId, id, nextStatus],
      );
      if (updated.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapInsightRow(updated.rows[0], owner);
    });
  }

  async deleteInsight(scope: UserScope, insightId: string): Promise<boolean> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, insightId);

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `DELETE FROM mindtrace.long_term_insights
         WHERE app_user_id = $1 AND insight_id = $2`,
        [owner.appUserId, id],
      );
      return (result.rowCount ?? 0) === 1;
    });
  }
}
