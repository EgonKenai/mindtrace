import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CredentialCipher } from "@/server/auth/crypto/credentials";
import { sessionHandleHash } from "@/server/auth/storage/session-repository";

const scope = {
  appUserId: "fictional-user",
  subject: "fictional-subject",
  issuer: "cloudbase:ap-shanghai:fictional",
  environmentId: "fictional",
  clientId: "fictional-client",
};
const tokens = {
  accessToken: "synthetic-access",
  refreshToken: "synthetic-refresh",
};
const hash = "ab".repeat(32);
describe("purpose-specific authenticated credentials", () => {
  it("round trips only authenticated plaintext with fresh 96-bit nonces and 128-bit tags", () => {
    const cipher = new CredentialCipher("v1", { v1: randomBytes(32) });
    const a = cipher.encrypt(tokens, hash, scope, "0");
    const b = cipher.encrypt(tokens, hash, scope, "0");
    expect(a.nonce).toHaveLength(12);
    expect(a.tag).toHaveLength(16);
    expect(a.nonce.equals(b.nonce)).toBe(false);
    expect(a.ciphertext.toString()).not.toContain(tokens.refreshToken);
    expect(cipher.decrypt(a, hash, scope, "0")).toEqual(tokens);
  });
  it.each([
    "appUserId",
    "subject",
    "issuer",
    "environmentId",
    "clientId",
  ] as const)("rejects changed %s AAD", (key) => {
    const cipher = new CredentialCipher("v1", { v1: randomBytes(32) });
    const a = cipher.encrypt(tokens, hash, scope, "0");
    expect(() =>
      cipher.decrypt(a, hash, { ...scope, [key]: "other" }, "0"),
    ).toThrow("CRYPTO_REJECTED");
  });
  it.each(["ciphertext", "nonce", "tag"] as const)(
    "rejects tampered %s",
    (key) => {
      const cipher = new CredentialCipher("v1", { v1: randomBytes(32) });
      const a = cipher.encrypt(tokens, hash, scope, "0");
      a[key][0] ^= 1;
      expect(() => cipher.decrypt(a, hash, scope, "0")).toThrow(
        "CRYPTO_REJECTED",
      );
    },
  );
  it("rejects wrong key, missing key, generation and handle substitution", () => {
    const cipher = new CredentialCipher("v1", { v1: randomBytes(32) });
    const a = cipher.encrypt(tokens, hash, scope, "0");
    expect(() =>
      new CredentialCipher("v1", { v1: randomBytes(32) }).decrypt(
        a,
        hash,
        scope,
        "0",
      ),
    ).toThrow("CRYPTO_REJECTED");
    expect(() =>
      new CredentialCipher("v2", { v2: randomBytes(32) }).decrypt(
        a,
        hash,
        scope,
        "0",
      ),
    ).toThrow("CRYPTO_REJECTED");
    expect(() => cipher.decrypt(a, hash, scope, "1")).toThrow(
      "CRYPTO_REJECTED",
    );
    expect(() => cipher.decrypt(a, "cd".repeat(32), scope, "0")).toThrow(
      "CRYPTO_REJECTED",
    );
  });
  it("rotates independently without changing tokens or generation", () => {
    const v1 = randomBytes(32),
      v2 = randomBytes(32);
    const old = new CredentialCipher("v1", { v1 });
    const next = new CredentialCipher("v2", { v1, v2 });
    const a = old.encrypt(tokens, hash, scope, "7");
    const b = next.encrypt(next.decrypt(a, hash, scope, "7"), hash, scope, "7");
    expect(b.keyVersion).toBe("v2");
    expect(next.decrypt(b, hash, scope, "7")).toEqual(tokens);
    expect(() => old.decrypt(b, hash, scope, "7")).toThrow("CRYPTO_REJECTED");
  });
  it("rejects aliases of the same key and non-256-bit keys", () => {
    const key = randomBytes(32);
    expect(() => new CredentialCipher("a", { a: key, b: key })).toThrow(
      "CONFIGURATION",
    );
    expect(() => new CredentialCipher("a", { a: randomBytes(16) })).toThrow(
      "CONFIGURATION",
    );
  });
  it("accepts only canonical high-entropy session handles and stores their hash", () => {
    const handle = randomBytes(32).toString("base64url");
    expect(sessionHandleHash(handle)).toMatch(/^[a-f0-9]{64}$/);
    for (const bad of ["x", handle + "=", " ".repeat(43)])
      expect(() => sessionHandleHash(bad)).toThrow("REJECTED");
  });
});
