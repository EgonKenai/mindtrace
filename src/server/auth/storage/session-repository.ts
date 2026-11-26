import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  identityKey,
  identityMappingSchema,
  type IdentityMapping,
} from "@/server/data/contracts/identity";
import {
  instantFromTimestamp,
  instantToTimestamp,
} from "@/server/data/postgres/time";
import { type PreciseInstant } from "@/server/data/contracts/shared";
import {
  validateAuthConfig,
  type CloudBaseAuthConfig,
} from "../providers/config";
import {
  verifiedAuthIdentitySchema,
  type VerifiedAuthIdentity,
} from "../providers/contracts";
import { CredentialCipher } from "../crypto/credentials";
import {
  checked,
  counter,
  fingerprint,
  scopeSchema,
  SessionStorageError,
  type AuthSql,
  type SessionScope,
  type SessionTokens,
  type CredentialEnvelope,
} from "./model";

const snapshotSchema = scopeSchema
  .extend({
    sessionId: z.uuid(),
    identityId: z.uuid(),
    version: counter,
    authenticatedAt: z.string(),
    absoluteExpiresAt: z.string(),
    idleExpiresAt: z.string(),
  })
  .strict();
export type SessionSnapshot = z.infer<typeof snapshotSchema>;
const envelopeRowSchema = snapshotSchema
  .extend({
    ciphertext: z.string().regex(/^(?:[a-f0-9]{2}){1,32768}$/),
    nonce: z.string().regex(/^[a-f0-9]{24}$/),
    tag: z.string().regex(/^[a-f0-9]{32}$/),
    keyVersion: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    tokenFingerprint: fingerprint,
    accessExpiresAt: z.string(),
    generation: counter,
    envelopeVersion: counter,
    refreshState: z.enum(["idle", "in_flight", "uncertain"]),
    operationId: z.uuid().nullable(),
    lastCompletedOperation: z.uuid().nullable(),
  })
  .strict();
export type StoredCredentials = z.infer<typeof envelopeRowSchema>;
export function sessionHandleHash(handle: string): string {
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(handle) ||
    Buffer.from(handle, "base64url").toString("base64url") !== handle
  )
    throw new SessionStorageError("REJECTED");
  return createHash("sha256")
    .update(Buffer.from(handle, "base64url"))
    .digest("hex");
}
export function tokenFingerprint(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}
export function scopeOf(snapshot: SessionScope): SessionScope {
  return checked(scopeSchema, {
    appUserId: snapshot.appUserId,
    subject: snapshot.subject,
    issuer: snapshot.issuer,
    environmentId: snapshot.environmentId,
    clientId: snapshot.clientId,
  });
}
export function envelopeOf(row: StoredCredentials): CredentialEnvelope {
  return {
    ciphertext: Buffer.from(row.ciphertext, "hex"),
    nonce: Buffer.from(row.nonce, "hex"),
    tag: Buffer.from(row.tag, "hex"),
    keyVersion: row.keyVersion,
  };
}
export class PostgresSessionRepository {
  readonly config: CloudBaseAuthConfig;
  constructor(
    private readonly sql: AuthSql,
    config: CloudBaseAuthConfig,
    private readonly cipher: CredentialCipher,
  ) {
    const value = validateAuthConfig(config);
    if (value.provider !== "cloudbase")
      throw new SessionStorageError("CONFIGURATION");
    this.config = value;
  }
  private args(handle: string): [Buffer, string, string] {
    return [
      Buffer.from(sessionHandleHash(handle), "hex"),
      this.config.environmentId,
      this.config.clientId,
    ];
  }
  private validate<T extends SessionScope>(row: T): T {
    if (
      row.issuer !== this.config.issuer ||
      row.environmentId !== this.config.environmentId ||
      row.clientId !== this.config.clientId
    )
      throw new SessionStorageError("REJECTED");
    return row;
  }
  private snapshot(value: unknown): SessionSnapshot {
    const row = this.validate(checked(snapshotSchema, value));
    for (const date of [
      row.authenticatedAt,
      row.absoluteExpiresAt,
      row.idleExpiresAt,
    ])
      instantFromTimestamp(date);
    return row;
  }
  private stored(value: unknown): StoredCredentials {
    const row = this.validate(checked(envelopeRowSchema, value));
    for (const date of [
      row.authenticatedAt,
      row.absoluteExpiresAt,
      row.idleExpiresAt,
      row.accessExpiresAt,
    ])
      instantFromTimestamp(date);
    return row;
  }
  async create(
    identity: VerifiedAuthIdentity,
    mapping: IdentityMapping,
    tokens: SessionTokens,
    accessExpiresAt: PreciseInstant,
    nowSeconds = Math.floor(Date.now() / 1000),
  ): Promise<{ handle: string; session: SessionSnapshot }> {
    const verified = checked(verifiedAuthIdentitySchema, identity),
      resolved = checked(identityMappingSchema, mapping);
    if (
      verified.identity.provider !== "cloudbase" ||
      verified.identity.issuer !== this.config.issuer ||
      identityKey(verified.identity) !== identityKey(resolved.identity) ||
      accessExpiresAt.seconds !== verified.expiresAt ||
      accessExpiresAt.nanoseconds !== 0 ||
      verified.expiresAt <= nowSeconds ||
      verified.authenticatedAt > nowSeconds
    )
      throw new SessionStorageError("REJECTED");
    const handle = randomBytes(32).toString("base64url"),
      h = sessionHandleHash(handle);
    const scope = checked(scopeSchema, {
      appUserId: resolved.appUserId,
      subject: verified.identity.subject,
      issuer: this.config.issuer,
      environmentId: this.config.environmentId,
      clientId: this.config.clientId,
    });
    const enc = this.cipher.encrypt(tokens, h, scope, "0");
    const ts = (seconds: number) =>
      instantToTimestamp({ seconds, nanoseconds: 0 });
    const value = await this.sql.call("worker", "create_session_envelope", [
      Buffer.from(h, "hex"),
      scope.appUserId,
      scope.subject,
      this.config.environmentId,
      this.config.region,
      this.config.clientId,
      ts(verified.authenticatedAt),
      ts(nowSeconds + 7 * 86400),
      ts(nowSeconds + 86400),
      enc.ciphertext,
      enc.nonce,
      enc.tag,
      enc.keyVersion,
      tokenFingerprint(tokens.accessToken),
      instantToTimestamp(accessExpiresAt),
    ]);
    const session = this.snapshot(value);
    if (
      session.appUserId !== scope.appUserId ||
      session.subject !== scope.subject
    )
      throw new SessionStorageError("REJECTED");
    return { handle, session };
  }
  async read(handle: string): Promise<SessionSnapshot | null> {
    try {
      return this.snapshot(
        await this.sql.call("gateway", "read_bound_session", this.args(handle)),
      );
    } catch (error) {
      if (error instanceof SessionStorageError && error.code === "REJECTED")
        return null;
      throw error;
    }
  }
  async touch(handle: string): Promise<SessionSnapshot> {
    return this.snapshot(
      await this.sql.call("gateway", "touch_bound_session", this.args(handle)),
    );
  }
  async revoke(handle: string): Promise<void> {
    await this.sql.call("gateway", "revoke_bound_session", this.args(handle));
  }
  async revokeAll(handle: string): Promise<void> {
    await this.sql.call(
      "gateway",
      "revoke_sibling_sessions",
      this.args(handle),
    );
  }
  async credentials(handle: string): Promise<StoredCredentials> {
    return this.stored(
      await this.sql.call("worker", "read_envelope", this.args(handle)),
    );
  }
  decrypt(handle: string, row: StoredCredentials): SessionTokens {
    return this.cipher.decrypt(
      envelopeOf(row),
      sessionHandleHash(handle),
      scopeOf(row),
      row.generation,
    );
  }
  async rotate(handle: string): Promise<void> {
    const row = await this.credentials(handle);
    if (row.refreshState !== "idle") throw new SessionStorageError("CONFLICT");
    const enc = this.cipher.encrypt(
      this.decrypt(handle, row),
      sessionHandleHash(handle),
      scopeOf(row),
      row.generation,
    );
    await this.sql.call("worker", "rotate_envelope", [
      ...this.args(handle),
      row.generation,
      row.envelopeVersion,
      enc.ciphertext,
      enc.nonce,
      enc.tag,
      enc.keyVersion,
    ]);
  }
  async claim(handle: string, operationId: string): Promise<StoredCredentials> {
    checked(z.uuid(), operationId);
    return this.stored(
      await this.sql.call("worker", "claim_bound_refresh", [
        ...this.args(handle),
        operationId,
      ]),
    );
  }
  async complete(
    handle: string,
    operationId: string,
    prior: StoredCredentials,
    tokens: SessionTokens,
    accessExpiresAt: PreciseInstant,
  ): Promise<StoredCredentials> {
    checked(z.uuid(), operationId);
    const generation = (BigInt(prior.generation) + 1n).toString();
    checked(counter, generation);
    const enc = this.cipher.encrypt(
      tokens,
      sessionHandleHash(handle),
      scopeOf(prior),
      generation,
    );
    return this.stored(
      await this.sql.call("worker", "complete_bound_refresh", [
        ...this.args(handle),
        operationId,
        prior.generation,
        prior.envelopeVersion,
        enc.ciphertext,
        enc.nonce,
        enc.tag,
        enc.keyVersion,
        tokenFingerprint(tokens.accessToken),
        instantToTimestamp(accessExpiresAt),
      ]),
    );
  }
  async invalidate(handle: string): Promise<void> {
    await this.sql.call("worker", "revoke_bound_session", this.args(handle));
  }
}
