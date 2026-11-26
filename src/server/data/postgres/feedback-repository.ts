import "server-only";
import { z } from "zod";
import { feedbackResultSchema } from "@/lib/validation/ai-feedback";
import {
  safetyEventAuditInputSchema,
  suggestionOutcomeRecordSchema,
  suggestionOutcomeUpsertInputSchema,
  type SafetyEventAuditInput,
  type SuggestionOutcomeRecord,
  type SuggestionOutcomeUpsertInput,
} from "@/lib/validation/feedback-outcome-safety";
import type { UserScope } from "../contracts/shared";
import { PostgresPool } from "./connection";
import { createUserTransactions } from "./transaction";
export const feedbackSnapshotSchema = z
  .object({
    state: z.enum([
      "absent",
      "claimed",
      "dispatched",
      "succeeded",
      "failed",
      "uncertain",
    ]),
    owned: z.boolean().optional(),
    result: feedbackResultSchema.nullable().optional(),
  })
  .strict();
export type FeedbackSnapshot = z.infer<typeof feedbackSnapshotSchema>;
export type FeedbackAction =
  | "read"
  | "claim"
  | "dispatch"
  | "complete"
  | "fail"
  | "uncertain";

export const suggestionOutcomeFilterSchema = z
  .object({
    entryId: z.string().trim().min(1).max(128).optional(),
    revision: z.number().int().positive().safe().optional(),
  })
  .strict();

export type SuggestionOutcomeFilter = z.infer<
  typeof suggestionOutcomeFilterSchema
>;

export interface ChinaFeedbackRepository {
  operation(
    scope: UserScope,
    action: FeedbackAction,
    entryId: string,
    revision: number,
    operationId: string,
    result?: unknown,
    metadata?: Record<string, string>,
  ): Promise<FeedbackSnapshot>;
  upsertSuggestionOutcome(
    scope: UserScope,
    input: SuggestionOutcomeUpsertInput,
  ): Promise<SuggestionOutcomeRecord>;
  listSuggestionOutcomes(
    scope: UserScope,
    filter?: SuggestionOutcomeFilter,
  ): Promise<SuggestionOutcomeRecord[]>;
  recordSafetyEvent(
    scope: UserScope,
    input: SafetyEventAuditInput,
  ): Promise<string>;
}
export class PostgresFeedbackRepository implements ChinaFeedbackRepository {
  private readonly transactions;
  constructor(pool: PostgresPool) {
    this.transactions = createUserTransactions(pool);
  }
  async operation(
    scope: UserScope,
    action: FeedbackAction,
    entryId: string,
    revision: number,
    operationId: string,
    result?: unknown,
    metadata?: Record<string, string>,
  ) {
    z.string().uuid().parse(operationId);
    z.string().min(1).max(128).parse(entryId);
    z.number().int().positive().safe().parse(revision);
    if (result !== undefined) feedbackResultSchema.parse(result);
    return this.transactions.runActive(scope, async (tx) => {
      const query = await tx.query(
        "SELECT mindtrace_feedback.operation($1,$2,$3,$4,$5::jsonb,$6::jsonb) AS value",
        [
          action,
          entryId,
          revision,
          operationId,
          result === undefined ? null : JSON.stringify(result),
          metadata === undefined ? null : JSON.stringify(metadata),
        ],
      );
      if (query.rows.length !== 1) throw new Error("FEEDBACK_STORAGE_INVALID");
      return feedbackSnapshotSchema.parse(query.rows[0].value);
    });
  }

  async upsertSuggestionOutcome(
    scope: UserScope,
    input: SuggestionOutcomeUpsertInput,
  ): Promise<SuggestionOutcomeRecord> {
    const parsed = suggestionOutcomeUpsertInputSchema.parse(input);
    return this.transactions.runActive(scope, async (tx) => {
      const query = await tx.query(
        "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,$2,$3,$4,$5) AS value",
        [
          parsed.entryId,
          parsed.revision,
          parsed.suggestionIndex,
          parsed.attempted,
          parsed.helpfulnessRating,
        ],
      );
      if (query.rows.length !== 1)
        throw new Error("SUGGESTION_OUTCOME_STORAGE_INVALID");
      return suggestionOutcomeRecordSchema.parse(query.rows[0].value);
    });
  }

  async listSuggestionOutcomes(
    scope: UserScope,
    filter?: SuggestionOutcomeFilter,
  ): Promise<SuggestionOutcomeRecord[]> {
    const parsedFilter = suggestionOutcomeFilterSchema.parse(filter ?? {});
    return this.transactions.runActive(scope, async (tx) => {
      const query = await tx.query(
        `SELECT
          entry_id,
          revision,
          suggestion_index,
          attempted,
          helpfulness_rating,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
        FROM mindtrace_feedback.suggestion_outcomes
        WHERE app_user_id = $1
          AND ($2::text IS NULL OR entry_id = $2)
          AND ($3::bigint IS NULL OR revision = $3)
        ORDER BY updated_at DESC, entry_id ASC, revision DESC, suggestion_index ASC`,
        [
          scope.appUserId,
          parsedFilter.entryId ?? null,
          parsedFilter.revision ?? null,
        ],
      );
      return query.rows.map((row) =>
        suggestionOutcomeRecordSchema.parse({
          entryId: row.entry_id,
          revision: Number(row.revision),
          suggestionIndex: Number(row.suggestion_index),
          attempted: row.attempted,
          helpfulnessRating:
            row.helpfulness_rating === null
              ? null
              : Number(row.helpfulness_rating),
          updatedAt: row.updated_at,
        }),
      );
    });
  }

  async recordSafetyEvent(
    scope: UserScope,
    input: SafetyEventAuditInput,
  ): Promise<string> {
    const parsed = safetyEventAuditInputSchema.parse(input);
    return this.transactions.runActive(scope, async (tx) => {
      const query = await tx.query(
        "SELECT mindtrace_feedback.record_safety_event($1,$2,$3,$4,$5,$6,$7,$8::text[],$9::text[],$10,$11,$12) AS event_id",
        [
          parsed.entryId,
          parsed.revision,
          parsed.ruleDecision,
          parsed.classifierStatus,
          parsed.classifierRiskLevel,
          parsed.finalRiskLevel,
          parsed.finalDecision,
          parsed.signalCodes,
          parsed.reasonCodes,
          parsed.policyVersion,
          parsed.classifierModelVersion,
          parsed.actionTaken,
        ],
      );
      if (query.rows.length !== 1)
        throw new Error("SAFETY_EVENT_STORAGE_INVALID");
      return z.string().uuid().parse(query.rows[0].event_id);
    });
  }
}
