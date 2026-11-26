import "server-only";
import { z } from "zod";

export class SessionStorageError extends Error {
  constructor(
    readonly code:
      | "INVALID_DATA"
      | "REJECTED"
      | "CONFLICT"
      | "UNAVAILABLE"
      | "OUTCOME_UNKNOWN"
      | "CRYPTO_REJECTED"
      | "TIMEOUT"
      | "CONFIGURATION",
  ) {
    super(code);
    this.name = "SessionStorageError";
  }
}
export const counter = z
  .string()
  .regex(/^(0|[1-9]\d{0,18})$/)
  .refine((v) => BigInt(v) <= 9223372036854775807n);
export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const scopeSchema = z
  .object({
    appUserId: z.string().min(1).max(128),
    subject: z.string().min(1).max(512),
    issuer: z.string().min(1).max(256),
    environmentId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
    clientId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  })
  .strict();
export type SessionScope = z.infer<typeof scopeSchema>;
export const tokensSchema = z
  .object({
    accessToken: z.string().min(1).max(16384).regex(/^\S+$/),
    refreshToken: z.string().min(1).max(16384).regex(/^\S+$/),
  })
  .strict();
export type SessionTokens = z.infer<typeof tokensSchema>;
export const envelopeSchema = z
  .object({
    ciphertext: z
      .instanceof(Buffer)
      .refine((v) => v.length > 0 && v.length <= 32768),
    nonce: z.instanceof(Buffer).refine((v) => v.length === 12),
    tag: z.instanceof(Buffer).refine((v) => v.length === 16),
    keyVersion: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  })
  .strict();
export type CredentialEnvelope = z.infer<typeof envelopeSchema>;
export function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new SessionStorageError("INVALID_DATA");
  return result.data;
}
export type AuthRole = "gateway" | "worker";
export type AuthFunction =
  | "read_bound_session"
  | "read_envelope"
  | "create_session_envelope"
  | "touch_bound_session"
  | "revoke_bound_session"
  | "revoke_sibling_sessions"
  | "claim_bound_refresh"
  | "complete_bound_refresh"
  | "rotate_envelope"
  | "create_challenge"
  | "read_challenge"
  | "advance_challenge"
  | "challenge_payload"
  | "consume_limit";
export interface AuthSql {
  call(
    role: AuthRole,
    fn: AuthFunction,
    values: readonly unknown[],
    signal?: AbortSignal,
  ): Promise<unknown>;
}
