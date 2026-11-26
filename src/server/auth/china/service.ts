import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  accountDefaultsSchema,
  evaluateConsentAccess,
  type AccountRepository,
} from "@/server/data/contracts/account";
import type { IdentityRepository } from "@/server/data/contracts/identity";
import { userScopeSchema } from "@/server/data/contracts/shared";
import {
  verifiedAuthIdentitySchema,
  AuthProviderError,
} from "../providers/contracts";
import {
  validateAuthConfig,
  type CloudBaseAuthConfig,
} from "../providers/config";
import type {
  CloudBaseEmailRegistrationAdapter,
  CloudBaseRateLimitContext,
} from "../providers/cloudbase";
import type { PostgresSessionRepository } from "../storage/session-repository";
import type {
  PostgresChallengeRepository,
  ChallengeRecord,
} from "./challenge-repository";
import { ChinaAuthError } from "./security";
export const sendInput = z
  .object({
    email: z.email().max(254),
    intent: z.enum(["signin", "signup"]),
    defaults: accountDefaultsSchema,
  })
  .strict();
export const verifyInput = z
  .object({
    challenge: z.string().length(43),
    code: z.string().regex(/^\d{6}$/),
  })
  .strict();
export type ChinaServiceDependencies = {
  provider: CloudBaseEmailRegistrationAdapter;
  challenges: Pick<
    PostgresChallengeRepository,
    "create" | "read" | "advance" | "payload"
  >;
  identities: Pick<IdentityRepository, "provisionChina">;
  accounts: Pick<AccountRepository, "getAccessSnapshot">;
  sessions: Pick<
    PostgresSessionRepository,
    "create" | "read" | "touch" | "revoke"
  >;
  context: (email: string, network: string) => CloudBaseRateLimitContext;
  admit: (
    context: CloudBaseRateLimitContext,
    signal: AbortSignal,
  ) => Promise<boolean>;
};
export class ChinaEmailAuthService {
  readonly config: CloudBaseAuthConfig;
  constructor(
    config: CloudBaseAuthConfig,
    private readonly dependencies: ChinaServiceDependencies,
    private readonly now = () => Math.floor(Date.now() / 1000),
  ) {
    const parsed = validateAuthConfig(config);
    if (
      parsed.provider !== "cloudbase" ||
      dependencies.provider.name !== "cloudbase"
    )
      throw new ChinaAuthError("CONFIGURATION");
    this.config = parsed;
  }
  private async uncertain(record: ChallengeRecord, op: string): Promise<void> {
    await this.dependencies.challenges
      .advance(record, "uncertain", op)
      .catch(() => {});
  }
  async send(
    input: unknown,
    prelogin: string,
    network: string,
    signal?: AbortSignal,
  ): Promise<{ challenge: string }> {
    const parsed = sendInput.safeParse(input);
    if (!parsed.success) throw new ChinaAuthError("INVALID");
    const d = this.dependencies,
      context = d.context(parsed.data.email, network),
      op = randomUUID();
    if (!(await d.admit(context, signal ?? new AbortController().signal)))
      throw new ChinaAuthError("RATE_LIMITED");
    let record = await d.challenges.create(prelogin, context.addressKey, {
      ...parsed.data,
      verificationId: null,
      validUntil: this.now() + 600,
    });
    try {
      record = await d.challenges.advance(record, "sending", op);
      const result = await d.provider.sendEmailCode(
        { email: record.payload.email },
        context,
        { signal },
      );
      if (signal?.aborted) throw new ChinaAuthError("UNAVAILABLE");
      const sent = z
        .object({
          verificationId: z.string().min(1).max(16384),
          expiresIn: z.number().int().min(1).max(86400),
        })
        .strict()
        .safeParse(result);
      if (!sent.success) throw new ChinaAuthError("UNAVAILABLE");
      record = await d.challenges.payload(record, {
        ...record.payload,
        verificationId: sent.data.verificationId,
        validUntil: Math.min(
          record.payload.validUntil,
          this.now() + sent.data.expiresIn,
        ),
      });
      record = await d.challenges.advance(record, "sent", op);
      return { challenge: record.handle };
    } catch (error) {
      await this.uncertain(record, op);
      throw error;
    }
  }
  async finish(
    input: unknown,
    prelogin: string,
    network: string,
    signal?: AbortSignal,
  ) {
    const parsed = verifyInput.safeParse(input);
    if (!parsed.success) throw new ChinaAuthError("INVALID");
    const d = this.dependencies,
      op = randomUUID();
    let record = await d.challenges.read(parsed.data.challenge, prelogin);
    if (
      record.state !== "sent" ||
      !record.payload.verificationId ||
      record.payload.validUntil <= this.now()
    )
      throw new ChinaAuthError("INVALID");
    const context = d.context(record.payload.email, network);
    if (context.addressKey !== record.binding.addressHmac)
      throw new ChinaAuthError("INVALID");
    // Claim failure belongs to the winning request; never invalidate its challenge.
    record = await d.challenges.advance(record, "verifying", op);
    let rejectedCode = false;
    try {
      let verified: Awaited<
        ReturnType<CloudBaseEmailRegistrationAdapter["verifyEmailCode"]>
      >;
      try {
        verified = await d.provider.verifyEmailCode(
          {
            verificationId: record.payload.verificationId!,
            code: parsed.data.code,
          },
          context,
          { signal },
        );
      } catch (error) {
        if (
          error instanceof AuthProviderError &&
          error.code === "AUTH_INVALID_PROOF"
        ) {
          await d.challenges.advance(record, "sent", op);
          rejectedCode = true;
          // Leave the explicit failed-attempt count committed; do not auto resend.
          throw new ChinaAuthError("INVALID");
        }
        throw error;
      }
      if (signal?.aborted || record.payload.validUntil <= this.now())
        throw new ChinaAuthError("UNAVAILABLE");
      record = await d.challenges.advance(record, "authenticating", op);
      const result =
        record.payload.intent === "signup"
          ? await d.provider.signUpWithVerificationToken(
              {
                email: record.payload.email,
                verificationToken: verified.verificationToken,
              },
              context,
              { signal },
            )
          : await d.provider.signInWithVerificationToken(
              { verificationToken: verified.verificationToken },
              context,
              { signal },
            );
      const identity = verifiedAuthIdentitySchema.safeParse(result.identity);
      if (
        signal?.aborted ||
        !identity.success ||
        identity.data.identity.provider !== "cloudbase" ||
        identity.data.identity.issuer !== this.config.issuer ||
        identity.data.expiresAt <= this.now() ||
        identity.data.authenticatedAt > this.now()
      )
        throw new ChinaAuthError("INVALID");
      // Consume FIRST. If provisioning fails, login must restart; never replay OTP.
      await d.challenges.advance(record, "consumed", op);
      const mapping = await d.identities.provisionChina(
        identity.data.identity,
        record.payload.defaults,
      );
      return await d.sessions.create(
        identity.data,
        mapping,
        { accessToken: result.accessToken, refreshToken: result.refreshToken },
        { seconds: identity.data.expiresAt, nanoseconds: 0 },
      );
    } catch (error) {
      if (!rejectedCode) await this.uncertain(record, op);
      throw error;
    }
  }
  async access(handle: string, touch = false) {
    const session = await this.dependencies.sessions.read(handle);
    if (!session) throw new ChinaAuthError("INVALID");
    const scope = userScopeSchema.parse({ appUserId: session.appUserId }),
      snapshot = await this.dependencies.accounts.getAccessSnapshot(scope);
    if (snapshot.account?.status !== "active")
      throw new ChinaAuthError("INVALID");
    if (touch) await this.dependencies.sessions.touch(handle);
    return { session, scope, ...evaluateConsentAccess(snapshot) };
  }
  async logout(handle: string): Promise<void> {
    await this.dependencies.sessions.revoke(handle);
  }
  async authorize(handle: string, requireAi = false) {
    const result = await this.access(handle);
    if (!result.hasProductAccess || (requireAi && !result.hasAiAccess))
      throw new ChinaAuthError("INVALID");
    return result.scope;
  }
}
