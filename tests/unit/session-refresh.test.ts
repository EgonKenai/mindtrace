import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { RefreshCoordinator } from "@/server/auth/refresh/coordinator";
import { SessionStorageError } from "@/server/auth/storage/model";
import type {
  StoredCredentials,
  PostgresSessionRepository,
} from "@/server/auth/storage/session-repository";

function setup() {
  const row: StoredCredentials = {
    appUserId: "fictional",
    subject: "fictional-subject",
    issuer: "cloudbase:ap-shanghai:fictional",
    environmentId: "fictional",
    clientId: "fictional-client",
    sessionId: randomUUID(),
    identityId: randomUUID(),
    version: "1",
    authenticatedAt: "2026-01-01 00:00:00+00",
    absoluteExpiresAt: "2026-01-08 00:00:00+00",
    idleExpiresAt: "2026-01-02 00:00:00+00",
    ciphertext: "ab",
    nonce: "ab".repeat(12),
    tag: "ab".repeat(16),
    keyVersion: "v1",
    tokenFingerprint: "ab".repeat(32),
    accessExpiresAt: "2026-01-02 00:00:00+00",
    generation: "0",
    envelopeVersion: "1",
    refreshState: "in_flight",
    operationId: null,
    lastCompletedOperation: null,
  };
  const repository = {
    claim: vi.fn<PostgresSessionRepository["claim"]>().mockResolvedValue(row),
    invalidate: vi
      .fn<PostgresSessionRepository["invalidate"]>()
      .mockResolvedValue(),
    decrypt: vi.fn<PostgresSessionRepository["decrypt"]>().mockReturnValue({
      accessToken: "synthetic-old",
      refreshToken: "synthetic-refresh",
    }),
    complete: vi
      .fn<PostgresSessionRepository["complete"]>()
      .mockResolvedValue({ ...row, refreshState: "idle", generation: "1" }),
    credentials: vi.fn<PostgresSessionRepository["credentials"]>(),
  };
  const value = {
    tokens: { accessToken: "synthetic-new", refreshToken: "synthetic-rotated" },
    subject: row.subject,
    issuer: row.issuer,
    clientId: row.clientId,
    accessExpiresAt: {
      seconds: Math.floor(Date.now() / 1000) + 3600,
      nanoseconds: 0,
    },
  };
  const provider = { refresh: vi.fn().mockResolvedValue(value) };
  return {
    row,
    repository,
    value,
    provider,
    coordinator: new RefreshCoordinator(repository, provider, 100),
  };
}
afterEach(() => vi.useRealTimers());
it("claims before one external request, then completes; never retries upstream", async () => {
  const s = setup();
  await s.coordinator.refresh("handle");
  expect(s.provider.refresh).toHaveBeenCalledTimes(1);
  expect(s.repository.complete).toHaveBeenCalledTimes(1);
  expect(s.repository.claim.mock.invocationCallOrder[0]).toBeLessThan(
    s.provider.refresh.mock.invocationCallOrder[0],
  );
  expect(s.provider.refresh.mock.invocationCallOrder[0]).toBeLessThan(
    s.repository.complete.mock.invocationCallOrder[0],
  );
  expect(s.repository.invalidate).not.toHaveBeenCalled();
});
it("loser of refresh claim makes zero HTTP calls and does not revoke winner", async () => {
  const s = setup();
  s.repository.claim.mockRejectedValue(new SessionStorageError("CONFLICT"));
  await expect(s.coordinator.refresh("handle")).rejects.toThrow("CONFLICT");
  expect(s.provider.refresh).not.toHaveBeenCalled();
  expect(s.repository.invalidate).not.toHaveBeenCalled();
});
it("claim commit uncertainty never sends old refresh token", async () => {
  const s = setup();
  s.repository.claim.mockRejectedValue(
    new SessionStorageError("OUTCOME_UNKNOWN"),
  );
  await expect(s.coordinator.refresh("handle")).rejects.toThrow(
    "OUTCOME_UNKNOWN",
  );
  expect(s.provider.refresh).not.toHaveBeenCalled();
  expect(s.repository.invalidate).toHaveBeenCalledOnce();
});
it("timeout aborts and revokes; late upstream completion is never stored", async () => {
  vi.useFakeTimers();
  const s = setup();
  let resolve!: (value: unknown) => void;
  s.provider.refresh.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const pending = expect(s.coordinator.refresh("handle")).rejects.toThrow(
    "TIMEOUT",
  );
  await vi.advanceTimersByTimeAsync(101);
  await pending;
  resolve(s.value);
  await Promise.resolve();
  expect(s.repository.invalidate).toHaveBeenCalledOnce();
  expect(s.repository.complete).not.toHaveBeenCalled();
  expect(s.provider.refresh.mock.calls[0][1].aborted).toBe(true);
});
it.each(["subject", "issuer", "clientId"] as const)(
  "rejects refreshed %s substitution",
  async (key) => {
    const s = setup();
    s.provider.refresh.mockResolvedValue({ ...s.value, [key]: "foreign" });
    await expect(s.coordinator.refresh("handle")).rejects.toThrow("REJECTED");
    expect(s.repository.complete).not.toHaveBeenCalled();
    expect(s.repository.invalidate).toHaveBeenCalledOnce();
  },
);
it("logout/deletion fence rejects completion without restoring a session", async () => {
  const s = setup();
  s.repository.complete.mockRejectedValue(new SessionStorageError("REJECTED"));
  await expect(s.coordinator.refresh("handle")).rejects.toThrow("REJECTED");
  expect(s.provider.refresh).toHaveBeenCalledOnce();
  expect(s.repository.invalidate).toHaveBeenCalledOnce();
});
it("reconciles only matching committed operation receipt without another upstream call", async () => {
  const s = setup();
  s.repository.complete.mockRejectedValue(
    new SessionStorageError("OUTCOME_UNKNOWN"),
  );
  s.repository.credentials.mockImplementation(async () => ({
    ...s.row,
    refreshState: "idle",
    generation: "1",
    lastCompletedOperation: s.repository.claim.mock.calls[0][1],
  }));
  expect((await s.coordinator.refresh("handle")).generation).toBe("1");
  expect(s.provider.refresh).toHaveBeenCalledOnce();
  expect(s.repository.invalidate).not.toHaveBeenCalled();
});
it("unknown database result without matching receipt fails closed even if invalidation fails", async () => {
  const s = setup();
  s.repository.complete.mockRejectedValue(
    new SessionStorageError("OUTCOME_UNKNOWN"),
  );
  s.repository.credentials.mockResolvedValue({
    ...s.row,
    refreshState: "idle",
    generation: "1",
    lastCompletedOperation: randomUUID(),
  });
  s.repository.invalidate.mockRejectedValue(
    new Error("synthetic-secret-not-for-logs"),
  );
  await expect(s.coordinator.refresh("handle")).rejects.toThrow(
    "OUTCOME_UNKNOWN",
  );
  expect(s.provider.refresh).toHaveBeenCalledOnce();
});
it("strips arbitrary upstream exceptions and emits no secret logs", async () => {
  const s = setup();
  const log = vi.spyOn(console, "log"),
    error = vi.spyOn(console, "error");
  s.provider.refresh.mockRejectedValue(
    new Error("synthetic-refresh synthetic-secret"),
  );
  await expect(s.coordinator.refresh("handle")).rejects.toThrow(
    /^UNAVAILABLE$/,
  );
  expect(log).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
it("pre-cancelled requests never claim or call upstream", async () => {
  const s = setup();
  await expect(
    s.coordinator.refresh("handle", AbortSignal.abort()),
  ).rejects.toThrow("TIMEOUT");
  expect(s.repository.claim).not.toHaveBeenCalled();
  expect(s.provider.refresh).not.toHaveBeenCalled();
});
