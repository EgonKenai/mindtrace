import "server-only";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createSecretKey,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import {
  checked,
  counter,
  envelopeSchema,
  fingerprint,
  scopeSchema,
  SessionStorageError,
  tokensSchema,
  type CredentialEnvelope,
  type SessionScope,
  type SessionTokens,
} from "../storage/model";

export function credentialAad(
  handleHash: string,
  scope: SessionScope,
  generation: string,
  keyVersion: string,
): Buffer {
  checked(fingerprint, handleHash);
  checked(scopeSchema, scope);
  checked(counter, generation);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(keyVersion))
    throw new SessionStorageError("INVALID_DATA");
  return Buffer.from(
    JSON.stringify([
      "mindtrace-session-credentials-v1",
      handleHash,
      scope.appUserId,
      scope.subject,
      scope.issuer,
      scope.environmentId,
      scope.clientId,
      generation,
      keyVersion,
    ]),
    "utf8",
  );
}
// Inject purpose-specific keys from protected server configuration. No env lookup,
// production fallback, export, key logging or persistent test-key storage.
export class CredentialCipher {
  private readonly keys = new Map<string, KeyObject>();
  constructor(
    readonly currentVersion: string,
    keys: Readonly<Record<string, Uint8Array>>,
  ) {
    const seen = new Set<string>();
    for (const [version, key] of Object.entries(keys)) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(version) || key.length !== 32)
        throw new SessionStorageError("CONFIGURATION");
      const digest = createHash("sha256").update(key).digest("hex");
      if (seen.has(digest)) throw new SessionStorageError("CONFIGURATION");
      seen.add(digest);
      this.keys.set(version, createSecretKey(key));
    }
    if (!this.keys.has(currentVersion))
      throw new SessionStorageError("CONFIGURATION");
  }
  encrypt(
    tokens: SessionTokens,
    hash: string,
    scope: SessionScope,
    generation: string,
  ): CredentialEnvelope {
    const payload = Buffer.from(
      JSON.stringify(checked(tokensSchema, tokens)),
      "utf8",
    );
    try {
      if (payload.length > 32000) throw new SessionStorageError("INVALID_DATA");
      const nonce = randomBytes(12);
      const cipher = createCipheriv(
        "aes-256-gcm",
        this.keys.get(this.currentVersion)!,
        nonce,
        { authTagLength: 16 },
      );
      cipher.setAAD(
        credentialAad(hash, scope, generation, this.currentVersion),
      );
      return {
        ciphertext: Buffer.concat([cipher.update(payload), cipher.final()]),
        nonce,
        tag: cipher.getAuthTag(),
        keyVersion: this.currentVersion,
      };
    } catch {
      throw new SessionStorageError("CRYPTO_REJECTED");
    } finally {
      payload.fill(0);
    }
  }
  decrypt(
    input: CredentialEnvelope,
    hash: string,
    scope: SessionScope,
    generation: string,
  ): SessionTokens {
    let partial: Buffer | undefined;
    let plaintext: Buffer | undefined;
    try {
      const envelope = checked(envelopeSchema, input);
      const key = this.keys.get(envelope.keyVersion);
      if (!key) throw new SessionStorageError("CRYPTO_REJECTED");
      const cipher = createDecipheriv("aes-256-gcm", key, envelope.nonce, {
        authTagLength: 16,
      });
      cipher.setAAD(
        credentialAad(hash, scope, generation, envelope.keyVersion),
      );
      cipher.setAuthTag(envelope.tag);
      partial = cipher.update(envelope.ciphertext);
      // Do not parse or release any bytes before final authenticates the tag.
      const tail = cipher.final();
      plaintext = Buffer.concat([partial, tail]);
      tail.fill(0);
      return checked(
        tokensSchema,
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)),
      );
    } catch {
      throw new SessionStorageError("CRYPTO_REJECTED");
    } finally {
      partial?.fill(0);
      plaintext?.fill(0);
    }
  }
}
