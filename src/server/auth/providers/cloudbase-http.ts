import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";

import type {
  CloudBaseAuthRateLimiter,
  CloudBaseEmailAuthAdapter,
  CloudBaseEmailRegistrationAdapter,
  CloudBaseRateLimitContext,
  CloudBaseTokenMetadata,
  CloudBaseTokenMetadataResolver,
} from "./cloudbase";
import {
  readCloudBaseJson,
  type CloudBaseHttpTransport,
} from "./cloudbase-http-transport";
import { validateAuthConfig, type CloudBaseAuthConfig } from "./config";
import {
  AuthProviderError,
  loginProofSchema,
  sanitizeAuthError,
  verifiedAuthIdentitySchema,
  type AuthErrorCode,
  type AuthOperationOptions,
  type CloudBaseLoginProof,
  type VerifiedAuthIdentity,
} from "./contracts";

const secret = z.string().min(1).max(16384).regex(/^\S+$/);
const subject = z.string().min(1).max(512).regex(/^\S+$/);
const duration = z.number().int().min(1).max(86400);
const seconds = z.number().int().min(0).max(253402300799);
const rateContextSchema = z
  .object({
    addressKey: z.string().regex(/^[a-f0-9]{64}$/),
    networkKey: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const metadataSchema = z
  .object({
    tokenFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    environmentId: z.string(),
    clientId: z.string(),
    subject,
    authenticatedAt: seconds,
    expiresAt: seconds,
  })
  .strict()
  .refine((value) => value.authenticatedAt < value.expiresAt);
const introspectionSchema = z.object({
  token_type: z.literal("Bearer"),
  client_id: z.string().min(1),
  sub: subject,
  scope: z.string().min(1).max(1024),
});
const profileSchema = z.object({
  sub: subject,
  status: z.enum(["DEFAULT", "ACTIVE", "PENDING", "BLOCKED"]).optional(),
  internal_user_type: z.string().nullable().optional(),
});
const tokenResponseSchema = z.object({
  token_type: z.literal("Bearer"),
  access_token: secret,
  refresh_token: secret,
  expires_in: duration,
  sub: subject,
  scope: z.string().optional(),
});
const sendResponseSchema = z.object({
  verification_id: secret,
  expires_in: duration,
});
const verificationResponseSchema = z.object({
  verification_token: secret,
  expires_in: duration,
});
const emailInputSchema = z.object({ email: z.email().max(254) }).strict();
const verificationInputSchema = z
  .object({ verificationId: secret, code: z.string().regex(/^\d{6}$/) })
  .strict();
const loginInputSchema = z.object({ verificationToken: secret }).strict();

export interface CloudBaseHttpAuthOptions {
  readonly timeoutMs?: number;
  readonly nowSeconds?: () => number;
  readonly rateLimiter?: CloudBaseAuthRateLimiter;
  readonly tokenMetadata?: CloudBaseTokenMetadataResolver;
}

type Path =
  | "/auth/v1/verification"
  | "/auth/v1/verification/verify"
  | "/auth/v1/signin"
  | "/auth/v1/signup"
  | "/auth/v1/token/introspect"
  | "/auth/v1/user/me";

function parse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: AuthErrorCode,
): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AuthProviderError(code);
  return result.data;
}

function upstreamError(status: number, body: unknown): AuthProviderError {
  const result = z.object({ error: z.string().max(100) }).safeParse(body);
  const code = result.success ? result.data.error : undefined;
  if (
    status === 429 ||
    code === "resource_exhausted" ||
    code === "captcha_required"
  )
    return new AuthProviderError("AUTH_RATE_LIMITED");
  // Do not distinguish nonexistent accounts, wrong OTPs, or disabled accounts.
  if (status >= 500 || status === 402)
    return new AuthProviderError("AUTH_PROVIDER_UNAVAILABLE");
  if (code === "token_expired" || code === "ACCESS_TOKEN_EXPIRED")
    return new AuthProviderError("AUTH_EXPIRED");
  if (code === "token_revoked" || code === "ACCESS_TOKEN_DISABLED")
    return new AuthProviderError("AUTH_REVOKED");
  return new AuthProviderError("AUTH_INVALID_PROOF");
}

export class CloudBaseHttpAuthAdapter
  implements CloudBaseEmailAuthAdapter, CloudBaseEmailRegistrationAdapter
{
  readonly name = "cloudbase" as const;
  private readonly config: CloudBaseAuthConfig;
  private readonly timeoutMs: number;
  private readonly clock: () => number;

  constructor(
    config: CloudBaseAuthConfig,
    private readonly transport: CloudBaseHttpTransport,
    private readonly options: CloudBaseHttpAuthOptions = {},
  ) {
    const checked = validateAuthConfig(config);
    if (checked.provider !== "cloudbase")
      throw new AuthProviderError("AUTH_CONFIGURATION_INVALID");
    this.config = checked;
    this.timeoutMs = parse(
      z.number().int().min(100).max(15000),
      options.timeoutMs ?? 10000,
      "AUTH_CONFIGURATION_INVALID",
    );
    this.clock = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  private now(): number {
    return parse(seconds, this.clock(), "AUTH_CONFIGURATION_INVALID");
  }

  // One deadline covers rate limiting, transport, body reads and all steps in an
  // operation. Abort is best-effort; no timeout implies a remote send was undone.
  private async run<T>(
    options: AuthOperationOptions | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const interrupted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new AuthProviderError("AUTH_TIMEOUT"));
        controller.signal.addEventListener("abort", onAbort, { once: true });
        options?.signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(abort, this.timeoutMs);
        if (options?.signal?.aborted) abort();
      });
      return await Promise.race([
        interrupted,
        Promise.resolve().then(() => {
          this.checkAbort(controller.signal);
          return operation(controller.signal);
        }),
      ]);
    } catch (error) {
      if (controller.signal.aborted)
        throw new AuthProviderError("AUTH_TIMEOUT");
      throw sanitizeAuthError(error);
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", abort);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
    }
  }

  private checkAbort(signal: AbortSignal): void {
    if (signal.aborted) throw new AuthProviderError("AUTH_TIMEOUT");
  }

  private async request(
    path: Path,
    signal: AbortSignal,
    body?: Record<string, string>,
    token?: string,
  ): Promise<unknown> {
    this.checkAbort(signal);
    // Hostname and path are deployment-owned, never taken from request input.
    const url = new URL(
      path,
      `https://${this.config.environmentId}.api.tcloudbasegateway.com`,
    );
    url.searchParams.set("client_id", this.config.clientId);
    const response = await this.transport({
      url: url.toString(),
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal,
    });
    this.checkAbort(signal);
    if (
      response.redirected ||
      (response.url && response.url !== url.toString()) ||
      (response.status >= 300 && response.status < 400)
    )
      throw new AuthProviderError("AUTH_PROVIDER_UNAVAILABLE");
    let value: unknown;
    try {
      value = await readCloudBaseJson(response, signal);
    } catch {
      if (!response.ok) throw upstreamError(response.status, undefined);
      throw new AuthProviderError("AUTH_PROVIDER_UNAVAILABLE");
    }
    this.checkAbort(signal);
    if (!response.ok) throw upstreamError(response.status, value);
    if (typeof value === "object" && value !== null && "error" in value)
      throw upstreamError(response.status, value);
    return value;
  }

  private async limit(
    operation: "email_send" | "email_verify" | "email_login",
    context: CloudBaseRateLimitContext,
    signal: AbortSignal,
  ): Promise<void> {
    const keys = parse(rateContextSchema, context, "AUTH_INVALID_PROOF");
    if (!this.options.rateLimiter)
      throw new AuthProviderError("AUTH_CONFIGURATION_INVALID");
    const allowed = await this.options.rateLimiter.consume(
      {
        ...keys,
        operation,
        environmentId: this.config.environmentId,
        clientId: this.config.clientId,
      },
      signal,
    );
    this.checkAbort(signal);
    if (allowed !== true) throw new AuthProviderError("AUTH_RATE_LIMITED");
  }

  async sendEmailCode(
    input: { readonly email: string },
    context: CloudBaseRateLimitContext,
    options?: AuthOperationOptions,
  ): Promise<{ verificationId: string; expiresIn: number }> {
    return this.run(options, async (signal) => {
      const { email } = parse(emailInputSchema, input, "AUTH_INVALID_PROOF");
      await this.limit("email_send", context, signal);
      const result = parse(
        sendResponseSchema,
        await this.request("/auth/v1/verification", signal, {
          email,
          target: "ANY",
        }),
        "AUTH_PROVIDER_UNAVAILABLE",
      );
      // Deliberately discard is_user; never expose account-existence information.
      return {
        verificationId: result.verification_id,
        expiresIn: result.expires_in,
      };
    });
  }

  async verifyEmailCode(
    input: { readonly verificationId: string; readonly code: string },
    context: CloudBaseRateLimitContext,
    options?: AuthOperationOptions,
  ): Promise<{ verificationToken: string; expiresIn: number }> {
    return this.run(options, async (signal) => {
      const value = parse(verificationInputSchema, input, "AUTH_INVALID_PROOF");
      await this.limit("email_verify", context, signal);
      const result = parse(
        verificationResponseSchema,
        await this.request("/auth/v1/verification/verify", signal, {
          verification_id: value.verificationId,
          verification_code: value.code,
        }),
        "AUTH_PROVIDER_UNAVAILABLE",
      );
      return {
        verificationToken: result.verification_token,
        expiresIn: result.expires_in,
      };
    });
  }

  async signInWithVerificationToken(
    input: { readonly verificationToken: string },
    context: CloudBaseRateLimitContext,
    options?: AuthOperationOptions,
  ): Promise<{
    identity: VerifiedAuthIdentity;
    accessToken: string;
    refreshToken: string;
  }> {
    return this.run(options, async (signal) => {
      const value = parse(loginInputSchema, input, "AUTH_INVALID_PROOF");
      await this.limit("email_login", context, signal);
      const started = this.now();
      const result = parse(
        tokenResponseSchema,
        await this.request("/auth/v1/signin", signal, {
          verification_token: value.verificationToken,
        }),
        "AUTH_PROVIDER_UNAVAILABLE",
      );
      const metadata: CloudBaseTokenMetadata = {
        tokenFingerprint: this.fingerprint(result.access_token),
        environmentId: this.config.environmentId,
        clientId: this.config.clientId,
        subject: result.sub,
        authenticatedAt: started,
        expiresAt: started + result.expires_in,
      };
      const identity = await this.verify(result.access_token, metadata, signal);
      return {
        identity,
        accessToken: result.access_token,
        refreshToken: result.refresh_token,
      };
    });
  }

  async signUpWithVerificationToken(
    input: { readonly email: string; readonly verificationToken: string },
    context: CloudBaseRateLimitContext,
    options?: AuthOperationOptions,
  ): Promise<{
    identity: VerifiedAuthIdentity;
    accessToken: string;
    refreshToken: string;
  }> {
    return this.run(options, async (signal) => {
      const value = parse(
        z
          .object({ email: z.email().max(254), verificationToken: secret })
          .strict(),
        input,
        "AUTH_INVALID_PROOF",
      );
      await this.limit("email_login", context, signal);
      const started = this.now();
      const result = parse(
        tokenResponseSchema,
        await this.request("/auth/v1/signup", signal, {
          email: value.email,
          verification_token: value.verificationToken,
        }),
        "AUTH_PROVIDER_UNAVAILABLE",
      );
      const identity = await this.verify(
        result.access_token,
        {
          tokenFingerprint: this.fingerprint(result.access_token),
          environmentId: this.config.environmentId,
          clientId: this.config.clientId,
          subject: result.sub,
          authenticatedAt: started,
          expiresAt: started + result.expires_in,
        },
        signal,
      );
      return {
        identity,
        accessToken: result.access_token,
        refreshToken: result.refresh_token,
      };
    });
  }

  async verifyLoginProof(
    proof: CloudBaseLoginProof,
    options?: AuthOperationOptions,
  ): Promise<VerifiedAuthIdentity> {
    return this.run(options, async (signal) => {
      const value = parse(loginProofSchema, proof, "AUTH_INVALID_PROOF");
      if (value.kind !== "cloudbase_access_token")
        throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
      if (!this.options.tokenMetadata)
        throw new AuthProviderError("AUTH_CONFIGURATION_INVALID");
      const metadata = await this.options.tokenMetadata.find(
        this.fingerprint(value.accessToken),
        signal,
      );
      this.checkAbort(signal);
      if (!metadata) throw new AuthProviderError("AUTH_INVALID_PROOF");
      return this.verify(value.accessToken, metadata, signal);
    });
  }

  private fingerprint(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  private async verify(
    token: string,
    metadata: CloudBaseTokenMetadata,
    signal: AbortSignal,
  ): Promise<VerifiedAuthIdentity> {
    const stored = parse(metadataSchema, metadata, "AUTH_INVALID_PROOF");
    if (
      stored.tokenFingerprint !== this.fingerprint(token) ||
      stored.environmentId !== this.config.environmentId ||
      stored.clientId !== this.config.clientId
    )
      throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
    if (stored.expiresAt <= this.now())
      throw new AuthProviderError("AUTH_EXPIRED");
    if (stored.authenticatedAt > this.now())
      throw new AuthProviderError("AUTH_INVALID_PROOF");
    const inspection = parse(
      introspectionSchema,
      await this.request("/auth/v1/token/introspect", signal, undefined, token),
      "AUTH_INVALID_PROOF",
    );
    if (
      inspection.client_id !== this.config.clientId ||
      inspection.sub !== stored.subject
    )
      throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
    const scopes = inspection.scope.split(/\s+/);
    if (
      !scopes.includes("user") ||
      scopes.some((scope) =>
        ["anonymous", "service_account", "admin", "administrator"].includes(
          scope,
        ),
      ) ||
      inspection.sub === "service_account"
    )
      throw new AuthProviderError("AUTH_INVALID_PROOF");
    const profile = parse(
      profileSchema,
      await this.request("/auth/v1/user/me", signal, undefined, token),
      "AUTH_PROVIDER_UNAVAILABLE",
    );
    if (profile.sub !== inspection.sub)
      throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
    if (
      (profile.status !== undefined &&
        profile.status !== "ACTIVE" &&
        profile.status !== "DEFAULT") ||
      (profile.internal_user_type !== undefined &&
        profile.internal_user_type !== null &&
        profile.internal_user_type !== "generalUser")
    )
      throw new AuthProviderError("AUTH_INVALID_PROOF");
    if (stored.expiresAt <= this.now())
      throw new AuthProviderError("AUTH_EXPIRED");
    const result = verifiedAuthIdentitySchema.parse({
      identity: {
        provider: "cloudbase",
        issuer: this.config.issuer,
        subject: inspection.sub,
      },
      authenticatedAt: stored.authenticatedAt,
      expiresAt: stored.expiresAt,
    });
    Object.freeze(result.identity);
    return result;
  }
}
