import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CloudBaseTokenMetadata } from "@/server/auth/providers/cloudbase";
import { CloudBaseHttpAuthAdapter } from "@/server/auth/providers/cloudbase-http";
import {
  createCloudBaseFetchTransport,
  type CloudBaseHttpRequest,
  type CloudBaseHttpTransport,
} from "@/server/auth/providers/cloudbase-http-transport";
import {
  readAuthConfig,
  type CloudBaseAuthConfig,
} from "@/server/auth/providers/config";
import { createAuthProvider } from "@/server/auth/providers/factory";

const config = readAuthConfig({
  AUTH_PROVIDER: "cloudbase",
  DATA_BACKEND: "postgres",
  CLOUDBASE_AUTH_ENV_ID: "fictional-cn-test",
  CLOUDBASE_AUTH_REGION: "ap-shanghai",
  CLOUDBASE_AUTH_CLIENT_ID: "fictional-client",
}) as CloudBaseAuthConfig;
const accessToken = "synthetic-access-token";
const fingerprint = createHash("sha256").update(accessToken).digest("hex");
const proof = { kind: "cloudbase_access_token", accessToken } as const;
const context = { addressKey: "a".repeat(64), networkKey: "b".repeat(64) };
const metadata: CloudBaseTokenMetadata = {
  tokenFingerprint: fingerprint,
  environmentId: config.environmentId,
  clientId: config.clientId,
  subject: "fictional-subject",
  authenticatedAt: 900,
  expiresAt: 4600,
};
const inspection = {
  token_type: "Bearer",
  client_id: config.clientId,
  sub: metadata.subject,
  scope: "user sso",
};
const profile = {
  sub: metadata.subject,
  status: "ACTIVE",
  internal_user_type: "generalUser",
  email: "fictional@example.invalid",
  meta: { private: "synthetic-private-profile" },
};
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function fixture(values?: Response[]) {
  const queue = values ?? [json(inspection), json(profile)];
  const transport = vi.fn<CloudBaseHttpTransport>(async () => {
    const response = queue.shift();
    if (!response) throw new Error("unexpected mock HTTP call");
    return response;
  });
  const consume = vi.fn().mockResolvedValue(true);
  const find = vi.fn().mockResolvedValue(metadata);
  const adapter = new CloudBaseHttpAuthAdapter(config, transport, {
    nowSeconds: () => 1000,
    rateLimiter: { consume },
    tokenMetadata: { find },
  });
  return { adapter, transport, consume, find };
}
afterEach(() => vi.useRealTimers());

describe("CloudBase HTTP request contracts", () => {
  it("sends ANY email OTP with a fixed URL/client and strips account enumeration data", async () => {
    const { adapter, transport, consume } = fixture([
      json({
        verification_id: "synthetic-challenge",
        expires_in: 600,
        is_user: true,
      }),
    ]);
    expect(transport).not.toHaveBeenCalled();
    expect(
      await adapter.sendEmailCode(
        { email: "fictional@example.invalid" },
        context,
      ),
    ).toEqual({ verificationId: "synthetic-challenge", expiresIn: 600 });
    const request = transport.mock.calls[0][0];
    expect(request.url).toBe(
      "https://fictional-cn-test.api.tcloudbasegateway.com/auth/v1/verification?client_id=fictional-client",
    );
    expect(request.method).toBe("POST");
    expect(JSON.parse(request.body!)).toEqual({
      email: "fictional@example.invalid",
      target: "ANY",
    });
    expect(request.headers.Authorization).toBeUndefined();
    expect(consume).toHaveBeenCalledWith(
      {
        ...context,
        operation: "email_send",
        environmentId: config.environmentId,
        clientId: config.clientId,
      },
      expect.any(AbortSignal),
    );
  });
  it("verifies six-digit OTP using the documented request body", async () => {
    const { adapter, transport } = fixture([
      json({
        verification_token: "synthetic-verification-token",
        expires_in: 600,
      }),
    ]);
    expect(
      await adapter.verifyEmailCode(
        { verificationId: "synthetic-challenge", code: "123456" },
        context,
      ),
    ).toEqual({
      verificationToken: "synthetic-verification-token",
      expiresIn: 600,
    });
    expect(transport.mock.calls[0][0].url).toContain(
      "/auth/v1/verification/verify?client_id=",
    );
    expect(JSON.parse(transport.mock.calls[0][0].body!)).toEqual({
      verification_id: "synthetic-challenge",
      verification_code: "123456",
    });
  });
  it("authenticates login response through introspection and profile, without a session or DB", async () => {
    const { adapter, transport } = fixture([
      json({
        token_type: "Bearer",
        access_token: accessToken,
        refresh_token: "synthetic-refresh-token",
        expires_in: 3600,
        sub: metadata.subject,
      }),
      json(inspection),
      json(profile),
    ]);
    const result = await adapter.signInWithVerificationToken(
      { verificationToken: "synthetic-verification-token" },
      context,
    );
    expect(result).toEqual({
      accessToken,
      refreshToken: "synthetic-refresh-token",
      identity: {
        identity: {
          provider: "cloudbase",
          issuer: config.issuer,
          subject: metadata.subject,
        },
        authenticatedAt: 1000,
        expiresAt: 4600,
      },
    });
    expect(transport).toHaveBeenCalledTimes(3);
    expect(JSON.parse(transport.mock.calls[0][0].body!)).toEqual({
      verification_token: "synthetic-verification-token",
    });
    expect(JSON.stringify(result)).not.toMatch(
      /fictional@example|synthetic-private-profile|is_user|appUserId/,
    );
  });
  it("verifies the exact opaque token online without interpreting a JWT or email", async () => {
    const { adapter, transport, find } = fixture();
    const result = await adapter.verifyLoginProof(proof);
    expect(find).toHaveBeenCalledWith(fingerprint, expect.any(AbortSignal));
    expect(result.identity).toEqual({
      provider: "cloudbase",
      issuer: config.issuer,
      subject: metadata.subject,
    });
    expect(Object.isFrozen(result.identity)).toBe(true);
    expect(
      transport.mock.calls.map(([request]) => new URL(request.url).pathname),
    ).toEqual(["/auth/v1/token/introspect", "/auth/v1/user/me"]);
    for (const [request] of transport.mock.calls) {
      expect(request.headers.Authorization).toBe(`Bearer ${accessToken}`);
      expect(request.method).toBe("GET");
      expect(request.body).toBeUndefined();
      expect(request.url).not.toContain(accessToken);
    }
  });
  it("repeated verified login resolves the same tuple and does not allocate appUserIds", async () => {
    const { adapter, transport } = fixture([
      json(inspection),
      json(profile),
      json(inspection),
      json(profile),
    ]);
    const first = await adapter.verifyLoginProof(proof);
    expect(await adapter.verifyLoginProof(proof)).toEqual(first);
    expect(transport).toHaveBeenCalledTimes(4);
    expect(first).not.toHaveProperty("appUserId");
  });
  it("works only through the explicitly injected selected factory loader", async () => {
    const { adapter } = fixture();
    const firebase = vi.fn();
    const provider = createAuthProvider(
      config,
      { cloudbase: async () => adapter, firebase },
      () => 1000,
    );
    expect((await provider.verifyLoginProof(proof)).identity.issuer).toBe(
      config.issuer,
    );
    expect(firebase).not.toHaveBeenCalled();
  });
  it("uses a fixed deployment per instance without cross-environment caches", async () => {
    const otherConfig = {
      ...config,
      environmentId: "fictional-other",
      issuer: "cloudbase:ap-shanghai:fictional-other",
    };
    const { transport } = fixture();
    const other = new CloudBaseHttpAuthAdapter(otherConfig, transport, {
      nowSeconds: () => 1000,
      tokenMetadata: {
        find: async () => ({ ...metadata, environmentId: "fictional-other" }),
      },
    });
    await other.verifyLoginProof(proof);
    expect(
      transport.mock.calls.every(
        ([request]) =>
          new URL(request.url).hostname ===
          "fictional-other.api.tcloudbasegateway.com",
      ),
    ).toBe(true);
  });
});

describe("CloudBase isolation and fail-closed boundaries", () => {
  it.each([
    { clientId: "other-client" },
    { environmentId: "other-env" },
    { tokenFingerprint: "c".repeat(64) },
    { subject: "" },
    { authenticatedAt: 1001 },
  ])(
    "rejects wrong/invalid trusted token metadata before HTTP %#",
    async (change) => {
      const { adapter, find, transport } = fixture();
      find.mockResolvedValue({ ...metadata, ...change });
      await expect(adapter.verifyLoginProof(proof)).rejects.toBeInstanceOf(
        Error,
      );
      expect(transport).not.toHaveBeenCalled();
    },
  );
  it("rejects expired metadata before HTTP and expiration during profile lookup", async () => {
    const { adapter, transport, find } = fixture();
    find.mockResolvedValue({ ...metadata, expiresAt: 1000 });
    await expect(adapter.verifyLoginProof(proof)).rejects.toMatchObject({
      code: "AUTH_EXPIRED",
    });
    expect(transport).not.toHaveBeenCalled();
    let now = 1000;
    transport.mockImplementation(async (request) => {
      if (request.url.includes("/user/me")) {
        now = 4600;
        return json(profile);
      }
      return json(inspection);
    });
    const expiring = new CloudBaseHttpAuthAdapter(config, transport, {
      nowSeconds: () => now,
      tokenMetadata: { find: async () => metadata },
    });
    await expect(expiring.verifyLoginProof(proof)).rejects.toMatchObject({
      code: "AUTH_EXPIRED",
    });
  });
  it("cannot invent expiry/authentication time for arbitrary external tokens", async () => {
    const { transport } = fixture();
    await expect(
      new CloudBaseHttpAuthAdapter(config, transport).verifyLoginProof(proof),
    ).rejects.toMatchObject({ code: "AUTH_CONFIGURATION_INVALID" });
    const unknown = new CloudBaseHttpAuthAdapter(config, transport, {
      tokenMetadata: { find: async () => null },
    });
    await expect(unknown.verifyLoginProof(proof)).rejects.toMatchObject({
      code: "AUTH_INVALID_PROOF",
    });
    expect(transport).not.toHaveBeenCalled();
  });
  it.each([
    [{}, "AUTH_INVALID_PROOF"],
    [{ ...inspection, client_id: "other-client" }, "AUTH_IDENTITY_MISMATCH"],
    [{ ...inspection, sub: "forged-subject" }, "AUTH_IDENTITY_MISMATCH"],
    [{ ...inspection, token_type: "Basic" }, "AUTH_INVALID_PROOF"],
    [{ ...inspection, scope: "anonymous" }, "AUTH_INVALID_PROOF"],
    [{ ...inspection, scope: "user admin" }, "AUTH_INVALID_PROOF"],
    [{ ...inspection, scope: "user service_account" }, "AUTH_INVALID_PROOF"],
  ])(
    "rejects invalid/revoked, cross-client and non-user introspection %#",
    async (body, code) => {
      const { adapter, transport } = fixture([json(body)]);
      await expect(adapter.verifyLoginProof(proof)).rejects.toMatchObject({
        code,
      });
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    [{ ...profile, sub: "forged-subject" }, "AUTH_IDENTITY_MISMATCH"],
    [{ ...profile, status: "BLOCKED" }, "AUTH_INVALID_PROOF"],
    [{ ...profile, status: "PENDING" }, "AUTH_INVALID_PROOF"],
    [{ ...profile, internal_user_type: "administrator" }, "AUTH_INVALID_PROOF"],
    [
      { ...profile, internal_user_type: "service_account" },
      "AUTH_INVALID_PROOF",
    ],
    [{ ...profile, status: "UNKNOWN" }, "AUTH_PROVIDER_UNAVAILABLE"],
    [{ status: "ACTIVE" }, "AUTH_PROVIDER_UNAVAILABLE"],
  ])(
    "rejects mismatched, blocked, pending, invalid-status or admin profiles %#",
    async (body, code) => {
      const { adapter } = fixture([json(inspection), json(body)]);
      await expect(adapter.verifyLoginProof(proof)).rejects.toMatchObject({
        code,
      });
    },
  );
  it.each([
    { sub: profile.sub },
    { sub: profile.sub, status: "DEFAULT" },
    { sub: profile.sub, status: "ACTIVE", internal_user_type: null },
    { sub: profile.sub, internal_user_type: "generalUser" },
  ])(
    "accepts matching user/me profiles with omitted/DEFAULT/ACTIVE status and omitted/null/generalUser type %#",
    async (body) => {
      const { adapter } = fixture([json(inspection), json(body)]);
      const verified = await adapter.verifyLoginProof(proof);
      expect(verified.identity).toEqual({
        provider: "cloudbase",
        issuer: config.issuer,
        subject: profile.sub,
      });
    },
  );
  it("does not trust response subject/email or tokens alone to skip verification", async () => {
    const { adapter } = fixture([
      json({
        token_type: "Bearer",
        access_token: accessToken,
        refresh_token: "synthetic-refresh-token",
        expires_in: 3600,
        sub: "forged-login-subject",
      }),
      json(inspection),
    ]);
    await expect(
      adapter.signInWithVerificationToken(
        { verificationToken: "synthetic-verification-token" },
        context,
      ),
    ).rejects.toMatchObject({ code: "AUTH_IDENTITY_MISMATCH" });
  });
  it.each([
    { email: "not-an-email" },
    { email: "fictional@example.invalid", issuer: "untrusted" },
    { email: "fictional@example.invalid", url: "https://untrusted.example" },
    { email: "fictional@example.invalid", appUserId: "untrusted" },
  ])("rejects invalid or extra request fields %#", async (input) => {
    const { adapter, transport } = fixture();
    await expect(adapter.sendEmailCode(input, context)).rejects.toMatchObject({
      code: "AUTH_INVALID_PROOF",
    });
    expect(transport).not.toHaveBeenCalled();
  });
  it.each(["", "12345", "1234567", "abcdef"])(
    "rejects malformed OTP %#",
    async (code) => {
      const { adapter, transport } = fixture();
      await expect(
        adapter.verifyEmailCode(
          { verificationId: "synthetic-challenge", code },
          context,
        ),
      ).rejects.toMatchObject({ code: "AUTH_INVALID_PROOF" });
      expect(transport).not.toHaveBeenCalled();
    },
  );
  it("requires shared rate limiting for every OTP operation, without an in-process substitute", async () => {
    const { transport } = fixture();
    const adapter = new CloudBaseHttpAuthAdapter(config, transport);
    for (const operation of [
      () =>
        adapter.sendEmailCode({ email: "fictional@example.invalid" }, context),
      () =>
        adapter.verifyEmailCode(
          { verificationId: "synthetic-challenge", code: "123456" },
          context,
        ),
      () =>
        adapter.signInWithVerificationToken(
          { verificationToken: "synthetic-verification-token" },
          context,
        ),
    ])
      await expect(operation()).rejects.toMatchObject({
        code: "AUTH_CONFIGURATION_INVALID",
      });
    expect(transport).not.toHaveBeenCalled();
  });
  it("denies exhausted buckets and limiter outages before sending mail", async () => {
    const { adapter, consume, transport } = fixture();
    consume.mockResolvedValue(false);
    await expect(
      adapter.sendEmailCode({ email: "fictional@example.invalid" }, context),
    ).rejects.toMatchObject({ code: "AUTH_RATE_LIMITED" });
    consume.mockRejectedValue(new Error("synthetic-private-store"));
    await expect(
      adapter.sendEmailCode({ email: "fictional@example.invalid" }, context),
    ).rejects.toMatchObject({ code: "AUTH_PROVIDER_UNAVAILABLE" });
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("HTTP errors, deadlines and privacy", () => {
  it.each([
    [400, "AUTH_INVALID_PROOF"],
    [401, "AUTH_INVALID_PROOF"],
    [403, "AUTH_INVALID_PROOF"],
    [404, "AUTH_INVALID_PROOF"],
    [429, "AUTH_RATE_LIMITED"],
    [500, "AUTH_PROVIDER_UNAVAILABLE"],
    [502, "AUTH_PROVIDER_UNAVAILABLE"],
    [503, "AUTH_PROVIDER_UNAVAILABLE"],
  ])("maps HTTP %s without raw details or retry", async (status, code) => {
    const { adapter, transport } = fixture([
      json(
        {
          error: "synthetic-sensitive-error",
          error_description: "synthetic-private-body",
        },
        status,
      ),
    ]);
    await expect(
      adapter.sendEmailCode({ email: "fictional@example.invalid" }, context),
    ).rejects.toMatchObject({ code, message: code });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it.each([
    "not_found",
    "user_not_found",
    "already_exists",
    "invalid_verification_code",
    "user_blocked",
    "unauthorized_client",
  ])("does not expose enumeration distinctions: %s", async (error) => {
    const { adapter } = fixture([
      json(
        {
          error,
          error_code: 4001,
          error_description: "synthetic-private-body",
        },
        400,
      ),
    ]);
    await expect(
      adapter.sendEmailCode({ email: "fictional@example.invalid" }, context),
    ).rejects.toMatchObject({
      code: "AUTH_INVALID_PROOF",
      message: "AUTH_INVALID_PROOF",
    });
  });
  it.each([
    ["token_expired", "AUTH_EXPIRED"],
    ["ACCESS_TOKEN_DISABLED", "AUTH_REVOKED"],
    ["captcha_required", "AUTH_RATE_LIMITED"],
  ])("maps allowlisted token/captcha failures %s", async (error, code) => {
    const { adapter } = fixture([json({ error }, 401)]);
    await expect(adapter.verifyLoginProof(proof)).rejects.toMatchObject({
      code,
    });
  });
  it.each([
    new Response("synthetic-invalid-json", {
      headers: { "Content-Type": "application/json" },
    }),
    new Response("<html>synthetic-body</html>", {
      headers: { "Content-Type": "text/html" },
    }),
    new Response("{}", {
      status: 302,
      headers: {
        "Content-Type": "application/json",
        Location: "https://untrusted.example",
      },
    }),
    json({ unexpected: "synthetic-private-body" }),
    json({ verification_id: "synthetic", expires_in: 0 }),
    json({ verification_id: "synthetic", expires_in: 999999 }),
    json({
      verification_id: "synthetic",
      expires_in: 600,
      padding: "x".repeat(33000),
    }),
  ])(
    "rejects malformed, redirected, unbounded or invalid responses %#",
    async (response) => {
      const { adapter } = fixture([response]);
      await expect(
        adapter.sendEmailCode({ email: "fictional@example.invalid" }, context),
      ).rejects.toMatchObject({ code: "AUTH_PROVIDER_UNAVAILABLE" });
    },
  );
  it("rejects 200 error envelopes instead of accepting a false success", async () => {
    const { adapter } = fixture([json({ error: "invalid_verification_code" })]);
    await expect(
      adapter.verifyEmailCode(
        { verificationId: "synthetic-challenge", code: "123456" },
        context,
      ),
    ).rejects.toMatchObject({ code: "AUTH_INVALID_PROOF" });
  });
  it("sanitizes network errors without producing any console diagnostics", async () => {
    const logs = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ];
    const { adapter, transport } = fixture();
    transport.mockRejectedValue(
      Object.assign(new Error("synthetic-secret-token email OTP raw body"), {
        cause: { Authorization: "synthetic-secret" },
      }),
    );
    let caught: unknown;
    try {
      await adapter.verifyLoginProof(proof);
    } catch (error) {
      caught = error;
    }
    expect(String(caught)).toBe("AuthProviderError: AUTH_PROVIDER_UNAVAILABLE");
    expect(JSON.stringify(caught)).not.toMatch(
      /synthetic|Authorization|cause|email|OTP/,
    );
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
  it("bounds even a transport that ignores AbortSignal, without retrying", async () => {
    vi.useFakeTimers();
    const { adapter, transport } = fixture();
    transport.mockImplementation(() => new Promise(() => undefined));
    const pending = expect(
      adapter.verifyLoginProof(proof),
    ).rejects.toMatchObject({ code: "AUTH_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(10000);
    await pending;
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][0].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("cancels stalled response reads and bounds limiter/store waits", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const { adapter, consume } = fixture([
      new Response(new ReadableStream({ cancel }), {
        headers: { "Content-Type": "application/json" },
      }),
    ]);
    const pending = expect(
      adapter.sendEmailCode({ email: "fictional@example.invalid" }, context),
    ).rejects.toMatchObject({ code: "AUTH_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(10000);
    await pending;
    expect(cancel).toHaveBeenCalledTimes(1);
    consume.mockImplementation(() => new Promise(() => undefined));
    const next = expect(
      adapter.sendEmailCode({ email: "fictional@example.invalid" }, context),
    ).rejects.toMatchObject({ code: "AUTH_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(10000);
    await next;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("rejects caller cancellation before any HTTP call", async () => {
    const { adapter, transport } = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(
      adapter.verifyLoginProof(proof, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "AUTH_TIMEOUT" });
    expect(transport).not.toHaveBeenCalled();
  });
  it("shares one overall budget across multi-step login", async () => {
    vi.useFakeTimers();
    const { adapter, transport } = fixture();
    transport.mockImplementation(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 6000));
      return request.url.includes("/signin?")
        ? json({
            token_type: "Bearer",
            access_token: accessToken,
            refresh_token: "synthetic-refresh-token",
            expires_in: 3600,
            sub: metadata.subject,
          })
        : json(inspection);
    });
    const pending = expect(
      adapter.signInWithVerificationToken(
        { verificationToken: "synthetic-verification-token" },
        context,
      ),
    ).rejects.toMatchObject({ code: "AUTH_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(10000);
    await pending;
    expect(transport).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3000);
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("creates no global transport and restricts fetch redirects and ambient credentials", async () => {
    const fetcher = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(json({}));
    const transport = createCloudBaseFetchTransport(fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    const request: CloudBaseHttpRequest = {
      url: "https://fictional-cn-test.api.tcloudbasegateway.com/auth/v1/user/me",
      method: "GET",
      headers: {},
      signal: new AbortController().signal,
    };
    await transport(request);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      request.url,
      expect.objectContaining({
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: request.signal,
      }),
    );
  });
  it("keeps credential protection precise and leaves existing auth wiring untouched", () => {
    const ignore = readFileSync(".gitignore", "utf8");
    expect(ignore).toContain(
      "/mindtrace-prod-firebase-adminsdk-fbsvc-f9549b0c2b.json",
    );
    expect(ignore).toContain("*-firebase-adminsdk-*.json");
    for (const path of [
      "src/server/auth/session.ts",
      "src/app/api/v1/auth/session/route.ts",
      "src/features/auth/components/auth-form.tsx",
    ])
      expect(readFileSync(path, "utf8")).not.toContain("cloudbase-http");
  });
});
