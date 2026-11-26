import "server-only";
import {
  createCipheriv,
  createDecipheriv,
  createSecretKey,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import { accountDefaultsSchema } from "@/server/data/contracts/account";
import { envelopeSchema, type CredentialEnvelope } from "../storage/model";
import { ChinaAuthError } from "./security";

export const challengePayloadSchema = z
  .object({
    email: z.email().max(254),
    intent: z.enum(["signin", "signup"]),
    defaults: accountDefaultsSchema,
    verificationId: z.string().min(1).max(16384).nullable(),
    validUntil: z.number().int().min(0),
  })
  .strict();
export type ChallengePayload = z.infer<typeof challengePayloadSchema>;
export type ChallengeBinding = {
  handleHash: string;
  preloginHash: string;
  addressHmac: string;
  environmentId: string;
  clientId: string;
  purpose: "signin" | "signup";
};
// Independent purpose-specific key; session keys must never be supplied here.
export class ChallengeCipher {
  private readonly key;
  constructor(
    readonly version: string,
    key: Uint8Array,
  ) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(version) || key.length !== 32)
      throw new ChinaAuthError("CONFIGURATION");
    this.key = createSecretKey(key);
  }
  private aad(b: ChallengeBinding): Buffer {
    for (const h of [b.handleHash, b.preloginHash, b.addressHmac])
      if (!/^[a-f0-9]{64}$/.test(h)) throw new ChinaAuthError("INVALID");
    if (
      !b.environmentId ||
      !b.clientId ||
      !["signin", "signup"].includes(b.purpose)
    )
      throw new ChinaAuthError("INVALID");
    return Buffer.from(
      JSON.stringify([
        "mindtrace-cn-challenge-v1",
        this.version,
        b.handleHash,
        b.preloginHash,
        b.addressHmac,
        b.environmentId,
        b.clientId,
        b.purpose,
      ]),
    );
  }
  encrypt(value: ChallengePayload, b: ChallengeBinding): CredentialEnvelope {
    const parsed = challengePayloadSchema.safeParse(value);
    if (!parsed.success) throw new ChinaAuthError("INVALID");
    const data = Buffer.from(JSON.stringify(parsed.data));
    try {
      if (data.length > 32000) throw new ChinaAuthError("INVALID");
      const nonce = randomBytes(12),
        c = createCipheriv("aes-256-gcm", this.key, nonce, {
          authTagLength: 16,
        });
      c.setAAD(this.aad(b));
      return {
        ciphertext: Buffer.concat([c.update(data), c.final()]),
        nonce,
        tag: c.getAuthTag(),
        keyVersion: this.version,
      };
    } finally {
      data.fill(0);
    }
  }
  decrypt(value: CredentialEnvelope, b: ChallengeBinding): ChallengePayload {
    let partial: Buffer | undefined, plain: Buffer | undefined;
    try {
      const e = envelopeSchema.parse(value);
      if (e.keyVersion !== this.version) throw new ChinaAuthError("INVALID");
      const c = createDecipheriv("aes-256-gcm", this.key, e.nonce, {
        authTagLength: 16,
      });
      c.setAAD(this.aad(b));
      c.setAuthTag(e.tag);
      partial = c.update(e.ciphertext);
      const tail = c.final();
      plain = Buffer.concat([partial, tail]);
      tail.fill(0);
      return challengePayloadSchema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain)),
      );
    } catch {
      throw new ChinaAuthError("INVALID");
    } finally {
      partial?.fill(0);
      plain?.fill(0);
    }
  }
}
