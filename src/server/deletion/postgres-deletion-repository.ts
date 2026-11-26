import "server-only";
import { z } from "zod";

import {
  userScopeSchema,
  type UserScope,
} from "@/server/data/contracts/shared";

export interface DeletionQueryRow {
  readonly [column: string]: unknown;
}

export interface DeletionQueryResult<
  Row extends DeletionQueryRow = DeletionQueryRow,
> {
  readonly rows: readonly Row[];
  readonly rowCount: number | null;
}

export interface DeletionQueryExecutor {
  query<Row extends DeletionQueryRow = DeletionQueryRow>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<DeletionQueryResult<Row>>;
}

export const deletionUuidSchema = z.string().uuid();
export const positiveBigIntStringSchema = z.string().regex(/^[1-9]\d{0,18}$/);
export const deletionTimestampTextSchema = z.string().min(1).max(64);
export const deletionIsoTimestampSchema = z.string().datetime({ offset: true });

export const deletionTaskStateSchema = z.enum([
  "requested",
  "processing",
  "retry_wait",
  "reconciliation_required",
  "failed",
  "completed",
  "cancelled",
]);
export type DeletionTaskState = z.infer<typeof deletionTaskStateSchema>;

export const deletionUpstreamStatusSchema = z.enum([
  "pending",
  "delete_dispatched",
  "verified_deleted",
  "reconciliation_required",
]);
export type DeletionUpstreamStatus = z.infer<
  typeof deletionUpstreamStatusSchema
>;

export const deletionTaskErrorCategorySchema = z.enum([
  "upstream_rate_limited",
  "upstream_transient_network",
  "upstream_timeout",
  "upstream_server_error",
  "upstream_response_interrupted",
  "upstream_auth_error",
  "upstream_invalid_config",
  "upstream_invalid_parameter",
  "upstream_reconciliation_mismatch",
  "local_commit_uncertain",
  "retry_budget_exhausted",
  "retry_deadline_exceeded",
]);
export type DeletionTaskErrorCategory = z.infer<
  typeof deletionTaskErrorCategorySchema
>;

export const deletionIdentitySchema = z
  .object({
    provider: z.string().min(1).max(64),
    issuer: z.string().min(1).max(256),
    subject: z.string().min(1).max(512).regex(/^\S+$/),
  })
  .strict();
export type DeletionIdentity = z.infer<typeof deletionIdentitySchema>;

export const requestDeletionResultSchema = z
  .object({
    deletionId: deletionUuidSchema,
    state: z.literal("requested"),
    requestedAt: deletionTimestampTextSchema,
    scheduledAt: deletionTimestampTextSchema,
    taskVersion: positiveBigIntStringSchema,
  })
  .strict();
export type RequestDeletionResult = z.infer<typeof requestDeletionResultSchema>;

export const cancelDeletionResultSchema = z
  .object({
    deletionId: deletionUuidSchema,
    state: z.literal("cancelled"),
    cancelledAt: deletionTimestampTextSchema,
    taskVersion: positiveBigIntStringSchema,
  })
  .strict();
export type CancelDeletionResult = z.infer<typeof cancelDeletionResultSchema>;

export const accountDeletionStatusSchema = z.discriminatedUnion(
  "hasActiveRequest",
  [
    z
      .object({
        hasActiveRequest: z.literal(false),
      })
      .strict(),
    z
      .object({
        hasActiveRequest: z.literal(true),
        deletionId: deletionUuidSchema,
        state: z.enum([
          "requested",
          "processing",
          "retry_wait",
          "reconciliation_required",
          "failed",
        ]),
        requestedAt: deletionTimestampTextSchema,
        scheduledAt: deletionTimestampTextSchema,
        taskVersion: positiveBigIntStringSchema,
        canCancel: z.boolean(),
      })
      .strict(),
  ],
);
export type AccountDeletionStatus = z.infer<typeof accountDeletionStatusSchema>;

export const claimedDeletionTaskSchema = z
  .object({
    deletionId: deletionUuidSchema,
    state: z.literal("processing"),
    taskVersion: positiveBigIntStringSchema,
    leaseEpoch: positiveBigIntStringSchema,
    attemptCount: z.number().int().min(1).max(9),
    upstreamStatus: deletionUpstreamStatusSchema,
    leaseUntil: deletionTimestampTextSchema,
    identities: z.array(deletionIdentitySchema).max(32),
  })
  .strict();
export type ClaimedDeletionTask = z.infer<typeof claimedDeletionTaskSchema>;

export const upstreamDispatchedResultSchema = z
  .object({
    deletionId: deletionUuidSchema,
    state: z.literal("processing"),
    upstreamStatus: z.literal("delete_dispatched"),
    taskVersion: positiveBigIntStringSchema,
  })
  .strict();
export type UpstreamDispatchedResult = z.infer<
  typeof upstreamDispatchedResultSchema
>;

export const reconciliationRequiredResultSchema = z
  .object({
    deletionId: deletionUuidSchema,
    state: z.literal("reconciliation_required"),
    upstreamStatus: z.literal("reconciliation_required"),
    lastErrorCategory: deletionTaskErrorCategorySchema,
    taskVersion: positiveBigIntStringSchema,
  })
  .strict();
export type ReconciliationRequiredResult = z.infer<
  typeof reconciliationRequiredResultSchema
>;

export const scheduleRetryResultSchema = z
  .object({
    deletionId: deletionUuidSchema,
    state: z.enum(["retry_wait", "failed"]),
    nextAttemptAt: deletionTimestampTextSchema.nullable(),
    lastErrorCategory: deletionTaskErrorCategorySchema,
    taskVersion: positiveBigIntStringSchema,
  })
  .strict();
export type ScheduleRetryResult = z.infer<typeof scheduleRetryResultSchema>;

export const markFailedResultSchema = z
  .object({
    deletionId: deletionUuidSchema,
    state: z.literal("failed"),
    lastErrorCategory: deletionTaskErrorCategorySchema,
    taskVersion: positiveBigIntStringSchema,
  })
  .strict();
export type MarkFailedResult = z.infer<typeof markFailedResultSchema>;

export const finalizeDeletionResultSchema = z
  .object({
    deletionId: deletionUuidSchema,
    state: z.literal("completed"),
    upstreamStatus: z.literal("verified_deleted"),
    completedAt: deletionTimestampTextSchema,
    taskVersion: positiveBigIntStringSchema,
  })
  .strict();
export type FinalizeDeletionResult = z.infer<
  typeof finalizeDeletionResultSchema
>;

export const deletionRepositoryErrorCodeSchema = z.enum([
  "INVALID_ARGUMENT",
  "REQUEST_REJECTED",
  "TASK_ALREADY_ACTIVE",
  "CANCEL_REJECTED",
  "CANCEL_CONFLICT",
  "CLAIM_CONFLICT",
  "FENCING_CONFLICT",
  "INVALID_RETRY_TIME",
  "FINALIZE_INVARIANT_FAILED",
  "INVALID_RESPONSE",
  "DATABASE_ERROR",
]);
export type DeletionRepositoryErrorCode = z.infer<
  typeof deletionRepositoryErrorCodeSchema
>;

export class DeletionRepositoryError extends Error {
  readonly code: DeletionRepositoryErrorCode;

  constructor(code: DeletionRepositoryErrorCode) {
    super(`DELETION_REPOSITORY_ERROR:${code}`);
    this.name = "DeletionRepositoryError";
    this.code = code;
  }

  toJSON(): {
    readonly name: "DeletionRepositoryError";
    readonly code: DeletionRepositoryErrorCode;
  } {
    return {
      name: "DeletionRepositoryError",
      code: this.code,
    };
  }
}

export interface DeletionFencingToken {
  readonly deletionId: string;
  readonly expectedVersion: string;
  readonly expectedLeaseEpoch: string;
  readonly operationId: string;
}

const fencingTokenSchema = z
  .object({
    deletionId: deletionUuidSchema,
    expectedVersion: positiveBigIntStringSchema,
    expectedLeaseEpoch: positiveBigIntStringSchema,
    operationId: deletionUuidSchema,
  })
  .strict();

const listDueLimitSchema = z.number().int().min(1).max(100);
const claimTaskInputSchema = z
  .object({
    deletionId: deletionUuidSchema,
    operationId: deletionUuidSchema,
    leaseSeconds: z.number().int().min(30).max(900),
  })
  .strict();

const scheduleRetryInputSchema = fencingTokenSchema
  .extend({
    nextRetryAt: deletionIsoTimestampSchema,
    errorCategory: deletionTaskErrorCategorySchema,
  })
  .strict();

const errorTransitionInputSchema = fencingTokenSchema
  .extend({
    errorCategory: deletionTaskErrorCategorySchema,
  })
  .strict();

const SQL_ERROR_MESSAGE_MAP: Readonly<
  Record<string, DeletionRepositoryErrorCode>
> = {
  DELETION_INVALID_ARGUMENT: "INVALID_ARGUMENT",
  DELETION_REQUEST_REJECTED: "REQUEST_REJECTED",
  DELETION_TASK_ALREADY_ACTIVE: "TASK_ALREADY_ACTIVE",
  DELETION_CANCEL_REJECTED: "CANCEL_REJECTED",
  DELETION_CANCEL_CONFLICT: "CANCEL_CONFLICT",
  DELETION_CLAIM_CONFLICT: "CLAIM_CONFLICT",
  DELETION_FENCING_CONFLICT: "FENCING_CONFLICT",
  DELETION_INVALID_RETRY_TIME: "INVALID_RETRY_TIME",
  DELETION_FINALIZE_INVARIANT_FAILED: "FINALIZE_INVARIANT_FAILED",
};

function mapDatabaseError(error: unknown): DeletionRepositoryError {
  if (error instanceof DeletionRepositoryError) return error;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    const mapped = SQL_ERROR_MESSAGE_MAP[error.message];
    if (mapped) return new DeletionRepositoryError(mapped);
  }
  return new DeletionRepositoryError("DATABASE_ERROR");
}

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DeletionRepositoryError("INVALID_ARGUMENT");
  }
  return parsed.data;
}

function parsePayload<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DeletionRepositoryError("INVALID_RESPONSE");
  }
  return parsed.data;
}

async function querySingleJsonb<T>(
  executor: DeletionQueryExecutor,
  sql: string,
  parameters: readonly unknown[],
  schema: z.ZodType<T>,
): Promise<T> {
  let result: DeletionQueryResult<{ readonly payload?: unknown }>;
  try {
    result = await executor.query<{ readonly payload?: unknown }>(
      sql,
      parameters,
    );
  } catch (error) {
    throw mapDatabaseError(error);
  }
  if (result.rows.length !== 1) {
    throw new DeletionRepositoryError("INVALID_RESPONSE");
  }
  return parsePayload(schema, result.rows[0].payload);
}

/**
 * User-facing deletion repository bound to the `mindtrace_auth_gateway` role contract.
 * Always requires a verified server-side UserScope; never exposes worker functions.
 */
export class PostgresAccountDeletionGatewayRepository {
  constructor(private readonly executor: DeletionQueryExecutor) {}

  async requestDeletion(scope: UserScope): Promise<RequestDeletionResult> {
    const owner = parseInput(userScopeSchema, scope);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.request_deletion($1::mindtrace.app_user_id) AS payload",
      [owner.appUserId],
      requestDeletionResultSchema,
    );
  }

  async cancelDeletion(
    scope: UserScope,
    deletionId: string,
  ): Promise<CancelDeletionResult> {
    const owner = parseInput(userScopeSchema, scope);
    const id = parseInput(deletionUuidSchema, deletionId);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.cancel_deletion($1::mindtrace.app_user_id, $2::uuid) AS payload",
      [owner.appUserId, id],
      cancelDeletionResultSchema,
    );
  }

  async getAccountDeletionStatus(
    scope: UserScope,
  ): Promise<AccountDeletionStatus> {
    const owner = parseInput(userScopeSchema, scope);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.get_account_deletion_status($1::mindtrace.app_user_id) AS payload",
      [owner.appUserId],
      accountDeletionStatusSchema,
    );
  }
}

/**
 * Worker-facing deletion repository bound to the `mindtrace_deletion_worker` role contract.
 * Never accepts arbitrary `app_user_id` inputs; all state transitions are CAS-fenced.
 */
export class PostgresDeletionWorkerRepository {
  constructor(private readonly executor: DeletionQueryExecutor) {}

  async listDueCandidates(limitCount: number): Promise<readonly string[]> {
    const limit = parseInput(listDueLimitSchema, limitCount);
    let result: DeletionQueryResult<{ readonly deletion_id?: unknown }>;
    try {
      result = await this.executor.query<{ readonly deletion_id?: unknown }>(
        "SELECT deletion_id FROM mindtrace_deletion.list_due_candidates($1::integer)",
        [limit],
      );
    } catch (error) {
      throw mapDatabaseError(error);
    }
    const parsedIds: string[] = [];
    for (const row of result.rows) {
      parsedIds.push(parsePayload(deletionUuidSchema, row.deletion_id));
    }
    return parsedIds;
  }

  async claimTask(input: {
    readonly deletionId: string;
    readonly operationId: string;
    readonly leaseSeconds: number;
  }): Promise<ClaimedDeletionTask> {
    const parsed = parseInput(claimTaskInputSchema, input);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.claim_task($1::uuid, $2::uuid, $3::integer) AS payload",
      [parsed.deletionId, parsed.operationId, parsed.leaseSeconds],
      claimedDeletionTaskSchema,
    );
  }

  async markUpstreamDispatched(
    fencing: DeletionFencingToken,
  ): Promise<UpstreamDispatchedResult> {
    const parsed = parseInput(fencingTokenSchema, fencing);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.mark_upstream_dispatched($1::uuid, $2::bigint, $3::bigint, $4::uuid) AS payload",
      [
        parsed.deletionId,
        parsed.expectedVersion,
        parsed.expectedLeaseEpoch,
        parsed.operationId,
      ],
      upstreamDispatchedResultSchema,
    );
  }

  async markReconciliationRequired(
    input: DeletionFencingToken & {
      readonly errorCategory: DeletionTaskErrorCategory;
    },
  ): Promise<ReconciliationRequiredResult> {
    const parsed = parseInput(errorTransitionInputSchema, input);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.mark_reconciliation_required($1::uuid, $2::bigint, $3::bigint, $4::uuid, $5::text) AS payload",
      [
        parsed.deletionId,
        parsed.expectedVersion,
        parsed.expectedLeaseEpoch,
        parsed.operationId,
        parsed.errorCategory,
      ],
      reconciliationRequiredResultSchema,
    );
  }

  async scheduleRetry(
    input: DeletionFencingToken & {
      readonly nextRetryAt: string;
      readonly errorCategory: DeletionTaskErrorCategory;
    },
  ): Promise<ScheduleRetryResult> {
    const parsed = parseInput(scheduleRetryInputSchema, input);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.schedule_retry($1::uuid, $2::bigint, $3::bigint, $4::uuid, $5::timestamptz, $6::text) AS payload",
      [
        parsed.deletionId,
        parsed.expectedVersion,
        parsed.expectedLeaseEpoch,
        parsed.operationId,
        parsed.nextRetryAt,
        parsed.errorCategory,
      ],
      scheduleRetryResultSchema,
    );
  }

  async markFailed(
    input: DeletionFencingToken & {
      readonly errorCategory: DeletionTaskErrorCategory;
    },
  ): Promise<MarkFailedResult> {
    const parsed = parseInput(errorTransitionInputSchema, input);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.mark_failed($1::uuid, $2::bigint, $3::bigint, $4::uuid, $5::text) AS payload",
      [
        parsed.deletionId,
        parsed.expectedVersion,
        parsed.expectedLeaseEpoch,
        parsed.operationId,
        parsed.errorCategory,
      ],
      markFailedResultSchema,
    );
  }

  async finalizeLocalDeletion(
    fencing: DeletionFencingToken,
  ): Promise<FinalizeDeletionResult> {
    const parsed = parseInput(fencingTokenSchema, fencing);
    return querySingleJsonb(
      this.executor,
      "SELECT mindtrace_deletion.finalize_local_deletion($1::uuid, $2::bigint, $3::bigint, $4::uuid) AS payload",
      [
        parsed.deletionId,
        parsed.expectedVersion,
        parsed.expectedLeaseEpoch,
        parsed.operationId,
      ],
      finalizeDeletionResultSchema,
    );
  }
}
