import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  appUserIdSchema,
  type UserScope,
} from "@/server/data/contracts/shared";
import {
  DeletionRepositoryError,
  PostgresAccountDeletionGatewayRepository,
  PostgresDeletionWorkerRepository,
  type DeletionQueryExecutor,
  type DeletionQueryResult,
} from "@/server/deletion/postgres-deletion-repository";

const VALID_USER_SCOPE: UserScope = {
  appUserId: appUserIdSchema.parse("01234567-89ab-4cde-8f01-23456789abcd"),
};
const VALID_DELETION_ID = "11111111-2222-4333-8444-555555555555";
const VALID_OPERATION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function createMockExecutor(results: Array<DeletionQueryResult | Error>): {
  executor: DeletionQueryExecutor;
  queryMock: ReturnType<typeof vi.fn>;
} {
  const queue = [...results];
  const queryMock = vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error("unexpected mock SQL query");
    if (next instanceof Error) throw next;
    return next;
  });
  return {
    executor: { query: queryMock } as unknown as DeletionQueryExecutor,
    queryMock,
  };
}

describe("PostgresAccountDeletionGatewayRepository (offline)", () => {
  it("calls request_deletion, cancel_deletion, and get_account_deletion_status with exact 0005 contracts", async () => {
    const { executor, queryMock } = createMockExecutor([
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
              state: "requested",
              requestedAt: "2026-11-26 03:00:00+00",
              scheduledAt: "2026-12-26 03:00:00+00",
              taskVersion: "1",
            },
          },
        ],
      },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              hasActiveRequest: true,
              deletionId: VALID_DELETION_ID,
              state: "requested",
              requestedAt: "2026-11-26 03:00:00+00",
              scheduledAt: "2026-12-26 03:00:00+00",
              taskVersion: "1",
              canCancel: true,
            },
          },
        ],
      },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
              state: "cancelled",
              cancelledAt: "2026-11-26 03:05:00+00",
              taskVersion: "2",
            },
          },
        ],
      },
      {
        rowCount: 1,
        rows: [{ payload: { hasActiveRequest: false } }],
      },
    ]);

    const repo = new PostgresAccountDeletionGatewayRepository(executor);

    const requested = await repo.requestDeletion(VALID_USER_SCOPE);
    expect(requested).toEqual({
      deletionId: VALID_DELETION_ID,
      state: "requested",
      requestedAt: "2026-11-26 03:00:00+00",
      scheduledAt: "2026-12-26 03:00:00+00",
      taskVersion: "1",
    });

    const activeStatus = await repo.getAccountDeletionStatus(VALID_USER_SCOPE);
    expect(activeStatus).toMatchObject({
      hasActiveRequest: true,
      deletionId: VALID_DELETION_ID,
      canCancel: true,
    });

    const cancelled = await repo.cancelDeletion(
      VALID_USER_SCOPE,
      VALID_DELETION_ID,
    );
    expect(cancelled).toEqual({
      deletionId: VALID_DELETION_ID,
      state: "cancelled",
      cancelledAt: "2026-11-26 03:05:00+00",
      taskVersion: "2",
    });

    const emptyStatus = await repo.getAccountDeletionStatus(VALID_USER_SCOPE);
    expect(emptyStatus).toEqual({ hasActiveRequest: false });

    expect(queryMock).toHaveBeenNthCalledWith(
      1,
      "SELECT mindtrace_deletion.request_deletion($1::mindtrace.app_user_id) AS payload",
      [VALID_USER_SCOPE.appUserId],
    );
    expect(queryMock).toHaveBeenNthCalledWith(
      2,
      "SELECT mindtrace_deletion.get_account_deletion_status($1::mindtrace.app_user_id) AS payload",
      [VALID_USER_SCOPE.appUserId],
    );
    expect(queryMock).toHaveBeenNthCalledWith(
      3,
      "SELECT mindtrace_deletion.cancel_deletion($1::mindtrace.app_user_id, $2::uuid) AS payload",
      [VALID_USER_SCOPE.appUserId, VALID_DELETION_ID],
    );
  });

  it("rejects malformed scope or deletionId before issuing SQL", async () => {
    const { executor, queryMock } = createMockExecutor([]);
    const repo = new PostgresAccountDeletionGatewayRepository(executor);

    await expect(
      repo.requestDeletion({ appUserId: "" as never }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      repo.cancelDeletion(VALID_USER_SCOPE, "not-a-uuid"),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(queryMock).not.toHaveBeenCalled();
  });
});

describe("PostgresDeletionWorkerRepository (offline)", () => {
  const fencing = {
    deletionId: VALID_DELETION_ID,
    expectedVersion: "2",
    expectedLeaseEpoch: "1",
    operationId: VALID_OPERATION_ID,
  } as const;

  it("executes full worker lifecycle functions with strict schema validation", async () => {
    const { executor, queryMock } = createMockExecutor([
      {
        rowCount: 1,
        rows: [{ deletion_id: VALID_DELETION_ID }],
      },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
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
            },
          },
        ],
      },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
              state: "processing",
              upstreamStatus: "delete_dispatched",
              taskVersion: "3",
            },
          },
        ],
      },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
              state: "completed",
              upstreamStatus: "verified_deleted",
              completedAt: "2026-12-26 03:01:00+00",
              taskVersion: "4",
            },
          },
        ],
      },
    ]);

    const repo = new PostgresDeletionWorkerRepository(executor);

    const due = await repo.listDueCandidates(25);
    expect(due).toEqual([VALID_DELETION_ID]);

    const claimed = await repo.claimTask({
      deletionId: VALID_DELETION_ID,
      operationId: VALID_OPERATION_ID,
      leaseSeconds: 300,
    });
    expect(claimed.attemptCount).toBe(1);
    expect(claimed.identities).toHaveLength(1);
    expect(claimed.identities[0].subject).toBe("fictional-sub-001");

    const dispatched = await repo.markUpstreamDispatched(fencing);
    expect(dispatched.upstreamStatus).toBe("delete_dispatched");
    expect(dispatched.taskVersion).toBe("3");

    const finalized = await repo.finalizeLocalDeletion({
      ...fencing,
      expectedVersion: "3",
    });
    expect(finalized.state).toBe("completed");
    expect(finalized.upstreamStatus).toBe("verified_deleted");

    expect(queryMock).toHaveBeenNthCalledWith(
      1,
      "SELECT deletion_id FROM mindtrace_deletion.list_due_candidates($1::integer)",
      [25],
    );
    expect(queryMock).toHaveBeenNthCalledWith(
      2,
      "SELECT mindtrace_deletion.claim_task($1::uuid, $2::uuid, $3::integer) AS payload",
      [VALID_DELETION_ID, VALID_OPERATION_ID, 300],
    );
    expect(queryMock).toHaveBeenNthCalledWith(
      3,
      "SELECT mindtrace_deletion.mark_upstream_dispatched($1::uuid, $2::bigint, $3::bigint, $4::uuid) AS payload",
      [VALID_DELETION_ID, "2", "1", VALID_OPERATION_ID],
    );
    expect(queryMock).toHaveBeenNthCalledWith(
      4,
      "SELECT mindtrace_deletion.finalize_local_deletion($1::uuid, $2::bigint, $3::bigint, $4::uuid) AS payload",
      [VALID_DELETION_ID, "3", "1", VALID_OPERATION_ID],
    );
  });

  it("supports markReconciliationRequired, scheduleRetry (retry_wait & failed), and markFailed", async () => {
    const { executor } = createMockExecutor([
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
              state: "reconciliation_required",
              upstreamStatus: "reconciliation_required",
              lastErrorCategory: "upstream_timeout",
              taskVersion: "3",
            },
          },
        ],
      },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
              state: "retry_wait",
              nextAttemptAt: "2026-12-26 03:10:00+00",
              lastErrorCategory: "upstream_rate_limited",
              taskVersion: "3",
            },
          },
        ],
      },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
              state: "failed",
              nextAttemptAt: null,
              lastErrorCategory: "retry_budget_exhausted",
              taskVersion: "3",
            },
          },
        ],
      },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              deletionId: VALID_DELETION_ID,
              state: "failed",
              lastErrorCategory: "upstream_auth_error",
              taskVersion: "3",
            },
          },
        ],
      },
    ]);

    const repo = new PostgresDeletionWorkerRepository(executor);

    const recon = await repo.markReconciliationRequired({
      ...fencing,
      errorCategory: "upstream_timeout",
    });
    expect(recon.state).toBe("reconciliation_required");

    const retryWait = await repo.scheduleRetry({
      ...fencing,
      nextRetryAt: "2026-12-26T03:10:00.000Z",
      errorCategory: "upstream_rate_limited",
    });
    expect(retryWait.state).toBe("retry_wait");
    expect(retryWait.nextAttemptAt).toBe("2026-12-26 03:10:00+00");

    const exhausted = await repo.scheduleRetry({
      ...fencing,
      nextRetryAt: "2026-12-26T03:10:00.000Z",
      errorCategory: "upstream_rate_limited",
    });
    expect(exhausted.state).toBe("failed");
    expect(exhausted.nextAttemptAt).toBeNull();
    expect(exhausted.lastErrorCategory).toBe("retry_budget_exhausted");

    const failed = await repo.markFailed({
      ...fencing,
      errorCategory: "upstream_auth_error",
    });
    expect(failed.state).toBe("failed");
    expect(failed.lastErrorCategory).toBe("upstream_auth_error");
  });

  it("rejects out-of-range limits, leaseSeconds, invalid bigint fencing, and unknown error categories", async () => {
    const { executor, queryMock } = createMockExecutor([]);
    const repo = new PostgresDeletionWorkerRepository(executor);

    await expect(repo.listDueCandidates(0)).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
    await expect(repo.listDueCandidates(101)).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
    await expect(
      repo.claimTask({
        deletionId: VALID_DELETION_ID,
        operationId: VALID_OPERATION_ID,
        leaseSeconds: 29,
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      repo.markUpstreamDispatched({
        ...fencing,
        expectedVersion: "0",
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      repo.scheduleRetry({
        ...fencing,
        nextRetryAt: "not-a-timestamp",
        errorCategory: "upstream_rate_limited",
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      repo.markFailed({
        ...fencing,
        errorCategory: "raw_unlisted_error" as never,
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(queryMock).not.toHaveBeenCalled();
  });
});

describe("SQL error mapping, strict response rejection, and zero-leakage", () => {
  it("maps documented 0005 SQL exceptions and sanitizes arbitrary database errors", async () => {
    const { executor } = createMockExecutor([
      new Error("DELETION_TASK_ALREADY_ACTIVE"),
      new Error("DELETION_FENCING_CONFLICT"),
      new Error(
        `connection refused postgres://secret:pass@127.0.0.1/db user=${VALID_USER_SCOPE.appUserId}`,
      ),
    ]);
    const gateway = new PostgresAccountDeletionGatewayRepository(executor);
    const worker = new PostgresDeletionWorkerRepository(executor);

    await expect(
      gateway.requestDeletion(VALID_USER_SCOPE),
    ).rejects.toMatchObject({
      code: "TASK_ALREADY_ACTIVE",
    });

    await expect(
      worker.markUpstreamDispatched({
        deletionId: VALID_DELETION_ID,
        expectedVersion: "2",
        expectedLeaseEpoch: "1",
        operationId: VALID_OPERATION_ID,
      }),
    ).rejects.toMatchObject({
      code: "FENCING_CONFLICT",
    });

    let unknownErr: unknown;
    try {
      await gateway.getAccountDeletionStatus(VALID_USER_SCOPE);
    } catch (error) {
      unknownErr = error;
    }
    expect(unknownErr).toBeInstanceOf(DeletionRepositoryError);
    expect(unknownErr).toMatchObject({ code: "DATABASE_ERROR" });
    const serialized = `${(unknownErr as Error).message} ${JSON.stringify(unknownErr)}`;
    expect(serialized).not.toContain("secret:pass");
    expect(serialized).not.toContain(VALID_USER_SCOPE.appUserId);
  });

  it("rejects malformed or extra-key JSONB responses fail-closed", async () => {
    const { executor } = createMockExecutor([
      { rowCount: 0, rows: [] },
      {
        rowCount: 1,
        rows: [
          {
            payload: {
              hasActiveRequest: false,
              unexpectedLeak: "fictional@example.invalid",
            },
          },
        ],
      },
    ]);
    const gateway = new PostgresAccountDeletionGatewayRepository(executor);

    await expect(
      gateway.getAccountDeletionStatus(VALID_USER_SCOPE),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    await expect(
      gateway.getAccountDeletionStatus(VALID_USER_SCOPE),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("enforces server-only and calls only mindtrace_deletion controlled functions (no direct table SQL)", () => {
    const source = readFileSync(
      "src/server/deletion/postgres-deletion-repository.ts",
      "utf8",
    );
    expect(source.startsWith('import "server-only";')).toBe(true);
    expect(source).not.toMatch(/FROM\s+mindtrace_deletion\.tasks/i);
    expect(source).not.toMatch(/UPDATE\s+mindtrace_deletion\.tasks/i);
    expect(source).not.toMatch(/DELETE\s+FROM\s+mindtrace\.accounts/i);
  });
});
