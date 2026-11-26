import { describe, expect, it, vi } from "vitest";

import type { EnvRecord } from "@/server/china-runtime/config";
import {
  parseWebPreflightCliArgs,
  runChinaWebRuntimePreflight,
  runChinaWebRuntimePreflightCli,
} from "@/server/china-runtime/preflight";

const FAKE_SESSION_KEY = "11".repeat(32);
const FAKE_CHALLENGE_KEY = "22".repeat(32);
const FAKE_HMAC_KEY = "33".repeat(32);

function makeWebEnv(overrides: EnvRecord = {}): EnvRecord {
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
    MINDTRACE_CHINA_SESSION_KEY: FAKE_SESSION_KEY,
    MINDTRACE_CHINA_CHALLENGE_KEY: FAKE_CHALLENGE_KEY,
    MINDTRACE_CHINA_HMAC_KEY: FAKE_HMAC_KEY,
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

describe("runChinaWebRuntimePreflight", () => {
  it("returns sanitized summary on valid config without leaking secrets or calling network", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const result = runChinaWebRuntimePreflight(
        makeWebEnv({
          MINDTRACE_CN_PRODUCTION_RUNTIME: "1",
          AI_PROVIDER: "qwen",
          QWEN_API_KEY: "sk-fictional-qwen-secret",
          QWEN_BASE_URL: "https://dashscope.example.test/compatible-mode/v1",
          QWEN_MODEL: "qwen-plus",
        }),
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("expected ok");
      expect(result.productionRuntimeOptedIn).toBe(true);
      expect(result.summary.origin).toBe("https://cn.mindtrace.example.test");
      expect(result.summary.aiFeedbackEnabled).toBe(true);
      expect(result.summary.posthogEnabled).toBe(false);

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("fictional-app-password-secret");
      expect(serialized).not.toContain("fictional-del-gw-password-secret");
      expect(serialized).not.toContain("sk-fictional-qwen-secret");
      expect(serialized).not.toContain(FAKE_SESSION_KEY);
      expect(serialized).not.toContain(FAKE_CHALLENGE_KEY);
      expect(serialized).not.toContain(FAKE_HMAC_KEY);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("returns structured field/code issues without echoing secret values on invalid config", () => {
    const result = runChinaWebRuntimePreflight(
      makeWebEnv({
        POSTHOG_ENABLED: "true",
        POSTHOG_PROJECT_KEY: "phc_fictional_key_should_not_echo",
        MINDTRACE_PG_APP_PASSWORD: "fictional-password-should-not-echo",
        MINDTRACE_PG_TLS: "false",
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.errorCode).toBe("CHINA_RUNTIME_CONFIG_INVALID");
    expect(result.issues.map((item) => item.field)).toEqual(
      expect.arrayContaining([
        "POSTHOG_ENABLED",
        "POSTHOG_PROJECT_KEY",
        "MINDTRACE_PG_TLS",
      ]),
    );

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("phc_fictional_key_should_not_echo");
    expect(serialized).not.toContain("fictional-password-should-not-echo");
    expect(serialized).not.toContain(FAKE_SESSION_KEY);
  });
});

describe("runChinaWebRuntimePreflightCli", () => {
  it("validates CLI flags strictly", () => {
    expect(parseWebPreflightCliArgs([])).toEqual({ requireOptIn: false });
    expect(parseWebPreflightCliArgs(["--require-opt-in"])).toEqual({
      requireOptIn: true,
    });
    expect(() => parseWebPreflightCliArgs(["--unknown"])).toThrow(
      "INVALID_CLI_ARGS",
    );
    expect(() =>
      parseWebPreflightCliArgs(["--require-opt-in", "--extra"]),
    ).toThrow("INVALID_CLI_ARGS");
  });

  it("returns 0 on valid config, 1 when --require-opt-in is missing, 1 on invalid config, and 2 on invalid args", () => {
    const logs: Array<Readonly<Record<string, unknown>>> = [];
    const logger = (record: Readonly<Record<string, unknown>>) => {
      logs.push(record);
    };

    expect(
      runChinaWebRuntimePreflightCli({
        argv: [],
        env: makeWebEnv(),
        logger,
      }),
    ).toBe(0);
    expect(logs.at(-1)?.event).toBe("web_preflight_passed");

    expect(
      runChinaWebRuntimePreflightCli({
        argv: ["--require-opt-in"],
        env: makeWebEnv(),
        logger,
      }),
    ).toBe(1);
    expect(logs.at(-1)?.event).toBe("web_preflight_failed");

    expect(
      runChinaWebRuntimePreflightCli({
        argv: ["--require-opt-in"],
        env: makeWebEnv({ MINDTRACE_CN_PRODUCTION_RUNTIME: "1" }),
        logger,
      }),
    ).toBe(0);
    expect(logs.at(-1)?.event).toBe("web_preflight_passed");

    expect(
      runChinaWebRuntimePreflightCli({
        argv: [],
        env: makeWebEnv({ APP_ORIGIN: "http://insecure.example.test" }),
        logger,
      }),
    ).toBe(1);
    expect(logs.at(-1)?.event).toBe("web_preflight_failed");

    expect(
      runChinaWebRuntimePreflightCli({
        argv: ["--bad-flag"],
        env: makeWebEnv(),
        logger,
      }),
    ).toBe(2);
    expect(logs.at(-1)?.event).toBe("invalid_cli_args");

    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain("fictional-app-password-secret");
    expect(serialized).not.toContain(FAKE_SESSION_KEY);
  });
});
