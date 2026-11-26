import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { CloudBaseCamError } from "@/server/deletion/cloudbase-cam-v3";
import {
  AccountDeletionWorkerService,
  computeDeletionRetryDelayMs,
  computeNextRetryAtIso,
  type CloudBaseUpstreamDeletionPort,
  type DeletionWorkerRepositoryPort,
} from "@/server/deletion/deletion-worker-service";
import {
  DeletionRepositoryError,
  type ClaimedDeletionTask,
} from "@/server/deletion/postgres-deletion-repository";

const DELETION_ID = "11111111-2222-4333-8444-555555555555";
const OPERATION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const FIXED_NOW_MS = Date.UTC(2026, 11, 26, 3, 0, 0);

function makeClaimedTask(
  overrides: Partial<ClaimedDeletionTask> = {},
): ClaimedDeletionTask {
  return {
    deletionId: DELETION_ID,
    state: "processing",
    taskVersion: "2",
    leaseEpoch: "1",
    attemptCount: 1,
    upstreamStatus: "pending",
    leaseUntil: "2026-12-26 03:05:00+00",
    identities: [
      {
        provider: "cloudbase",
        issuer: "https://fictional-env.api.tcloudbasegateway.com",
        subject: "fictional-sub-001",
      },
    ],
    ...overrides,
  };
}

function createMocks(claimed: ClaimedDeletionTask = makeClaimedTask()) {
  const repo: DeletionWorkerRepositoryPort = {
    listDueCandidates: vi.fn(async () => [DELETION_ID]),
    claimTask: vi.fn(async () => claimed),
    markUpstreamDispatched: vi.fn(async (fencing) => ({
      deletionId: fencing.deletionId,
      state: "processing" as const,
      upstreamStatus: "delete_dispatched" as const,
      taskVersion: String(BigInt(fencing.expectedVersion) + BigInt(1)),
    })),
    markReconciliationRequired: vi.fn(async (input) => ({
      deletionId: input.deletionId,
      state: "reconciliation_required" as const,
      upstreamStatus: "reconciliation_required" as const,
      lastErrorCategory: input.errorCategory,
      taskVersion: String(BigInt(input.expectedVersion) + BigInt(1)),
    })),
    scheduleRetry: vi.fn(async (input) => ({
      deletionId: input.deletionId,
      state: "retry_wait" as const,
      nextAttemptAt: input.nextRetryAt,
      lastErrorCategory: input.errorCategory,
      taskVersion: String(BigInt(input.expectedVersion) + BigInt(1)),
    })),
    markFailed: vi.fn(async (input) => ({
      deletionId: input.deletionId,
      state: "failed" as const,
      lastErrorCategory: input.errorCategory,
      taskVersion: String(BigInt(input.expectedVersion) + BigInt(1)),
    })),
    finalizeLocalDeletion: vi.fn(async (fencing) => ({
      deletionId: fencing.deletionId,
      state: "completed" as const,
      upstreamStatus: "verified_deleted" as const,
      completedAt: "2026-12-26 03:00:05+00",
      taskVersion: String(BigInt(fencing.expectedVersion) + BigInt(1)),
    })),
  };

  const upstream: CloudBaseUpstreamDeletionPort = {
    deleteUsers: vi.fn(async () => ({
      requestId: "req-del-1",
      allSucceeded: true,
      failedCount: 0,
    })),
    describeUserExists: vi.fn(async () => ({
      requestId: "req-desc-1",
      exists: false,
      matchedCount: 0,
      total: 0,
    })),
  };

  const worker = new AccountDeletionWorkerService(repo, upstream, {
    nowMs: () => FIXED_NOW_MS,
    generateOperationId: () => OPERATION_ID,
    random: () => 0.5,
    jitterRatio: 0.15,
    leaseSeconds: 300,
  });

  return { repo, upstream, worker };
}

describe("Deletion retry backoff schedule", () => {
  it("matches 1m -> 5m -> 15m -> 1h -> 6h -> 24h cap with bounded jitter", () => {
    const exact = (attempt: number) =>
      computeDeletionRetryDelayMs(attempt, { random: () => 0.5 });
    expect(exact(1)).toBe(60_000);
    expect(exact(2)).toBe(300_000);
    expect(exact(3)).toBe(900_000);
    expect(exact(4)).toBe(3_600_000);
    expect(exact(5)).toBe(21_600_000);
    expect(exact(6)).toBe(86_400_000);
    expect(exact(8)).toBe(86_400_000);

    expect(
      computeDeletionRetryDelayMs(1, { jitterRatio: 0.15, random: () => 0 }),
    ).toBe(51_000);
    expect(
      computeDeletionRetryDelayMs(1, { jitterRatio: 0.15, random: () => 1 }),
    ).toBe(69_000);
    expect(computeNextRetryAtIso(FIXED_NOW_MS, 1, { random: () => 0.5 })).toBe(
      "2026-12-26T03:01:00.000Z",
    );
  });
});

describe("AccountDeletionWorkerService orchestration (offline)", () => {
  it("executes claim -> markUpstreamDispatched -> DeleteUsers -> DescribeUserList -> finalizeLocalDeletion in strict order", async () => {
    const events: string[] = [];
    const { repo, upstream, worker } = createMocks(
      makeClaimedTask({
        identities: [
          {
            provider: "cloudbase",
            issuer: "https://fictional-env.api.tcloudbasegateway.com",
            subject: "fictional-sub-001",
          },
          {
            provider: "cloudbase",
            issuer: "https://fictional-env.api.tcloudbasegateway.com",
            subject: "fictional-sub-001",
          },
        ],
      }),
    );

    vi.mocked(repo.markUpstreamDispatched).mockImplementation(async (f) => {
      events.push("markUpstreamDispatched");
      return {
        deletionId: f.deletionId,
        state: "processing",
        upstreamStatus: "delete_dispatched",
        taskVersion: "3",
      };
    });
    vi.mocked(upstream.deleteUsers).mockImplementation(async () => {
      events.push("deleteUsers");
      return { requestId: "req-1", allSucceeded: true, failedCount: 0 };
    });
    vi.mocked(upstream.describeUserExists).mockImplementation(async () => {
      events.push("describeUserExists");
      return { requestId: "req-2", exists: false, matchedCount: 0, total: 0 };
    });
    vi.mocked(repo.finalizeLocalDeletion).mockImplementation(async (f) => {
      events.push(`finalize:v${f.expectedVersion}`);
      return {
        deletionId: f.deletionId,
        state: "completed",
        upstreamStatus: "verified_deleted",
        completedAt: "2026-12-26 03:00:05+00",
        taskVersion: "4",
      };
    });

    const batch = await worker.runOnce();
    expect(batch).toEqual({
      scanned: 1,
      results: [
        {
          deletionId: DELETION_ID,
          outcome: "completed",
          taskVersion: "4",
        },
      ],
    });
    expect(events).toEqual([
      "markUpstreamDispatched",
      "deleteUsers",
      "describeUserExists",
      "finalize:v3",
    ]);
    expect(upstream.deleteUsers).toHaveBeenCalledWith(
      { userIds: ["fictional-sub-001"] },
      { signal: undefined },
    );
    expect(JSON.stringify(batch)).not.toContain("fictional-sub-001");
  });

  it("never re-sends DeleteUsers when reclaiming a delete_dispatched task (verifies via DescribeUserList only)", async () => {
    const { repo, upstream, worker } = createMocks(
      makeClaimedTask({ upstreamStatus: "delete_dispatched", attemptCount: 2 }),
    );

    const outcome = await worker.processTask(DELETION_ID);
    expect(outcome).toEqual({
      deletionId: DELETION_ID,
      outcome: "completed",
      taskVersion: "3",
    });
    expect(repo.markUpstreamDispatched).not.toHaveBeenCalled();
    expect(upstream.deleteUsers).not.toHaveBeenCalled();
    expect(upstream.describeUserExists).toHaveBeenCalledTimes(1);
    expect(repo.finalizeLocalDeletion).toHaveBeenCalledWith({
      deletionId: DELETION_ID,
      expectedVersion: "2",
      expectedLeaseEpoch: "1",
      operationId: OPERATION_ID,
    });
  });

  it("finalizes directly without upstream calls when upstreamStatus is already verified_deleted", async () => {
    const { repo, upstream, worker } = createMocks(
      makeClaimedTask({ upstreamStatus: "verified_deleted" }),
    );

    const outcome = await worker.processTask(DELETION_ID);
    expect(outcome.outcome).toBe("completed");
    expect(repo.markUpstreamDispatched).not.toHaveBeenCalled();
    expect(upstream.deleteUsers).not.toHaveBeenCalled();
    expect(upstream.describeUserExists).not.toHaveBeenCalled();
    expect(repo.finalizeLocalDeletion).toHaveBeenCalledTimes(1);
  });

  it("routes DeleteUsers timeout, partial failure, and DescribeUserList mismatch to reconciliation_required", async () => {
    const timeoutFixture = createMocks();
    vi.mocked(timeoutFixture.upstream.deleteUsers).mockRejectedValueOnce(
      new CloudBaseCamError("CAM_UPSTREAM_TIMEOUT", "reconciliation_required"),
    );
    const timeoutOutcome = await timeoutFixture.worker.processTask(DELETION_ID);
    expect(timeoutOutcome).toEqual({
      deletionId: DELETION_ID,
      outcome: "reconciliation_required",
      taskVersion: "4",
      errorCategory: "upstream_timeout",
    });
    expect(timeoutFixture.repo.scheduleRetry).not.toHaveBeenCalled();
    expect(timeoutFixture.repo.finalizeLocalDeletion).not.toHaveBeenCalled();

    const partialFixture = createMocks();
    vi.mocked(partialFixture.upstream.deleteUsers).mockResolvedValueOnce({
      requestId: "req-partial",
      allSucceeded: false,
      failedCount: 1,
    });
    const partialOutcome = await partialFixture.worker.processTask(DELETION_ID);
    expect(partialOutcome).toMatchObject({
      outcome: "reconciliation_required",
      errorCategory: "upstream_reconciliation_mismatch",
    });
    expect(partialFixture.repo.finalizeLocalDeletion).not.toHaveBeenCalled();

    const stillExistsFixture = createMocks();
    vi.mocked(
      stillExistsFixture.upstream.describeUserExists,
    ).mockResolvedValueOnce({
      requestId: "req-still-there",
      exists: true,
      matchedCount: 1,
      total: 1,
    });
    const mismatchOutcome =
      await stillExistsFixture.worker.processTask(DELETION_ID);
    expect(mismatchOutcome).toMatchObject({
      outcome: "reconciliation_required",
      errorCategory: "upstream_reconciliation_mismatch",
    });
    expect(
      stillExistsFixture.repo.finalizeLocalDeletion,
    ).not.toHaveBeenCalled();
  });

  it("schedules retry for rate limits and surfaces failed when retry budget is exhausted or auth fails", async () => {
    const rateFixture = createMocks(makeClaimedTask({ attemptCount: 2 }));
    vi.mocked(rateFixture.upstream.deleteUsers).mockRejectedValueOnce(
      new CloudBaseCamError("CAM_RATE_LIMITED", "retry_wait"),
    );
    const rateOutcome = await rateFixture.worker.processTask(DELETION_ID);
    expect(rateOutcome).toEqual({
      deletionId: DELETION_ID,
      outcome: "retry_scheduled",
      taskVersion: "4",
      errorCategory: "upstream_rate_limited",
    });
    expect(rateFixture.repo.scheduleRetry).toHaveBeenCalledWith({
      deletionId: DELETION_ID,
      expectedVersion: "3",
      expectedLeaseEpoch: "1",
      operationId: OPERATION_ID,
      nextRetryAt: "2026-12-26T03:05:00.000Z",
      errorCategory: "upstream_rate_limited",
    });

    const exhaustedFixture = createMocks(makeClaimedTask({ attemptCount: 9 }));
    vi.mocked(exhaustedFixture.upstream.deleteUsers).mockRejectedValueOnce(
      new CloudBaseCamError("CAM_RATE_LIMITED", "retry_wait"),
    );
    vi.mocked(exhaustedFixture.repo.scheduleRetry).mockResolvedValueOnce({
      deletionId: DELETION_ID,
      state: "failed",
      nextAttemptAt: null,
      lastErrorCategory: "retry_budget_exhausted",
      taskVersion: "4",
    });
    const exhaustedOutcome =
      await exhaustedFixture.worker.processTask(DELETION_ID);
    expect(exhaustedOutcome).toEqual({
      deletionId: DELETION_ID,
      outcome: "failed",
      taskVersion: "4",
      errorCategory: "retry_budget_exhausted",
    });

    const authFixture = createMocks();
    vi.mocked(authFixture.upstream.deleteUsers).mockRejectedValueOnce(
      new CloudBaseCamError("CAM_AUTH_OR_PERMISSION", "failed"),
    );
    const authOutcome = await authFixture.worker.processTask(DELETION_ID);
    expect(authOutcome).toEqual({
      deletionId: DELETION_ID,
      outcome: "failed",
      taskVersion: "4",
      errorCategory: "upstream_auth_error",
    });
  });

  it("handles unsupported provider, claim conflict, fencing conflict, and uncertain local commit safely", async () => {
    const badProvider = createMocks(
      makeClaimedTask({
        identities: [
          { provider: "firebase", issuer: "https://securetoken", subject: "x" },
        ],
      }),
    );
    expect(await badProvider.worker.processTask(DELETION_ID)).toMatchObject({
      outcome: "failed",
      errorCategory: "upstream_invalid_config",
    });
    expect(badProvider.upstream.deleteUsers).not.toHaveBeenCalled();

    const claimConflict = createMocks();
    vi.mocked(claimConflict.repo.claimTask).mockRejectedValueOnce(
      new DeletionRepositoryError("CLAIM_CONFLICT"),
    );
    expect(await claimConflict.worker.processTask(DELETION_ID)).toEqual({
      deletionId: DELETION_ID,
      outcome: "skipped_claim_conflict",
    });

    const fencingConflict = createMocks();
    vi.mocked(
      fencingConflict.repo.markUpstreamDispatched,
    ).mockRejectedValueOnce(new DeletionRepositoryError("FENCING_CONFLICT"));
    expect(await fencingConflict.worker.processTask(DELETION_ID)).toEqual({
      deletionId: DELETION_ID,
      outcome: "fencing_conflict",
    });
    expect(fencingConflict.upstream.deleteUsers).not.toHaveBeenCalled();

    const uncertainCommit = createMocks();
    vi.mocked(uncertainCommit.repo.finalizeLocalDeletion).mockRejectedValueOnce(
      new DeletionRepositoryError("DATABASE_ERROR"),
    );
    expect(await uncertainCommit.worker.processTask(DELETION_ID)).toEqual({
      deletionId: DELETION_ID,
      outcome: "local_commit_uncertain",
      errorCategory: "local_commit_uncertain",
    });
  });

  it("enforces server-only isolation", () => {
    const source = readFileSync(
      "src/server/deletion/deletion-worker-service.ts",
      "utf8",
    );
    expect(source.startsWith('import "server-only";')).toBe(true);
  });
});
