import "server-only";
import { z } from "zod";
import type {
  CloudBaseAuthRateLimiter,
  CloudBaseRateLimitContext,
} from "../providers/cloudbase";
import type { CloudBaseAuthConfig } from "../providers/config";
import type { AuthSql } from "../storage/model";
import { ChinaAuthError, ChinaRequestSecurity } from "./security";

const contextSchema = z
  .object({
    addressKey: z.string().regex(/^[a-f0-9]{64}$/),
    networkKey: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export class PostgresEmailRateLimiter implements CloudBaseAuthRateLimiter {
  constructor(
    private readonly sql: AuthSql,
    private readonly config: CloudBaseAuthConfig,
    private readonly security: ChinaRequestSecurity,
  ) {}
  context(email: string, trustedNetwork: string): CloudBaseRateLimitContext {
    if (
      !z.email().max(254).safeParse(email).success ||
      !trustedNetwork ||
      trustedNetwork.length > 256
    )
      throw new ChinaAuthError("INVALID");
    return {
      addressKey: this.security.digest("recipient", email.toLowerCase()),
      networkKey: this.security.digest("network", trustedNetwork),
    };
  }
  async admitChallenge(
    context: CloudBaseRateLimitContext,
    signal: AbortSignal,
  ): Promise<boolean> {
    const parsed = contextSchema.safeParse(context);
    if (!parsed.success || signal.aborted) throw new ChinaAuthError("INVALID");
    for (const [key, purpose, cap] of [
      [
        this.security.digest("challenge-network", context.networkKey),
        "network",
        30,
      ],
      [
        this.security.digest("challenge-global", this.config.environmentId),
        "global",
        500,
      ],
    ] as const) {
      const allowed = await this.sql.call(
        "gateway",
        "consume_limit",
        [Buffer.from(key, "hex"), purpose, 3600, cap],
        signal,
      );
      if (typeof allowed !== "boolean") throw new ChinaAuthError("UNAVAILABLE");
      if (!allowed) return false;
    }
    return true;
  }
  async consume(
    request: Parameters<CloudBaseAuthRateLimiter["consume"]>[0],
    signal: AbortSignal,
  ): Promise<boolean> {
    if (
      signal.aborted ||
      request.environmentId !== this.config.environmentId ||
      request.clientId !== this.config.clientId ||
      !contextSchema.safeParse({
        addressKey: request.addressKey,
        networkKey: request.networkKey,
      }).success ||
      !["email_send", "email_verify", "email_login"].includes(request.operation)
    )
      throw new ChinaAuthError("INVALID");
    const limits = {
      email_send: 5,
      email_verify: 20,
      email_login: 10,
    } as const;
    const buckets = [
      [request.addressKey, request.operation, limits[request.operation]],
      [
        this.security.digest(
          `network:${request.operation}`,
          request.networkKey,
        ),
        "network",
        30,
      ],
      [
        this.security.digest(
          `client:${request.operation}`,
          this.config.clientId,
        ),
        "client",
        200,
      ],
      [
        this.security.digest(
          `global:${request.operation}`,
          this.config.environmentId,
        ),
        "global",
        500,
      ],
    ] as const;
    for (const [key, purpose, cap] of buckets) {
      // Each result is committed before denial is returned, preserving rejected counts.
      const allowed = await this.sql.call(
        "gateway",
        "consume_limit",
        [Buffer.from(key, "hex"), purpose, 3600, cap],
        signal,
      );
      if (typeof allowed !== "boolean") throw new ChinaAuthError("UNAVAILABLE");
      if (!allowed) return false;
    }
    return true;
  }
}
