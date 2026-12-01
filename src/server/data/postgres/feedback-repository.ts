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
import { PostgresError } from "./errors";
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

export interface SuggestionOutcomeDetailRecord {
  readonly entryId: string;
  readonly revision: number;
  readonly suggestionIndex: number;
  readonly suggestion: string;
  readonly attempted: boolean;
  readonly helpfulnessRating: number | null;
  readonly localDate: string;
  readonly note: string | null;
  readonly updatedAt: string;
}

export interface ChinaSuggestionOutcomeDetailsReader {
  listSuggestionOutcomeDetails(
    scope: UserScope,
  ): Promise<SuggestionOutcomeDetailRecord[]>;
}

const MAX_OUTCOME_DETAIL_ROWS = 200;
const MAX_OUTCOME_NOTE_EXCERPT_CHARS = 120;

function formatOutcomeNoteExcerpt(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\s+/g, " ");
  if (normalized.length === 0) return null;
  const chars = Array.from(normalized);
  if (chars.length <= MAX_OUTCOME_NOTE_EXCERPT_CHARS) {
    return normalized;
  }
  return `${chars.slice(0, MAX_OUTCOME_NOTE_EXCERPT_CHARS).join("")}…`;
}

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
  listSuggestionOutcomeDetails?(
    scope: UserScope,
  ): Promise<SuggestionOutcomeDetailRecord[]>;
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

  async listSuggestionOutcomeDetails(
    scope: UserScope,
  ): Promise<SuggestionOutcomeDetailRecord[]> {
    return this.transactions.runActive(scope, async (tx) => {
      const query = await tx.query(
        `SELECT
          so.app_user_id,
          so.entry_id,
          so.revision,
          so.suggestion_index,
          so.attempted,
          so.helpfulness_rating,
          to_char(so.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
          fb.result AS feedback_result,
          to_char(je.local_date, 'YYYY-MM-DD') AS local_date,
          je.note AS entry_note
        FROM mindtrace_feedback.suggestion_outcomes AS so
        JOIN mindtrace_feedback.entries AS fb
          ON fb.app_user_id = so.app_user_id
          AND fb.entry_id = so.entry_id
          AND fb.revision = so.revision
          AND fb.state = 'succeeded'
        JOIN mindtrace.journal_entries AS je
          ON je.app_user_id = so.app_user_id
          AND je.entry_id = so.entry_id
        WHERE so.app_user_id = $1
          AND so.attempted = true
          AND so.helpfulness_rating IS NOT NULL
        ORDER BY so.updated_at DESC, so.entry_id ASC, so.revision DESC, so.suggestion_index ASC
        LIMIT $2`,
        [scope.appUserId, MAX_OUTCOME_DETAIL_ROWS],
      );
      const records: SuggestionOutcomeDetailRecord[] = [];
      for (const row of query.rows) {
        if (row.app_user_id !== scope.appUserId) {
          throw new PostgresError("permission");
        }
        const parsedOutcome = suggestionOutcomeRecordSchema.safeParse({
          entryId: row.entry_id,
          revision: Number(row.revision),
          suggestionIndex: Number(row.suggestion_index),
          attempted: row.attempted,
          helpfulnessRating:
            row.helpfulness_rating === null
              ? null
              : Number(row.helpfulness_rating),
          updatedAt: row.updated_at,
        });
        if (!parsedOutcome.success) continue;

        const parsedFeedback = feedbackResultSchema.safeParse(
          row.feedback_result,
        );
        if (!parsedFeedback.success) continue;

        const rawSuggestion =
          parsedFeedback.data.suggestions[parsedOutcome.data.suggestionIndex];
        if (typeof rawSuggestion !== "string") continue;
        const suggestion = rawSuggestion.trim();
        if (suggestion.length === 0) continue;

        const localDate =
          typeof row.local_date === "string"
            ? row.local_date
            : row.local_date instanceof Date &&
                !Number.isNaN(row.local_date.getTime())
              ? row.local_date.toISOString().slice(0, 10)
              : "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) continue;

        records.push({
          entryId: parsedOutcome.data.entryId,
          revision: parsedOutcome.data.revision,
          suggestionIndex: parsedOutcome.data.suggestionIndex,
          suggestion,
          attempted: parsedOutcome.data.attempted,
          helpfulnessRating: parsedOutcome.data.helpfulnessRating,
          localDate,
          note: formatOutcomeNoteExcerpt(row.entry_note),
          updatedAt: parsedOutcome.data.updatedAt,
        });
      }
      return records;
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
