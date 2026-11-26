import "server-only";
import { z } from "zod";

import {
  cloudBaseIdentitySchema,
  firebaseIdentitySchema,
} from "@/server/data/contracts/identity";
import { appUserIdSchema } from "@/server/data/contracts/shared";

export type AuthProviderName = "firebase" | "cloudbase";

const authErrorCodeSchema = z.enum([
  "AUTH_CONFIGURATION_INVALID",
  "AUTH_ADAPTER_NOT_IMPLEMENTED",
  "AUTH_INVALID_PROOF",
  "AUTH_IDENTITY_MISMATCH",
  "AUTH_EXPIRED",
  "AUTH_REVOKED",
  "AUTH_TIMEOUT",
  "AUTH_RATE_LIMITED",
  "AUTH_PROVIDER_UNAVAILABLE",
]);
export type AuthErrorCode = z.infer<typeof authErrorCodeSchema>;

// No original exception, provider body, token or configuration is retained.
export class AuthProviderError extends Error {
  constructor(readonly code: AuthErrorCode) {
    super(code);
    this.name = "AuthProviderError";
  }
}

export function sanitizeAuthError(error: unknown): AuthProviderError {
  if (error instanceof AuthProviderError) {
    const code = authErrorCodeSchema.safeParse(error.code);
    if (code.success) return new AuthProviderError(code.data);
  }
  return new AuthProviderError("AUTH_PROVIDER_UNAVAILABLE");
}

const tokenSchema = z.string().min(1).max(16384).regex(/^\S+$/);
export const loginProofSchema = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("firebase_id_token"), idToken: tokenSchema })
    .strict(),
  z
    .object({
      kind: z.literal("cloudbase_access_token"),
      accessToken: tokenSchema,
    })
    .strict(),
]);
export type LoginProof = Readonly<z.infer<typeof loginProofSchema>>;
export type FirebaseLoginProof = Extract<
  LoginProof,
  { kind: "firebase_id_token" }
>;
export type CloudBaseLoginProof = Extract<
  LoginProof,
  { kind: "cloudbase_access_token" }
>;

const instantSeconds = z.number().int().min(0).max(253402300799);
const verifiedIdentityDataSchema = z
  .object({
    identity: z.discriminatedUnion("provider", [
      firebaseIdentitySchema,
      cloudBaseIdentitySchema,
    ]),
    authenticatedAt: instantSeconds,
    expiresAt: instantSeconds,
  })
  .strict()
  .refine((value) => value.authenticatedAt < value.expiresAt);

// Shape validation is NOT authentication. Only a cryptographically/online verified
// adapter result may enter here; never parse request claims into a trusted identity.
export const verifiedAuthIdentitySchema = verifiedIdentityDataSchema
  .readonly()
  .brand<"VerifiedAuthIdentity">();
export type VerifiedAuthIdentity = z.infer<typeof verifiedAuthIdentitySchema>;

export const sessionIdentitySchema = z
  .object({
    appUserId: appUserIdSchema,
    identity: verifiedIdentityDataSchema.shape.identity,
    authenticatedAt: instantSeconds,
    expiresAt: instantSeconds,
  })
  .strict()
  .refine((value) => value.authenticatedAt < value.expiresAt)
  .readonly();
export type SessionIdentity = z.infer<typeof sessionIdentitySchema>;

export interface AuthOperationOptions {
  readonly signal?: AbortSignal;
}

export interface AuthProvider {
  readonly name: AuthProviderName;
  verifyLoginProof(
    proof: LoginProof,
    options?: AuthOperationOptions,
  ): Promise<VerifiedAuthIdentity>;
}

// Future server-side session orchestration; no Cookie, persistence or refresh
// implementation exists in this phase. appUserId must come from IdentityRepository.
export interface AuthSessionManager {
  read(sessionHandle: string): Promise<SessionIdentity | null>;
  create(identity: SessionIdentity): Promise<string>;
  revoke(sessionHandle: string): Promise<void>;
  revokeAll(appUserId: SessionIdentity["appUserId"]): Promise<void>;
}
