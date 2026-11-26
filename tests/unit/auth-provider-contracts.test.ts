import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  readAuthConfig,
  validateAuthConfig,
} from "@/server/auth/providers/config";
import {
  AuthProviderError,
  loginProofSchema,
  sanitizeAuthError,
  sessionIdentitySchema,
  verifiedAuthIdentitySchema,
  type LoginProof,
} from "@/server/auth/providers/contracts";
import { createAuthProvider } from "@/server/auth/providers/factory";

const cnEnv = {
  AUTH_PROVIDER: "cloudbase",
  DATA_BACKEND: "postgres",
  CLOUDBASE_AUTH_ENV_ID: "fictional-cn-test",
  CLOUDBASE_AUTH_REGION: "ap-shanghai",
  CLOUDBASE_AUTH_CLIENT_ID: "fictional-client",
};
const firebase = readAuthConfig({ FIREBASE_PROJECT_ID: "fictional-global" });
const cloudbase = readAuthConfig(cnEnv);
const firebaseProof = {
  kind: "firebase_id_token",
  idToken: "synthetic-firebase-proof",
} as const;
const cloudbaseProof = {
  kind: "cloudbase_access_token",
  accessToken: "synthetic-cloudbase-proof",
} as const;
function identity(provider: "firebase" | "cloudbase" = "cloudbase") {
  return verifiedAuthIdentitySchema.parse({
    identity: {
      provider,
      issuer: provider === "firebase" ? firebase.issuer : cloudbase.issuer,
      subject: "fictional-subject",
    },
    authenticatedAt: 100,
    expiresAt: 200,
  });
}

describe("deployment auth configuration", () => {
  it("defaults to the unchanged Firebase/Firestore project fallback", () => {
    expect(readAuthConfig({})).toEqual({
      provider: "firebase",
      dataBackend: "firestore",
      projectId: "mindtrace-demo",
      issuer: "https://securetoken.google.com/mindtrace-demo",
    });
    expect(
      readAuthConfig({ GCLOUD_PROJECT: "fictional-gcloud" }),
    ).toMatchObject({
      projectId: "fictional-gcloud",
    });
    expect(
      readAuthConfig({
        FIREBASE_PROJECT_ID: "fictional-preferred",
        GCLOUD_PROJECT: "fictional-other",
      }),
    ).toMatchObject({ projectId: "fictional-preferred" });
  });
  it("does not select auth from market, locale, AI or stray CloudBase settings", () => {
    expect(
      readAuthConfig({
        ...cnEnv,
        AUTH_PROVIDER: undefined,
        DATA_BACKEND: undefined,
        APP_MARKET: "cn",
        AI_PROVIDER: "qwen",
        locale: "zh-CN",
      }),
    ).toMatchObject({ provider: "firebase", dataBackend: "firestore" });
  });
  it("accepts only an explicitly complete CloudBase/Postgres deployment", () => {
    expect(cloudbase).toEqual({
      provider: "cloudbase",
      dataBackend: "postgres",
      environmentId: "fictional-cn-test",
      region: "ap-shanghai",
      clientId: "fictional-client",
      issuer: "cloudbase:ap-shanghai:fictional-cn-test",
    });
    expect(Object.isFrozen(cloudbase)).toBe(true);
  });
  it.each([
    { AUTH_PROVIDER: "firebase", DATA_BACKEND: "postgres" },
    { ...cnEnv, DATA_BACKEND: "firestore" },
    { ...cnEnv, DATA_BACKEND: undefined },
    { AUTH_PROVIDER: undefined, DATA_BACKEND: "postgres" },
    { AUTH_PROVIDER: "other" },
    { AUTH_PROVIDER: "" },
    { DATA_BACKEND: "" },
    { DATA_BACKEND: "other" },
  ])("rejects unsupported/implicit deployment combinations %#", (env) => {
    expect(() => readAuthConfig(env)).toThrow("AUTH_CONFIGURATION_INVALID");
  });
  it.each([
    "CLOUDBASE_AUTH_ENV_ID",
    "CLOUDBASE_AUTH_REGION",
    "CLOUDBASE_AUTH_CLIENT_ID",
  ])("requires non-empty %s without a fallback", (key) => {
    for (const value of [undefined, "", " ", "invalid/segment"]) {
      expect(() => readAuthConfig({ ...cnEnv, [key]: value })).toThrow(
        "AUTH_CONFIGURATION_INVALID",
      );
    }
  });
  it("binds issuer to validated deployment components, not an override or URL", () => {
    expect(
      readAuthConfig({ ...cnEnv, CLOUDBASE_AUTH_ISSUER: "untrusted" }),
    ).toEqual(cloudbase);
    for (const value of [
      { ...cloudbase, issuer: "cloudbase:ap-shanghai:other" },
      { ...firebase, issuer: "https://untrusted.example" },
      { ...cloudbase, environmentId: "../other" },
      { ...cloudbase, endpoint: "https://untrusted.example" },
    ])
      expect(() => validateAuthConfig(value)).toThrow(
        "AUTH_CONFIGURATION_INVALID",
      );
  });
  it("does not retain configuration values in errors", () => {
    try {
      readAuthConfig({ AUTH_PROVIDER: "synthetic-private-token" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AuthProviderError);
      expect(String(error)).toBe(
        "AuthProviderError: AUTH_CONFIGURATION_INVALID",
      );
      expect(JSON.stringify(error)).not.toContain("synthetic-private-token");
    }
  });
});

describe("provider-independent identity contracts", () => {
  it.each(["firebase", "cloudbase"] as const)(
    "accepts a minimal %s identity without email or appUserId",
    (provider) => {
      expect(identity(provider).identity.provider).toBe(provider);
    },
  );
  it.each([
    { uid: "untrusted" },
    { email: "fictional@example.invalid" },
    { appUserId: "untrusted" },
    { raw: "synthetic-provider-body" },
  ])("rejects extra provider response data %#", (extra) => {
    expect(
      verifiedAuthIdentitySchema.safeParse({ ...identity(), ...extra }).success,
    ).toBe(false);
  });
  it("requires a repository-resolved appUserId in a separate session identity", () => {
    expect(sessionIdentitySchema.safeParse(identity()).success).toBe(false);
    expect(
      sessionIdentitySchema.parse({
        ...identity(),
        appUserId: "cn_00000000-0000-4000-8000-000000000001",
      }).identity,
    ).toEqual(identity().identity);
  });
  it.each(["", " ", "has whitespace", "a".repeat(16385)])(
    "rejects empty, malformed or unbounded proofs %#",
    (idToken) => {
      expect(
        loginProofSchema.safeParse({ ...firebaseProof, idToken }).success,
      ).toBe(false);
    },
  );
});

describe("lazy isolated auth factory", () => {
  it.each([
    [firebase, firebaseProof, "firebase"],
    [cloudbase, cloudbaseProof, "cloudbase"],
  ] as const)(
    "loads only the selected adapter %#",
    async (config, proof, name) => {
      const verify = vi.fn().mockResolvedValue(identity(name));
      const loaders = {
        firebase: vi.fn(async () => ({
          name: "firebase" as const,
          verifyLoginProof: verify,
        })),
        cloudbase: vi.fn(async () => ({
          name: "cloudbase" as const,
          verifyLoginProof: verify,
        })),
      };
      const provider = createAuthProvider(config, loaders, () => 150);
      expect(loaders.firebase).not.toHaveBeenCalled();
      expect(loaders.cloudbase).not.toHaveBeenCalled();
      const result = await provider.verifyLoginProof(proof);
      expect(loaders[name]).toHaveBeenCalledExactlyOnceWith(config);
      expect(
        loaders[name === "firebase" ? "cloudbase" : "firebase"],
      ).not.toHaveBeenCalled();
      expect(verify).toHaveBeenCalledExactlyOnceWith(proof, undefined);
      expect(result).toEqual(identity(name));
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.identity)).toBe(true);
    },
  );
  it.each([firebase, cloudbase])(
    "does not provide an implicit live adapter %#",
    async (config) => {
      const provider = createAuthProvider(config);
      await expect(
        provider.verifyLoginProof(
          config.provider === "firebase" ? firebaseProof : cloudbaseProof,
        ),
      ).rejects.toMatchObject({ code: "AUTH_ADAPTER_NOT_IMPLEMENTED" });
    },
  );
  it("does not fall back or retry when selected adapter loading fails", async () => {
    const other = vi.fn();
    const selected = vi.fn().mockRejectedValue(new Error("synthetic-secret"));
    const provider = createAuthProvider(cloudbase, {
      cloudbase: selected,
      firebase: other,
    });
    await expect(
      provider.verifyLoginProof(cloudbaseProof),
    ).rejects.toMatchObject({
      code: "AUTH_PROVIDER_UNAVAILABLE",
    });
    expect(selected).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });
  it.each([
    { proof: firebaseProof, code: "AUTH_IDENTITY_MISMATCH" },
    {
      proof: { ...cloudbaseProof, uid: "untrusted" },
      code: "AUTH_INVALID_PROOF",
    },
  ])(
    "rejects wrong/extra proof claims before loading %#",
    async ({ proof, code }) => {
      const loader = vi.fn();
      await expect(
        createAuthProvider(cloudbase, { cloudbase: loader }).verifyLoginProof(
          proof as LoginProof,
        ),
      ).rejects.toMatchObject({ code });
      expect(loader).not.toHaveBeenCalled();
    },
  );
  it.each([
    [
      {
        ...identity(),
        identity: {
          ...identity().identity,
          issuer: "cloudbase:ap-shanghai:other",
        },
      },
      "AUTH_IDENTITY_MISMATCH",
    ],
    [identity("firebase"), "AUTH_IDENTITY_MISMATCH"],
    [{ ...identity(), expiresAt: 150 }, "AUTH_EXPIRED"],
    [{ ...identity(), authenticatedAt: 151 }, "AUTH_INVALID_PROOF"],
    [{ ...identity(), expiresAt: 99 }, "AUTH_INVALID_PROOF"],
    [
      { ...identity(), email: "fictional@example.invalid" },
      "AUTH_INVALID_PROOF",
    ],
    [
      { ...identity(), identity: { ...identity().identity, subject: "" } },
      "AUTH_INVALID_PROOF",
    ],
  ])(
    "rejects wrong environment, expired or malformed verified results %#",
    async (value, code) => {
      const verify = vi.fn().mockResolvedValue(value);
      const provider = createAuthProvider(
        cloudbase,
        {
          cloudbase: async () => ({
            name: "cloudbase",
            verifyLoginProof: verify,
          }),
        },
        () => 150,
      );
      await expect(
        provider.verifyLoginProof(cloudbaseProof),
      ).rejects.toMatchObject({ code });
      expect(verify).toHaveBeenCalledTimes(1);
    },
  );
  it("rejects a loader returning the wrong adapter", async () => {
    const verify = vi.fn();
    const provider = createAuthProvider(cloudbase, {
      cloudbase: vi
        .fn()
        .mockResolvedValue({ name: "firebase", verifyLoginProof: verify }),
    });
    await expect(
      provider.verifyLoginProof(cloudbaseProof),
    ).rejects.toMatchObject({ code: "AUTH_IDENTITY_MISMATCH" });
    expect(verify).not.toHaveBeenCalled();
  });
  it.each([
    "AUTH_REVOKED",
    "AUTH_TIMEOUT",
    "AUTH_RATE_LIMITED",
    "AUTH_PROVIDER_UNAVAILABLE",
  ] as const)("preserves only the allowlisted error code %s", async (code) => {
    const original = Object.assign(new AuthProviderError(code), {
      message: "synthetic-secret body token email",
      cause: { token: "synthetic-secret" },
    });
    const provider = createAuthProvider(cloudbase, {
      cloudbase: async () => ({
        name: "cloudbase",
        verifyLoginProof: vi.fn().mockRejectedValue(original),
      }),
    });
    try {
      await provider.verifyLoginProof(cloudbaseProof);
      expect.unreachable();
    } catch (error) {
      expect(error).not.toBe(original);
      expect(String(error)).toBe(`AuthProviderError: ${code}`);
      expect(JSON.stringify(error)).not.toMatch(/synthetic|cause|token|email/);
    }
  });
  it.each([
    new Error("synthetic-private-body"),
    { code: "AUTH_REVOKED", message: "synthetic-secret" },
    "synthetic-secret",
  ])("does not trust raw errors or retain their details %#", (error) => {
    const result = sanitizeAuthError(error);
    expect(result.code).toBe("AUTH_PROVIDER_UNAVAILABLE");
    expect(result.cause).toBeUndefined();
    expect(String(result)).not.toContain("synthetic");
  });
  it("forwards cancellation and rejects late completion after cancellation", async () => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const verify = vi.fn(async () => {
      controller.abort();
      return identity();
    });
    const loader = vi.fn(async () => ({
      name: "cloudbase" as const,
      verifyLoginProof: verify,
    }));
    const provider = createAuthProvider(
      cloudbase,
      { cloudbase: loader },
      () => 150,
    );
    await expect(
      provider.verifyLoginProof(cloudbaseProof, options),
    ).rejects.toMatchObject({ code: "AUTH_TIMEOUT" });
    expect(verify).toHaveBeenCalledExactlyOnceWith(cloudbaseProof, options);
    await expect(
      provider.verifyLoginProof(cloudbaseProof, options),
    ).rejects.toMatchObject({ code: "AUTH_TIMEOUT" });
    expect(loader).toHaveBeenCalledTimes(1);
  });
  it("revalidates factory configuration and rejects an invalid clock", async () => {
    expect(() =>
      createAuthProvider({ ...cloudbase, issuer: "untrusted" }),
    ).toThrow("AUTH_CONFIGURATION_INVALID");
    const provider = createAuthProvider(
      cloudbase,
      {
        cloudbase: async () => ({
          name: "cloudbase",
          verifyLoginProof: vi.fn().mockResolvedValue(identity()),
        }),
      },
      () => NaN,
    );
    await expect(
      provider.verifyLoginProof(cloudbaseProof),
    ).rejects.toMatchObject({ code: "AUTH_CONFIGURATION_INVALID" });
  });
  it("keeps every new module server-only without SDK, HTTP or database side effects", () => {
    for (const file of readdirSync("src/server/auth/providers")) {
      const source = readFileSync(`src/server/auth/providers/${file}`, "utf8");
      expect(source).toContain('import "server-only"');
      expect(source).not.toMatch(
        /from ["'](?:firebase|@cloudbase|pg)|fetch\(|console\.|initializeApp\(/,
      );
    }
    for (const file of [
      "src/server/auth/session.ts",
      "src/server/auth/access.ts",
      "src/app/api/v1/auth/session/route.ts",
      "src/features/auth/components/auth-form.tsx",
    ]) {
      expect(readFileSync(file, "utf8")).not.toContain("auth/providers");
    }
  });
});
