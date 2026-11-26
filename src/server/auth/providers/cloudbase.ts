import "server-only";
import type { CloudBaseAuthConfig } from "./config";
import type {
  AuthOperationOptions,
  CloudBaseLoginProof,
  VerifiedAuthIdentity,
} from "./contracts";

// Future HTTP adapter must verify an end-user token against the configured
// environment/client; a decoded JWT, UID, email or service token is not proof.
export interface CloudBaseAuthAdapter {
  readonly name: "cloudbase";
  verifyLoginProof(
    proof: CloudBaseLoginProof,
    options?: AuthOperationOptions,
  ): Promise<VerifiedAuthIdentity>;
}
export type CloudBaseAuthAdapterLoader = (
  config: CloudBaseAuthConfig,
) => Promise<CloudBaseAuthAdapter>;

// Sensitive results stay server-side. Actual refresh/revoke and rotation-aware
// session storage require a separately reviewed implementation.
export interface CloudBaseTokenLifecycle {
  refresh(
    refreshToken: string,
    options?: AuthOperationOptions,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
  }>;
  revoke(accessToken: string, options?: AuthOperationOptions): Promise<void>;
}

// Keys must be derived by trusted server code (for example keyed hashes), never
// accepted as arbitrary browser-provided buckets. No shared implementation yet.
export interface CloudBaseRateLimitContext {
  readonly addressKey: string;
  readonly networkKey: string;
}
export interface CloudBaseAuthRateLimiter {
  consume(
    request: CloudBaseRateLimitContext & {
      readonly operation: "email_send" | "email_verify" | "email_login";
      readonly environmentId: string;
      readonly clientId: string;
    },
    signal: AbortSignal,
  ): Promise<boolean>;
}

// Only a trusted server token-issuance/session store may produce these records.
// Introspection does not document authentication time or expiration; do not
// invent these values or obtain them from unverified JWT payloads.
export interface CloudBaseTokenMetadata {
  readonly tokenFingerprint: string;
  readonly environmentId: string;
  readonly clientId: string;
  readonly subject: string;
  readonly authenticatedAt: number;
  readonly expiresAt: number;
}
export interface CloudBaseTokenMetadataResolver {
  find(
    tokenFingerprint: string,
    signal: AbortSignal,
  ): Promise<CloudBaseTokenMetadata | null>;
}

export interface CloudBaseEmailAuthAdapter extends CloudBaseAuthAdapter {
  sendEmailCode(
    input: { readonly email: string },
    limitContext: CloudBaseRateLimitContext,
    options?: AuthOperationOptions,
  ): Promise<{ verificationId: string; expiresIn: number }>;
  verifyEmailCode(
    input: { readonly verificationId: string; readonly code: string },
    limitContext: CloudBaseRateLimitContext,
    options?: AuthOperationOptions,
  ): Promise<{ verificationToken: string; expiresIn: number }>;
  signInWithVerificationToken(
    input: { readonly verificationToken: string },
    limitContext: CloudBaseRateLimitContext,
    options?: AuthOperationOptions,
  ): Promise<{
    identity: VerifiedAuthIdentity;
    accessToken: string;
    refreshToken: string;
  }>;
}

// Explicit registration intent only; signin failure must never call signup.
export interface CloudBaseEmailRegistrationAdapter extends CloudBaseEmailAuthAdapter {
  signUpWithVerificationToken(
    input: { readonly email: string; readonly verificationToken: string },
    limitContext: CloudBaseRateLimitContext,
    options?: AuthOperationOptions,
  ): Promise<{
    identity: VerifiedAuthIdentity;
    accessToken: string;
    refreshToken: string;
  }>;
}
