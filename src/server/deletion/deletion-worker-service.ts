import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  CloudBaseCamError,
  type CloudBaseCamOperationOptions,
  type CloudBaseDeleteUsersResult,
  type CloudBaseDeletionErrorCategory,
  type CloudBaseUserVerificationResult,
  type DeleteUsersInput,
  type DescribeUserListInput,
} from "./cloudbase-cam-v3";
import {
  DeletionRepositoryError,
  type ClaimedDeletionTask,
  type DeletionFencingToken,
  type DeletionTaskErrorCategory,
  type FinalizeDeletionResult,
  type MarkFailedResult,
  type ReconciliationRequiredResult,
  type ScheduleRetryResult,
  type UpstreamDispatchedResult,
} from "./postgres-deletion-repository";

export interface DeletionWorkerRepositoryPort {
  listDueCandidates(limitCount: number): Promise<readonly string[]>;
  claimTask(input: {
    readonly deletionId: string;
    readonly operationId: string;
    readonly leaseSeconds: number;
  }): Promise<ClaimedDeletionTask>;
  markUpstreamDispatched(
    fencing: DeletionFencingToken,
  ): Promise<UpstreamDispatchedResult>;
  markReconciliationRequired(
    input: DeletionFencingToken & {
      readonly errorCategory: DeletionTaskErrorCategory;
    },
  ): Promise<ReconciliationRequiredResult>;
  scheduleRetry(
    input: DeletionFencingToken & {
      readonly nextRetryAt: string;
      readonly errorCategory: DeletionTaskErrorCategory;
    },
  ): Promise<ScheduleRetryResult>;
  markFailed(
    input: DeletionFencingToken & {
      readonly errorCategory: DeletionTaskErrorCategory;
    },
  ): Promise<MarkFailedResult>;
  finalizeLocalDeletion(
    fencing: DeletionFencingToken,
  ): Promise<FinalizeDeletionResult>;
}

export interface CloudBaseUpstreamDeletionPort {
  deleteUsers(
    input: DeleteUsersInput,
    options?: CloudBaseCamOperationOptions,
  ): Promise<CloudBaseDeleteUsersResult>;
  describeUserExists(
    input: DescribeUserListInput,
    options?: CloudBaseCamOperationOptions,
  ): Promise<CloudBaseUserVerificationResult>;
}

export interface DeletionWorkerServiceOptions {
  readonly leaseSeconds?: number;
  readonly batchLimit?: number;
  readonly jitterRatio?: number;
  readonly nowMs?: () => number;
  readonly generateOperationId?: () => string;
  readonly random?: () => number;
}

export interface DeletionWorkerRunOptions {
  readonly signal?: AbortSignal;
  readonly limit?: number;
}

export type DeletionWorkerOutcomeKind =
  | "completed"
  | "retry_scheduled"
  | "reconciliation_required"
  | "failed"
  | "skipped_claim_conflict"
  | "fencing_conflict"
  | "local_commit_uncertain";

/**
 * Sanitized per-task execution outcome. Never includes subject, email,
 * appUserId, credentials, or raw upstream error messages.
 */
export interface DeletionWorkerTaskOutcome {
  readonly deletionId: string;
  readonly outcome: DeletionWorkerOutcomeKind;
  readonly taskVersion?: string;
  readonly errorCategory?: DeletionTaskErrorCategory;
}

export interface DeletionWorkerBatchResult {
  readonly scanned: number;
  readonly results: readonly DeletionWorkerTaskOutcome[];
}

// Backoff schedule per CHINA_ACCOUNT_DELETION_DESIGN.md §2.4:
// 1m -> 5m -> 15m -> 1h -> 6h -> 24h cap.
const BACKOFF_BASE_MS: readonly number[] = [
  60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000,
];

const workerOptionsSchema = z
  .object({
    leaseSeconds: z.number().int().min(30).max(900),
    batchLimit: z.number().int().min(1).max(100),
    jitterRatio: z.number().min(0).max(0.5),
  })
  .strict();

export function computeDeletionRetryDelayMs(
  attemptCount: number,
  options: {
    readonly jitterRatio?: number;
    readonly random?: () => number;
  } = {},
): number {
  const safeAttempt = Math.max(1, Math.floor(attemptCount));
  const index = Math.min(safeAttempt - 1, BACKOFF_BASE_MS.length - 1);
  const baseMs = BACKOFF_BASE_MS[index];
  const jitterRatio = options.jitterRatio ?? 0.15;
  const rand = options.random ? options.random() : Math.random();
  const clampedRand = Number.isFinite(rand)
    ? Math.min(1, Math.max(0, rand))
    : 0.5;
  const factor = 1 + (2 * clampedRand - 1) * jitterRatio;
  return Math.max(1_000, Math.round(baseMs * factor));
}

export function computeNextRetryAtIso(
  nowMs: number,
  attemptCount: number,
  options: {
    readonly jitterRatio?: number;
    readonly random?: () => number;
  } = {},
): string {
  const delayMs = computeDeletionRetryDelayMs(attemptCount, options);
  return new Date(nowMs + delayMs).toISOString();
}

export function mapCamErrorToTaskCategory(
  category: CloudBaseDeletionErrorCategory,
): DeletionTaskErrorCategory {
  switch (category) {
    case "CAM_RATE_LIMITED":
      return "upstream_rate_limited";
    case "CAM_NETWORK_ERROR":
      return "upstream_transient_network";
    case "CAM_UPSTREAM_TIMEOUT":
      return "upstream_timeout";
    case "CAM_UPSTREAM_5XX":
      return "upstream_server_error";
    case "CAM_RESPONSE_INVALID":
      return "upstream_response_interrupted";
    case "CAM_AUTH_OR_PERMISSION":
      return "upstream_auth_error";
    case "CAM_CONFIG_INVALID":
      return "upstream_invalid_config";
    case "CAM_INVALID_PARAMETER":
      return "upstream_invalid_parameter";
    case "CAM_UPSTREAM_ERROR_UNKNOWN":
      return "upstream_response_interrupted";
  }
}

export class AccountDeletionWorkerService {
  private readonly leaseSeconds: number;
  private readonly batchLimit: number;
  private readonly jitterRatio: number;
  private readonly nowMs: () => number;
  private readonly generateOperationId: () => string;
  private readonly random: () => number;

  constructor(
    private readonly repository: DeletionWorkerRepositoryPort,
    private readonly upstream: CloudBaseUpstreamDeletionPort,
    options: DeletionWorkerServiceOptions = {},
  ) {
    const parsed = workerOptionsSchema.parse({
      leaseSeconds: options.leaseSeconds ?? 300,
      batchLimit: options.batchLimit ?? 20,
      jitterRatio: options.jitterRatio ?? 0.15,
    });
    this.leaseSeconds = parsed.leaseSeconds;
    this.batchLimit = parsed.batchLimit;
    this.jitterRatio = parsed.jitterRatio;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.generateOperationId =
      options.generateOperationId ?? (() => randomUUID());
    this.random = options.random ?? (() => Math.random());
  }

  async runOnce(
    options: DeletionWorkerRunOptions = {},
  ): Promise<DeletionWorkerBatchResult> {
    const limit = options.limit ?? this.batchLimit;
    const dueIds = await this.repository.listDueCandidates(limit);
    const results: DeletionWorkerTaskOutcome[] = [];

    for (const deletionId of dueIds) {
      if (options.signal?.aborted) break;
      results.push(await this.processTask(deletionId, options.signal));
    }

    return {
      scanned: dueIds.length,
      results,
    };
  }

  async processTask(
    deletionId: string,
    signal?: AbortSignal,
  ): Promise<DeletionWorkerTaskOutcome> {
    const operationId = this.generateOperationId();
    let claimed: ClaimedDeletionTask;
    try {
      claimed = await this.repository.claimTask({
        deletionId,
        operationId,
        leaseSeconds: this.leaseSeconds,
      });
    } catch (error) {
      if (
        error instanceof DeletionRepositoryError &&
        error.code === "CLAIM_CONFLICT"
      ) {
        return { deletionId, outcome: "skipped_claim_conflict" };
      }
      throw error;
    }

    const fencing: {
      readonly deletionId: string;
      expectedVersion: string;
      readonly expectedLeaseEpoch: string;
      readonly operationId: string;
    } = {
      deletionId: claimed.deletionId,
      expectedVersion: claimed.taskVersion,
      expectedLeaseEpoch: claimed.leaseEpoch,
      operationId,
    };

    const unsupportedProvider = claimed.identities.some(
      (id) => id.provider !== "cloudbase",
    );
    if (unsupportedProvider) {
      return this.transitionFailed(fencing, "upstream_invalid_config");
    }

    const subjects = Array.from(
      new Set(claimed.identities.map((id) => id.subject)),
    );

    if (claimed.upstreamStatus === "verified_deleted") {
      return this.finalizeDeletion(fencing);
    }

    if (claimed.upstreamStatus === "reconciliation_required") {
      return this.transitionReconciliation(
        fencing,
        "upstream_reconciliation_mismatch",
      );
    }

    if (claimed.upstreamStatus === "pending") {
      try {
        const dispatched =
          await this.repository.markUpstreamDispatched(fencing);
        fencing.expectedVersion = dispatched.taskVersion;
      } catch (error) {
        if (
          error instanceof DeletionRepositoryError &&
          error.code === "FENCING_CONFLICT"
        ) {
          return { deletionId, outcome: "fencing_conflict" };
        }
        throw error;
      }

      if (subjects.length === 0) {
        return this.finalizeDeletion(fencing);
      }

      try {
        const deleteResult = await this.upstream.deleteUsers(
          { userIds: subjects },
          { signal },
        );
        if (!deleteResult.allSucceeded) {
          return this.transitionReconciliation(
            fencing,
            "upstream_reconciliation_mismatch",
          );
        }
      } catch (error) {
        return this.handleUpstreamError(
          fencing,
          claimed.attemptCount,
          error,
          "reconciliation_required",
        );
      }
    }

    // Both fresh pending->delete_dispatched and reclaimed delete_dispatched
    // converge here: verify every subject is absent via read-only DescribeUserList
    // without ever re-sending DeleteUsers automatically.
    for (const subject of subjects) {
      try {
        const verification = await this.upstream.describeUserExists(
          { userId: subject },
          { signal },
        );
        if (verification.exists) {
          return this.transitionReconciliation(
            fencing,
            "upstream_reconciliation_mismatch",
          );
        }
      } catch (error) {
        return this.handleUpstreamError(
          fencing,
          claimed.attemptCount,
          error,
          "reconciliation_required",
        );
      }
    }

    return this.finalizeDeletion(fencing);
  }

  private async handleUpstreamError(
    fencing: DeletionFencingToken,
    attemptCount: number,
    error: unknown,
    fallbackDisposition: "reconciliation_required",
  ): Promise<DeletionWorkerTaskOutcome> {
    if (error instanceof CloudBaseCamError) {
      const category = mapCamErrorToTaskCategory(error.category);
      if (error.disposition === "retry_wait") {
        return this.transitionRetry(fencing, attemptCount, category);
      }
      if (error.disposition === "failed") {
        return this.transitionFailed(fencing, category);
      }
      return this.transitionReconciliation(fencing, category);
    }
    if (fallbackDisposition === "reconciliation_required") {
      return this.transitionReconciliation(
        fencing,
        "upstream_response_interrupted",
      );
    }
    return this.transitionReconciliation(
      fencing,
      "upstream_response_interrupted",
    );
  }

  private async transitionRetry(
    fencing: DeletionFencingToken,
    attemptCount: number,
    errorCategory: DeletionTaskErrorCategory,
  ): Promise<DeletionWorkerTaskOutcome> {
    const nextRetryAt = computeNextRetryAtIso(this.nowMs(), attemptCount, {
      jitterRatio: this.jitterRatio,
      random: this.random,
    });
    try {
      const result = await this.repository.scheduleRetry({
        ...fencing,
        nextRetryAt,
        errorCategory,
      });
      return {
        deletionId: fencing.deletionId,
        outcome: result.state === "failed" ? "failed" : "retry_scheduled",
        taskVersion: result.taskVersion,
        errorCategory: result.lastErrorCategory,
      };
    } catch (error) {
      if (
        error instanceof DeletionRepositoryError &&
        error.code === "FENCING_CONFLICT"
      ) {
        return { deletionId: fencing.deletionId, outcome: "fencing_conflict" };
      }
      throw error;
    }
  }

  private async transitionReconciliation(
    fencing: DeletionFencingToken,
    errorCategory: DeletionTaskErrorCategory,
  ): Promise<DeletionWorkerTaskOutcome> {
    try {
      const result = await this.repository.markReconciliationRequired({
        ...fencing,
        errorCategory,
      });
      return {
        deletionId: fencing.deletionId,
        outcome: "reconciliation_required",
        taskVersion: result.taskVersion,
        errorCategory: result.lastErrorCategory,
      };
    } catch (error) {
      if (
        error instanceof DeletionRepositoryError &&
        error.code === "FENCING_CONFLICT"
      ) {
        return { deletionId: fencing.deletionId, outcome: "fencing_conflict" };
      }
      throw error;
    }
  }

  private async transitionFailed(
    fencing: DeletionFencingToken,
    errorCategory: DeletionTaskErrorCategory,
  ): Promise<DeletionWorkerTaskOutcome> {
    try {
      const result = await this.repository.markFailed({
        ...fencing,
        errorCategory,
      });
      return {
        deletionId: fencing.deletionId,
        outcome: "failed",
        taskVersion: result.taskVersion,
        errorCategory: result.lastErrorCategory,
      };
    } catch (error) {
      if (
        error instanceof DeletionRepositoryError &&
        error.code === "FENCING_CONFLICT"
      ) {
        return { deletionId: fencing.deletionId, outcome: "fencing_conflict" };
      }
      throw error;
    }
  }

  private async finalizeDeletion(
    fencing: DeletionFencingToken,
  ): Promise<DeletionWorkerTaskOutcome> {
    try {
      const finalized = await this.repository.finalizeLocalDeletion(fencing);
      return {
        deletionId: fencing.deletionId,
        outcome: "completed",
        taskVersion: finalized.taskVersion,
      };
    } catch (error) {
      if (
        error instanceof DeletionRepositoryError &&
        error.code === "FENCING_CONFLICT"
      ) {
        return { deletionId: fencing.deletionId, outcome: "fencing_conflict" };
      }
      if (error instanceof DeletionRepositoryError) {
        return {
          deletionId: fencing.deletionId,
          outcome: "local_commit_uncertain",
          errorCategory: "local_commit_uncertain",
        };
      }
      throw error;
    }
  }
}
