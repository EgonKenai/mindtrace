import { randomBytes, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { appUserIdSchema } from "@/server/data/contracts/shared";
import { CredentialCipher } from "@/server/auth/crypto/credentials";
import { verifiedAuthIdentitySchema } from "@/server/auth/providers/contracts";
import {
  PostgresSessionRepository,
  sessionHandleHash,
} from "@/server/auth/storage/session-repository";
import { SessionStorageError, type AuthSql } from "@/server/auth/storage/model";

const config = {
  provider: "cloudbase",
  dataBackend: "postgres",
  environmentId: "fictional",
  region: "ap-shanghai",
  clientId: "fictional-client",
  issuer: "cloudbase:ap-shanghai:fictional",
} as const;
const base = {
  appUserId: appUserIdSchema.parse("fictional-owner"),
  subject: "fictional-subject",
  issuer: config.issuer,
  environmentId: config.environmentId,
  clientId: config.clientId,
  sessionId: randomUUID(),
  identityId: randomUUID(),
  version: "1",
  authenticatedAt: "2026-01-01 00:00:00+00",
  absoluteExpiresAt: "2026-01-08 00:00:00+00",
  idleExpiresAt: "2026-01-02 00:00:00+00",
};
const tokens = {
  accessToken: "synthetic-access",
  refreshToken: "synthetic-refresh",
};
function setup() {
  const call = vi.fn<AuthSql["call"]>().mockResolvedValue(base);
  const cipher = new CredentialCipher("v1", { v1: randomBytes(32) });
  return {
    call,
    cipher,
    repo: new PostgresSessionRepository({ call }, config, cipher),
    handle: randomBytes(32).toString("base64url"),
  };
}
it("atomically creates with full trusted identity; never sends plaintext tokens to SQL", async () => {
  const { repo, call } = setup();
  const now = 1780000000;
  const identity = verifiedAuthIdentitySchema.parse({
    identity: {
      provider: "cloudbase",
      issuer: config.issuer,
      subject: base.subject,
    },
    authenticatedAt: now - 1,
    expiresAt: now + 3600,
  });
  const mapping = {
    identity: identity.identity,
    appUserId: base.appUserId,
    createdAt: { seconds: now, nanoseconds: 0 },
  };
  const value = await repo.create(
    identity,
    mapping,
    tokens,
    { seconds: now + 3600, nanoseconds: 0 },
    now,
  );
  expect(value.handle).toHaveLength(43);
  expect(call).toHaveBeenCalledTimes(1);
  const [role, fn, args] = call.mock.calls[0];
  expect([role, fn]).toEqual(["worker", "create_session_envelope"]);
  expect(args).toHaveLength(15);
  expect(args[0]).toEqual(Buffer.from(sessionHandleHash(value.handle), "hex"));
  expect(JSON.stringify(args)).not.toContain(tokens.refreshToken);
  expect(JSON.stringify(args)).not.toContain(tokens.accessToken);
  await expect(
    repo.create(
      identity,
      { ...mapping, identity: { ...mapping.identity, subject: "other" } },
      tokens,
      { seconds: now + 3600, nanoseconds: 0 },
      now,
    ),
  ).rejects.toThrow("REJECTED");
  expect(call).toHaveBeenCalledTimes(1);
});
it("binds every read/touch/revoke to server deployment and rejects foreign metadata", async () => {
  const { repo, call, handle } = setup();
  await repo.read(handle);
  await repo.touch(handle);
  await repo.revoke(handle);
  await repo.revokeAll(handle);
  expect(call.mock.calls.map((c) => c.slice(0, 2))).toEqual([
    ["gateway", "read_bound_session"],
    ["gateway", "touch_bound_session"],
    ["gateway", "revoke_bound_session"],
    ["gateway", "revoke_sibling_sessions"],
  ]);
  for (const [, , args] of call.mock.calls)
    expect(args.slice(1)).toEqual([config.environmentId, config.clientId]);
  call.mockResolvedValue({ ...base, environmentId: "foreign" });
  expect(await repo.read(handle)).toBeNull();
  call.mockRejectedValue(new SessionStorageError("UNAVAILABLE"));
  await expect(repo.read(handle)).rejects.toThrow("UNAVAILABLE");
});
it("read-only credential access does not claim refresh; rekey uses CAS and preserves generation", async () => {
  const { repo, call, cipher, handle } = setup();
  const enc = cipher.encrypt(
    tokens,
    sessionHandleHash(handle),
    {
      appUserId: base.appUserId,
      subject: base.subject,
      issuer: base.issuer,
      environmentId: base.environmentId,
      clientId: base.clientId,
    },
    "4",
  );
  const row = {
    ...base,
    ciphertext: enc.ciphertext.toString("hex"),
    nonce: enc.nonce.toString("hex"),
    tag: enc.tag.toString("hex"),
    keyVersion: enc.keyVersion,
    tokenFingerprint: "ab".repeat(32),
    accessExpiresAt: base.absoluteExpiresAt,
    generation: "4",
    envelopeVersion: "8",
    refreshState: "idle",
    operationId: null,
    lastCompletedOperation: null,
  };
  call.mockResolvedValue(row);
  const result = await repo.credentials(handle);
  expect(repo.decrypt(handle, result)).toEqual(tokens);
  await repo.rotate(handle);
  expect(call.mock.calls.map((c) => c[1])).toEqual([
    "read_envelope",
    "read_envelope",
    "rotate_envelope",
  ]);
  expect(call.mock.calls[2][2].slice(3, 5)).toEqual(["4", "8"]);
  call.mockResolvedValue({
    ...row,
    refreshState: "in_flight",
    operationId: randomUUID(),
  });
  await expect(repo.rotate(handle)).rejects.toThrow("CONFLICT");
});
it("rejects malformed metadata and sub-microsecond access expiry before SQL", async () => {
  const { repo, call, handle } = setup();
  call.mockResolvedValue({ ...base, version: "-1" });
  await expect(repo.read(handle)).rejects.toThrow("INVALID_DATA");
  const identity = verifiedAuthIdentitySchema.parse({
    identity: {
      provider: "cloudbase",
      issuer: config.issuer,
      subject: base.subject,
    },
    authenticatedAt: 1780000000,
    expiresAt: 1780003600,
  });
  const count = call.mock.calls.length;
  await expect(
    repo.create(
      identity,
      {
        identity: identity.identity,
        appUserId: base.appUserId,
        createdAt: { seconds: 1780000000, nanoseconds: 0 },
      },
      tokens,
      { seconds: 1780003600, nanoseconds: 1 },
      1780000000,
    ),
  ).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(count);
});
