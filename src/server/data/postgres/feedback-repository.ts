import "server-only";
import { z } from "zod";
import { feedbackResultSchema } from "@/lib/validation/ai-feedback";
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
}
