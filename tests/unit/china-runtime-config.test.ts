import { describe, expect, it } from "vitest";

import { ChinaAuthError } from "@/server/auth/china/security";
import {
  ChinaRuntimeConfigError,
  parseChinaDeletionWorkerConfig,
  parseChinaWebRuntimeConfig,
  summarizeChinaDeletionWorkerConfig,
  summarizeChinaWebRuntimeConfig,
  type EnvRecord,
} from "@/server/china-runtime/config";
import { createTrustedNetworkResolver } from "@/server/china-runtime/network";

// Clearly fictional 32-byte test keys (never real secrets).
const FAKE_SESSION_KEY_HEX = "11".repeat(32);
const FAKE_CHALLENGE_KEY_HEX = "22".repeat(32);
const FAKE_HMAC_KEY_BASE64 = Buffer.alloc(32, 0x33).toString("base64");

function makeValidWebEnv(overrides: EnvRecord = {}): EnvRecord {
  return {
    NODE_ENV: "production",
    APP_MARKET: "cn",
    AUTH_PROVIDER: "cloudbase",
    DATA_BACKEND: "postgres",
    APP_ORIGIN: "https://cn.mindtrace.example.test",
    POSTHOG_ENABLED: "false",
    POSTHOG_PROJECT_KEY: "",
    CLOUDBASE_AUTH_ENV_ID: "mindtrace-cn-prod-01",
    CLOUDBASE_AUTH_REGION: "ap-shanghai",
    CLOUDBASE_AUTH_CLIENT_ID: "mindtrace-web-client",
    MINDTRACE_CHINA_KEY_VERSION: "v2026_11",
    MINDTRACE_CHINA_SESSION_KEY: FAKE_SESSION_KEY_HEX,
    MINDTRACE_CHINA_CHALLENGE_KEY: FAKE_CHALLENGE_KEY_HEX,
    MINDTRACE_CHINA_HMAC_KEY: FAKE_HMAC_KEY_BASE64,
    MINDTRACE_PG_HOST: "pg.internal.example.test",
    MINDTRACE_PG_PORT: "5432",
    MINDTRACE_PG_DATABASE: "mindtrace_cn_prod",
    MINDTRACE_PG_TLS: "true",
    MINDTRACE_PG_APP_USER: "mt_app_login",
    MINDTRACE_PG_APP_PASSWORD: "fictional-app-password-secret",
    MINDTRACE_PG_IDENTITY_USER: "mt_identity_login",
    MINDTRACE_PG_IDENTITY_PASSWORD: "fictional-identity-password-secret",
    MINDTRACE_PG_AUTH_GATEWAY_USER: "mt_auth_gw_login",
    MINDTRACE_PG_AUTH_GATEWAY_PASSWORD: "fictional-auth-gw-password-secret",
    MINDTRACE_PG_AUTH_WORKER_USER: "mt_auth_wk_login",
    MINDTRACE_PG_AUTH_WORKER_PASSWORD: "fictional-auth-wk-password-secret",
    MINDTRACE_PG_DELETION_GATEWAY_USER: "mt_del_gw_login",
    MINDTRACE_PG_DELETION_GATEWAY_PASSWORD: "fictional-del-gw-password-secret",
    MINDTRACE_TRUSTED_PROXY_MODE: "single-header",
    MINDTRACE_TRUSTED_PROXY_HEADER: "x-real-ip",
    ...overrides,
  };
}

function makeValidWorkerEnv(overrides: EnvRecord = {}): EnvRecord {
  return {
    NODE_ENV: "production",
    APP_MARKET: "cn",
    AUTH_PROVIDER: "cloudbase",
    DATA_BACKEND: "postgres",
    POSTHOG_ENABLED: "false",
    POSTHOG_PROJECT_KEY: "",
    MINDTRACE_PG_HOST: "pg.internal.example.test",
    MINDTRACE_PG_PORT: "5432",
    MINDTRACE_PG_DATABASE: "mindtrace_cn_prod",
    MINDTRACE_PG_TLS: "true",
    MINDTRACE_PG_DELETION_WORKER_USER: "mt_del_wk_login",
    MINDTRACE_PG_DELETION_WORKER_PASSWORD: "fictional-del-wk-password-secret",
    CLOUDBASE_AUTH_ENV_ID: "mindtrace-cn-prod-01",
    CLOUDBASE_AUTH_REGION: "ap-shanghai",
    CLOUDBASE_CAM_SECRET_ID: "AKIDfictionalSecretId0001",
    CLOUDBASE_CAM_SECRET_KEY: "fictionalCamSecretKey0001",
    ...overrides,
  };
}

describe("parseChinaWebRuntimeConfig", () => {
  it("parses a valid production China web runtime config with AI fallback mode", () => {
    const config = parseChinaWebRuntimeConfig(makeValidWebEnv());

    expect(config.nodeEnv).toBe("production");
    expect(config.origin).toBe("https://cn.mindtrace.example.test");
    expect(config.auth.provider).toBe("cloudbase");
    expect(config.auth.issuer).toBe(
      "cloudbase:ap-shanghai:mindtrace-cn-prod-01",
    );
    expect(config.keys.version).toBe("v2026_11");
    expect(config.keys.session.byteLength).toBe(32);
    expect(config.keys.challenge.byteLength).toBe(32);
    expect(config.keys.hmac.byteLength).toBe(32);
    expect(config.postgres.application.tls).toBe(true);
    expect(config.postgres.deletionGateway.user).toBe("mt_del_gw_login");
    expect(config.proxy).toEqual({
      mode: "single-header",
      headerName: "x-real-ip",
    });
    expect(config.aiFeedback).toEqual({ enabled: false });

    const summary = summarizeChinaWebRuntimeConfig(config);
    expect(summary.posthogEnabled).toBe(false);
    expect(summary.aiFeedbackEnabled).toBe(false);
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("fictional-app-password-secret");
    expect(serialized).not.toContain(FAKE_SESSION_KEY_HEX);
    expect(serialized).not.toContain(FAKE_HMAC_KEY_BASE64);
  });

  it("parses a valid Qwen AI feedback configuration", () => {
    const config = parseChinaWebRuntimeConfig(
      makeValidWebEnv({
        AI_PROVIDER: "qwen",
        QWEN_API_KEY: "sk-fictional-qwen-key",
        QWEN_BASE_URL: "https://dashscope.example.test/compatible-mode/v1",
        QWEN_MODEL: "qwen-plus",
        QWEN_PROVIDER_TIMEOUT_MS: "20000",
      }),
    );

    expect(config.aiFeedback).toEqual({
      enabled: true,
      provider: "qwen",
      apiKey: "sk-fictional-qwen-key",
      baseUrl: "https://dashscope.example.test/compatible-mode/v1",
      model: "qwen-plus",
      timeoutMs: 20_000,
    });

    const summary = summarizeChinaWebRuntimeConfig(config);
    expect(summary.aiFeedbackEnabled).toBe(true);
    expect("aiModel" in summary && summary.aiModel).toBe("qwen-plus");
    expect(JSON.stringify(summary)).not.toContain("sk-fictional-qwen-key");
  });

  it("rejects international/Firebase/Gemini/PostHog cross-contamination", () => {
    const cases: Array<{ overrides: EnvRecord; expectedField: string }> = [
      {
        overrides: { AUTH_PROVIDER: "firebase" },
        expectedField: "AUTH_PROVIDER",
      },
      {
        overrides: { DATA_BACKEND: "firestore" },
        expectedField: "DATA_BACKEND",
      },
      { overrides: { APP_MARKET: "global" }, expectedField: "APP_MARKET" },
      { overrides: { AI_PROVIDER: "gemini" }, expectedField: "AI_PROVIDER" },
      {
        overrides: { POSTHOG_ENABLED: "true" },
        expectedField: "POSTHOG_ENABLED",
      },
      {
        overrides: { POSTHOG_PROJECT_KEY: "phc_fictional_key" },
        expectedField: "POSTHOG_PROJECT_KEY",
      },
      {
        overrides: { MINDTRACE_CN_LOCAL_TEST: "1" },
        expectedField: "MINDTRACE_CN_LOCAL_TEST",
      },
    ];

    for (const item of cases) {
      let caught: unknown;
      try {
        parseChinaWebRuntimeConfig(makeValidWebEnv(item.overrides));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ChinaRuntimeConfigError);
      const err = caught as ChinaRuntimeConfigError;
      expect(err.issues.some((i) => i.field === item.expectedField)).toBe(true);
    }
  });

  it("enforces TLS and non-loopback HTTPS origin in production", () => {
    let caught: unknown;
    try {
      parseChinaWebRuntimeConfig(
        makeValidWebEnv({
          APP_ORIGIN: "https://127.0.0.1:3000",
          MINDTRACE_PG_HOST: "127.0.0.1",
          MINDTRACE_PG_TLS: "false",
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ChinaRuntimeConfigError);
    const err = caught as ChinaRuntimeConfigError;
    expect(err.issues).toEqual(
      expect.arrayContaining([
        {
          field: "APP_ORIGIN",
          code: "LOOPBACK_ORIGIN_FORBIDDEN_IN_PRODUCTION",
        },
        { field: "MINDTRACE_PG_TLS", code: "TLS_REQUIRED_IN_PRODUCTION" },
      ]),
    );
  });

  it("allows loopback non-TLS PG and loopback HTTPS origin in development", () => {
    const config = parseChinaWebRuntimeConfig(
      makeValidWebEnv({
        NODE_ENV: "development",
        APP_ORIGIN: "https://127.0.0.1:3443",
        MINDTRACE_PG_HOST: "127.0.0.1",
        MINDTRACE_PG_TLS: "false",
      }),
    );
    expect(config.postgres.application.tls).toBe(false);
    expect(config.origin).toBe("https://127.0.0.1:3443");
  });

  it("rejects PG role reuse, superuser roles, and cryptographic key reuse", () => {
    let caught: unknown;
    try {
      parseChinaWebRuntimeConfig(
        makeValidWebEnv({
          MINDTRACE_PG_IDENTITY_USER: "mt_app_login",
          MINDTRACE_PG_AUTH_GATEWAY_USER: "postgres",
          MINDTRACE_CHINA_CHALLENGE_KEY: FAKE_SESSION_KEY_HEX,
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ChinaRuntimeConfigError);
    const err = caught as ChinaRuntimeConfigError;
    expect(err.issues).toEqual(
      expect.arrayContaining([
        {
          field: "MINDTRACE_PG_IDENTITY_USER",
          code: "ROLE_USER_REUSE_FORBIDDEN",
        },
        {
          field: "MINDTRACE_PG_AUTH_GATEWAY_USER",
          code: "SUPERUSER_ROLE_FORBIDDEN",
        },
        { field: "MINDTRACE_CHINA_KEYS", code: "KEY_REUSE_FORBIDDEN" },
      ]),
    );
  });

  it("rejects partial or malformed Qwen configuration and never leaks secrets in errors", () => {
    const secretSentinel = "sk-do-not-leak-in-error-message";
    let caught: unknown;
    try {
      parseChinaWebRuntimeConfig(
        makeValidWebEnv({
          AI_PROVIDER: "qwen",
          QWEN_API_KEY: secretSentinel,
          QWEN_BASE_URL:
            "https://dashscope.example.test/compatible-mode/v1/chat/completions",
          QWEN_MODEL: "",
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ChinaRuntimeConfigError);
    const err = caught as ChinaRuntimeConfigError;
    expect(err.issues).toEqual(
      expect.arrayContaining([
        {
          field: "QWEN_BASE_URL",
          code: "MUST_NOT_INCLUDE_CHAT_COMPLETIONS",
        },
        { field: "QWEN_MODEL", code: "INVALID_QWEN_MODEL" },
      ]),
    );
    expect(err.message).not.toContain(secretSentinel);
    expect(JSON.stringify(err.toJSON())).not.toContain(secretSentinel);
  });
});

describe("parseChinaDeletionWorkerConfig", () => {
  it("parses valid production deletion worker config including optional STS token", () => {
    const config = parseChinaDeletionWorkerConfig(
      makeValidWorkerEnv({
        CLOUDBASE_CAM_SESSION_TOKEN: "fictional-sts-token-0001",
        MINDTRACE_DELETION_LEASE_SECONDS: "180",
        MINDTRACE_DELETION_BATCH_LIMIT: "10",
        MINDTRACE_DELETION_POLL_INTERVAL_MS: "5000",
      }),
    );

    expect(config.postgres.user).toBe("mt_del_wk_login");
    expect(config.cam.environmentId).toBe("mindtrace-cn-prod-01");
    expect(config.cam.sessionToken).toBe("fictional-sts-token-0001");
    expect(config.worker).toEqual({
      leaseSeconds: 180,
      batchLimit: 10,
      pollIntervalMs: 5000,
      jitterRatio: 0.15,
      camTimeoutMs: 10_000,
    });

    const summary = summarizeChinaDeletionWorkerConfig(config);
    expect(summary.hasSessionToken).toBe(true);
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("AKIDfictionalSecretId0001");
    expect(serialized).not.toContain("fictionalCamSecretKey0001");
    expect(serialized).not.toContain("fictional-sts-token-0001");
    expect(serialized).not.toContain("fictional-del-wk-password-secret");
  });

  it("rejects worker reusing a web PG login role or invalid CAM secrets without leaking values", () => {
    const camKeySentinel = "super-secret-cam-key-never-log";
    let caught: unknown;
    try {
      parseChinaDeletionWorkerConfig(
        makeValidWorkerEnv({
          MINDTRACE_PG_APP_USER: "mt_del_wk_login",
          CLOUDBASE_CAM_SECRET_KEY: `${camKeySentinel} with spaces`,
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ChinaRuntimeConfigError);
    const err = caught as ChinaRuntimeConfigError;
    expect(err.issues).toEqual(
      expect.arrayContaining([
        {
          field: "MINDTRACE_PG_DELETION_WORKER_USER",
          code: "ROLE_USER_REUSE_FORBIDDEN",
        },
        { field: "CLOUDBASE_CAM", code: "INVALID_CLOUDBASE_CAM_CONFIG" },
      ]),
    );
    expect(err.message).not.toContain(camKeySentinel);
    expect(JSON.stringify(err.toJSON())).not.toContain(camKeySentinel);
  });
});

describe("createTrustedNetworkResolver", () => {
  it("resolves valid IPv4 and IPv6 from a configured single edge header", async () => {
    const resolver = createTrustedNetworkResolver({
      mode: "single-header",
      headerName: "eo-connecting-ip",
    });

    const ipv4Req = new Request("https://cn.mindtrace.example.test/api/cn", {
      headers: { "eo-connecting-ip": "203.0.113.42" },
    });
    expect(await resolver(ipv4Req)).toBe("203.0.113.42");

    const ipv6Req = new Request("https://cn.mindtrace.example.test/api/cn", {
      headers: { "eo-connecting-ip": "2001:DB8::1" },
    });
    expect(await resolver(ipv6Req)).toBe("2001:db8::1");
  });

  it("extracts the right-to-left hop from x-forwarded-for ignoring spoofed leftmost values", async () => {
    const resolver = createTrustedNetworkResolver({
      mode: "forwarded-for",
      trustedHops: 2,
    });

    const req = new Request("https://cn.mindtrace.example.test/api/cn", {
      headers: {
        "x-forwarded-for": "198.51.100.1, 203.0.113.9, 10.0.0.5",
      },
    });
    expect(await resolver(req)).toBe("203.0.113.9");
  });

  it("fails closed on missing, multi-value single header, insufficient hops, or invalid IPs", async () => {
    const single = createTrustedNetworkResolver({
      mode: "single-header",
      headerName: "x-real-ip",
    });
    const xff = createTrustedNetworkResolver({
      mode: "forwarded-for",
      trustedHops: 2,
    });

    await expect(
      single(new Request("https://cn.mindtrace.example.test/api/cn")),
    ).rejects.toBeInstanceOf(ChinaAuthError);

    await expect(
      single(
        new Request("https://cn.mindtrace.example.test/api/cn", {
          headers: { "x-real-ip": "203.0.113.1, 203.0.113.2" },
        }),
      ),
    ).rejects.toBeInstanceOf(ChinaAuthError);

    await expect(
      single(
        new Request("https://cn.mindtrace.example.test/api/cn", {
          headers: { "x-real-ip": "not-an-ip" },
        }),
      ),
    ).rejects.toBeInstanceOf(ChinaAuthError);

    await expect(
      xff(
        new Request("https://cn.mindtrace.example.test/api/cn", {
          headers: { "x-forwarded-for": "203.0.113.9" },
        }),
      ),
    ).rejects.toBeInstanceOf(ChinaAuthError);
  });
});
