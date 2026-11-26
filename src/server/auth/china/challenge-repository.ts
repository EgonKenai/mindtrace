import "server-only";
import { z } from "zod";
import {
  instantFromTimestamp,
  instantToTimestamp,
} from "@/server/data/postgres/time";
import type { CloudBaseAuthConfig } from "../providers/config";
import { counter, type AuthSql } from "../storage/model";
import { sessionHandleHash } from "../storage/session-repository";
import {
  ChallengeCipher,
  type ChallengeBinding,
  type ChallengePayload,
} from "./challenge-cipher";
import { ChinaAuthError, opaque } from "./security";
const hex = (n: number) =>
  z.string().regex(new RegExp(`^\\\\x[a-f0-9]{${n}}$`));
const rowSchema = z
  .object({
    challenge_id: z.uuid(),
    handle_hash: hex(64),
    prelogin_hash: hex(64),
    address_hmac: hex(64),
    environment_id: z.string(),
    client_id: z.string(),
    purpose: z.enum(["signin", "signup"]),
    ciphertext: z.string().regex(/^\\x(?:[a-f0-9]{2}){1,32768}$/),
    nonce: hex(24),
    auth_tag: hex(32),
    key_version: z.string(),
    created_at: z.string(),
    expires_at: z.string(),
    state: z.enum([
      "created",
      "sending",
      "sent",
      "verifying",
      "authenticating",
      "consumed",
      "failed",
      "expired",
      "uncertain",
    ]),
    failed_attempts: z.number().int().min(0).max(5),
    operation_id: z.uuid().nullable(),
    version: counter,
  })
  .strict();
export type ChallengeRecord = {
  handle: string;
  prelogin: string;
  binding: ChallengeBinding;
  version: string;
  state: z.infer<typeof rowSchema>["state"];
  operationId: string | null;
  payload: ChallengePayload;
};
export class PostgresChallengeRepository {
  constructor(
    private readonly sql: AuthSql,
    private readonly config: CloudBaseAuthConfig,
    private readonly cipher: ChallengeCipher,
    private readonly now = () => Math.floor(Date.now() / 1000),
  ) {}
  private hashes(handle: string, prelogin: string): [Buffer, Buffer] {
    return [
      Buffer.from(sessionHandleHash(handle), "hex"),
      Buffer.from(sessionHandleHash(prelogin), "hex"),
    ];
  }
  async create(
    prelogin: string,
    addressHmac: string,
    payload: ChallengePayload,
  ): Promise<ChallengeRecord> {
    const handle = opaque(),
      [h, p] = this.hashes(handle, prelogin);
    const binding: ChallengeBinding = {
      handleHash: h.toString("hex"),
      preloginHash: p.toString("hex"),
      addressHmac,
      environmentId: this.config.environmentId,
      clientId: this.config.clientId,
      purpose: payload.intent,
    };
    if (
      payload.validUntil <= this.now() ||
      payload.validUntil > this.now() + 600
    )
      throw new ChinaAuthError("INVALID");
    const enc = this.cipher.encrypt(payload, binding);
    await this.sql.call("gateway", "create_challenge", [
      h,
      p,
      Buffer.from(addressHmac, "hex"),
      binding.environmentId,
      binding.clientId,
      binding.purpose,
      enc.ciphertext,
      enc.nonce,
      enc.tag,
      enc.keyVersion,
      instantToTimestamp({ seconds: payload.validUntil, nanoseconds: 0 }),
    ]);
    return this.read(handle, prelogin);
  }
  async read(handle: string, prelogin: string): Promise<ChallengeRecord> {
    const value = rowSchema.safeParse(
      await this.sql.call(
        "worker",
        "read_challenge",
        this.hashes(handle, prelogin),
      ),
    );
    if (!value.success) throw new ChinaAuthError("INVALID");
    const r = value.data,
      [h, p] = this.hashes(handle, prelogin);
    if (
      ["consumed", "failed", "expired", "uncertain"].includes(r.state) ||
      r.handle_hash.slice(2) !== h.toString("hex") ||
      r.prelogin_hash.slice(2) !== p.toString("hex") ||
      r.environment_id !== this.config.environmentId ||
      r.client_id !== this.config.clientId ||
      instantFromTimestamp(r.expires_at).seconds <= this.now()
    )
      throw new ChinaAuthError("INVALID");
    const binding: ChallengeBinding = {
      handleHash: h.toString("hex"),
      preloginHash: p.toString("hex"),
      addressHmac: r.address_hmac.slice(2),
      environmentId: r.environment_id,
      clientId: r.client_id,
      purpose: r.purpose,
    };
    const payload = this.cipher.decrypt(
      {
        ciphertext: Buffer.from(r.ciphertext.slice(2), "hex"),
        nonce: Buffer.from(r.nonce.slice(2), "hex"),
        tag: Buffer.from(r.auth_tag.slice(2), "hex"),
        keyVersion: r.key_version,
      },
      binding,
    );
    if (
      payload.intent !== r.purpose ||
      payload.validUntil <= this.now() ||
      payload.validUntil > instantFromTimestamp(r.expires_at).seconds
    )
      throw new ChinaAuthError("INVALID");
    return {
      handle,
      prelogin,
      binding,
      version: r.version,
      state: r.state,
      operationId: r.operation_id,
      payload,
    };
  }
  async advance(
    record: ChallengeRecord,
    next:
      | "sending"
      | "sent"
      | "verifying"
      | "authenticating"
      | "consumed"
      | "uncertain",
    operationId: string,
  ): Promise<ChallengeRecord> {
    if (!z.uuid().safeParse(operationId).success)
      throw new ChinaAuthError("INVALID");
    const version = counter.safeParse(
      await this.sql.call("gateway", "advance_challenge", [
        ...this.hashes(record.handle, record.prelogin),
        record.version,
        record.state,
        next,
        operationId,
      ]),
    );
    if (!version.success) throw new ChinaAuthError("UNAVAILABLE");
    // Terminal states are never returned to a caller as reusable records.
    return {
      ...record,
      version: version.data,
      state: next,
      operationId,
    };
  }
  async payload(
    record: ChallengeRecord,
    value: ChallengePayload,
  ): Promise<ChallengeRecord> {
    if (
      !record.operationId ||
      value.intent !== record.binding.purpose ||
      value.validUntil > record.payload.validUntil
    )
      throw new ChinaAuthError("INVALID");
    const enc = this.cipher.encrypt(value, record.binding);
    const version = counter.safeParse(
      await this.sql.call("worker", "challenge_payload", [
        ...this.hashes(record.handle, record.prelogin),
        record.version,
        record.operationId,
        enc.ciphertext,
        enc.nonce,
        enc.tag,
        enc.keyVersion,
      ]),
    );
    if (!version.success) throw new ChinaAuthError("UNAVAILABLE");
    return { ...record, version: version.data, payload: value };
  }
}
