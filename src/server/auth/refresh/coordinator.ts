import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  preciseInstantSchema,
  type PreciseInstant,
} from "@/server/data/contracts/shared";
import {
  checked,
  SessionStorageError,
  tokensSchema,
  type SessionTokens,
} from "../storage/model";
import {
  PostgresSessionRepository,
  type StoredCredentials,
} from "../storage/session-repository";

// Only an upstream adapter that verifies refreshed identity may implement this.
// This phase injects fakes; no CloudBase HTTP implementation/default exists.
export interface VerifiedRefreshProvider {
  refresh(
    refreshToken: string,
    signal: AbortSignal,
  ): Promise<{
    tokens: SessionTokens;
    subject: string;
    issuer: string;
    clientId: string;
    accessExpiresAt: PreciseInstant;
  }>;
}
const responseSchema = z
  .object({
    tokens: tokensSchema,
    subject: z.string().min(1),
    issuer: z.string().min(1),
    clientId: z.string().min(1),
    accessExpiresAt: preciseInstantSchema,
  })
  .strict();
export class RefreshCoordinator {
  constructor(
    private readonly repository: Pick<
      PostgresSessionRepository,
      "claim" | "invalidate" | "decrypt" | "complete" | "credentials"
    >,
    private readonly provider: VerifiedRefreshProvider,
    private readonly timeoutMs = 10000,
  ) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000)
      throw new SessionStorageError("CONFIGURATION");
  }
  async refresh(
    handle: string,
    signal?: AbortSignal,
  ): Promise<StoredCredentials> {
    if (signal?.aborted) throw new SessionStorageError("TIMEOUT");
    const operationId = randomUUID();
    let prior: StoredCredentials;
    try {
      prior = await this.repository.claim(handle, operationId);
    } catch (error) {
      if (
        error instanceof SessionStorageError &&
        error.code === "OUTCOME_UNKNOWN"
      )
        await this.repository.invalidate(handle).catch(() => {});
      throw error;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const cancelled = new Promise<never>((_, reject) => {
        onAbort = () => reject(new SessionStorageError("TIMEOUT"));
        controller.signal.addEventListener("abort", onAbort, { once: true });
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(abort, this.timeoutMs);
        if (signal?.aborted) abort();
      });
      const value = await Promise.race([
        cancelled,
        Promise.resolve().then(() => {
          if (controller.signal.aborted)
            throw new SessionStorageError("TIMEOUT");
          return this.provider.refresh(
            this.repository.decrypt(handle, prior).refreshToken,
            controller.signal,
          );
        }),
      ]);
      const response = checked(responseSchema, value);
      if (controller.signal.aborted) throw new SessionStorageError("TIMEOUT");
      if (
        response.subject !== prior.subject ||
        response.issuer !== prior.issuer ||
        response.clientId !== prior.clientId ||
        response.accessExpiresAt.seconds <= Math.floor(Date.now() / 1000)
      )
        throw new SessionStorageError("REJECTED");
      try {
        const completed = await this.repository.complete(
          handle,
          operationId,
          prior,
          response.tokens,
          response.accessExpiresAt,
        );
        if (controller.signal.aborted) throw new SessionStorageError("TIMEOUT");
        return completed;
      } catch (error) {
        if (
          error instanceof SessionStorageError &&
          error.code === "OUTCOME_UNKNOWN"
        ) {
          const receipt = await this.repository.credentials(handle);
          if (
            !controller.signal.aborted &&
            receipt.refreshState === "idle" &&
            receipt.lastCompletedOperation === operationId &&
            receipt.generation === (BigInt(prior.generation) + 1n).toString()
          )
            return receipt;
        }
        throw error;
      }
    } catch (error) {
      // Invalidation failure is not success: no token is returned, no HTTP retry.
      await this.repository.invalidate(handle).catch(() => {});
      if (error instanceof SessionStorageError) throw error;
      throw new SessionStorageError("UNAVAILABLE");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
    }
  }
}
