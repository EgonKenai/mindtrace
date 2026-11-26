import { afterEach, describe, expect, it, vi } from "vitest";

import { chinaPageAccess } from "@/server/auth/china/page-access";
import { chinaRoute } from "@/server/auth/china/route-adapter";
import {
  parseChinaWebRuntimeConfig,
  type EnvRecord,
} from "@/server/china-runtime/config";
import {
  closeChinaProductionRuntime,
  createChinaWebRuntime,
  isChinaProductionRuntimeEnabled,
  resolveChinaRuntime,
  type CloseableAuthSql,
  type CloseableDeletionExecutor,
} from "@/server/china-runtime/web-runtime";
import type { PostgresConfig } from "@/server/data/postgres/config";
import { PostgresPool } from "@/server/data/postgres/connection";
import { FakeSafetyClassifier } from "@/server/ai/safety-classifier";
import { chinaAccountDeletionRoute } from "@/server/deletion/china-deletion-http";
import { chinaAccountExportRoute } from "@/server/export/china-export-http";
import {
  chinaFeedbackOutcomeRoute,
  chinaFeedbackRoute,
} from "@/server/journal/china-feedback-http";
import { chinaJournalRoute } from "@/server/journal/china-http";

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

function createFakeMocks() {
  const closed: string[] = [];
  const logs: Array<Readonly<Record<string, unknown>>> = [];

  const createPostgresPool = (cfg: PostgresConfig) =>
    new PostgresPool(cfg, {
      connect: async () => ({
        query: async () => ({ rows: [], rowCount: 0 }),
        release: () => {},
      }),
      end: async () => {
        closed.push(`pg:${cfg.role}`);
      },
    });

  const createAuthPool = (): CloseableAuthSql => ({
    call: async () => null,
    close: async () => {
      closed.push("auth");
    },
  });

  const createDeletionGatewayExecutor = (): CloseableDeletionExecutor => ({
    executor: {
      query: async () => ({ rows: [], rowCount: 0 }),
    },
    close: async () => {
      closed.push("deletion_gateway");
    },
  });

  const fetcher = vi.fn<typeof globalThis.fetch>(async () => {
    throw new Error("UNEXPECTED_NETWORK_CALL");
  });

  return {
    closed,
    logs,
    overrides: {
      createPostgresPool,
      createAuthPool,
      createDeletionGatewayExecutor,
      fetcher,
      logger: (record: Readonly<Record<string, unknown>>) => {
        logs.push(record);
      },
    },
  };
}

afterEach(async () => {
  await closeChinaProductionRuntime();
  vi.unstubAllEnvs();
});

describe("createChinaWebRuntime", () => {
  it("composes all China runtime domains offline and closes all pools idempotently without leaking secrets", async () => {
    const config = parseChinaWebRuntimeConfig(makeWebEnv());
    const mocks = createFakeMocks();

    const handle = createChinaWebRuntime(config, mocks.overrides);

    expect(handle.runtime.origin).toBe("https://cn.mindtrace.example.test");
    expect(handle.runtime.flow.service.config.provider).toBe("cloudbase");
    expect(handle.runtime.journal).toBeDefined();
    expect(handle.runtime.feedback).toBeDefined();
    expect(handle.runtime.deletion?.gateway).toBeDefined();
    expect(handle.runtime.export?.service).toBeDefined();
    expect(handle.summary.aiFeedbackEnabled).toBe(false);
    expect(handle.summary.posthogEnabled).toBe(false);

    // Idempotent close should close every pool exactly once.
    await handle.close();
    await handle.close();
    expect(mocks.closed.sort()).toEqual([
      "auth",
      "deletion_gateway",
      "pg:application",
      "pg:identity",
    ]);

    // Sanitized startup/shutdown logs must never include any secret material.
    const serializedLogs = JSON.stringify(mocks.logs);
    expect(serializedLogs).not.toContain("fictional-app-password-secret");
    expect(serializedLogs).not.toContain("fictional-del-gw-password-secret");
    expect(serializedLogs).not.toContain(FAKE_SESSION_KEY);
    expect(serializedLogs).not.toContain(FAKE_HMAC_KEY);
  });

  it("wires Qwen feedback provider and independent safety classifier when Qwen config is enabled", async () => {
    const config = parseChinaWebRuntimeConfig(
      makeWebEnv({
        AI_PROVIDER: "qwen",
        QWEN_API_KEY: "sk-fictional-qwen-key",
        QWEN_BASE_URL: "https://dashscope.example.test/compatible-mode/v1",
        QWEN_MODEL: "qwen-plus",
      }),
    );
    const mocks = createFakeMocks();
    const createFeedbackProvider = vi.fn(() => ({
      providerType: "qwen-stub",
      generateFeedback: async () => ({}),
    }));
    const createSafetyClassifier = vi.fn(
      (aiCfg) =>
        new FakeSafetyClassifier({ modelVersion: `stub-${aiCfg.model}` }),
    );

    const handle = createChinaWebRuntime(config, {
      ...mocks.overrides,
      createFeedbackProvider,
      createSafetyClassifier,
    });

    expect(createFeedbackProvider).toHaveBeenCalledTimes(1);
    expect(createSafetyClassifier).toHaveBeenCalledTimes(1);
    expect(createSafetyClassifier).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        model: "qwen-plus",
        baseUrl: "https://dashscope.example.test/compatible-mode/v1",
      }),
    );
    expect(handle.summary.aiFeedbackEnabled).toBe(true);
    expect(JSON.stringify(mocks.logs)).not.toContain("sk-fictional-qwen-key");
    await handle.close();
  });

  it("does not invoke safety classifier factory when AI feedback is disabled (fails closed via UnconfiguredSafetyClassifier)", async () => {
    const config = parseChinaWebRuntimeConfig(makeWebEnv());
    const mocks = createFakeMocks();
    const createSafetyClassifier = vi.fn(() => new FakeSafetyClassifier());

    const handle = createChinaWebRuntime(config, {
      ...mocks.overrides,
      createSafetyClassifier,
    });

    expect(createSafetyClassifier).not.toHaveBeenCalled();
    expect(handle.summary.aiFeedbackEnabled).toBe(false);
    await handle.close();
  });
});

describe("resolveChinaRuntime", () => {
  it("stays disabled (null) unless MINDTRACE_CN_PRODUCTION_RUNTIME=1 is explicitly opted in", () => {
    const envWithoutOptIn = makeWebEnv();
    expect(isChinaProductionRuntimeEnabled(envWithoutOptIn)).toBe(false);
    expect(resolveChinaRuntime(envWithoutOptIn)).toBeNull();

    const envWithLocalTest = makeWebEnv({
      MINDTRACE_CN_LOCAL_TEST: "1",
      MINDTRACE_CN_PRODUCTION_RUNTIME: "1",
    });
    expect(isChinaProductionRuntimeEnabled(envWithLocalTest)).toBe(false);
  });

  it("lazily initializes, caches, and cleanly shuts down the production singleton when opted in", async () => {
    const mocks = createFakeMocks();
    const env = makeWebEnv({ MINDTRACE_CN_PRODUCTION_RUNTIME: "1" });

    const first = resolveChinaRuntime(env, mocks.overrides);
    const second = resolveChinaRuntime(env, mocks.overrides);

    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(
      mocks.logs.filter((l) => l.event === "runtime_initialized"),
    ).toHaveLength(1);

    await closeChinaProductionRuntime();
    expect(mocks.closed.sort()).toEqual([
      "auth",
      "deletion_gateway",
      "pg:application",
      "pg:identity",
    ]);
  });
});

describe("China API route adapters via resolveChinaRuntime", () => {
  it("fails closed with 404 across all 5 route adapters when neither local nor production runtime is active", async () => {
    const req = new Request("https://cn.mindtrace.example.test/api/cn/test", {
      method: "POST",
    });

    const responses = await Promise.all([
      chinaRoute(req, "begin"),
      chinaJournalRoute(req, "list"),
      chinaFeedbackRoute(req, false),
      chinaFeedbackOutcomeRoute(req),
      chinaAccountDeletionRoute(req, "status"),
      chinaAccountExportRoute(req),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toContain("no-store");
    }
  });

  it("fails closed with 503 without leaking secrets when production runtime is opted in with invalid config", async () => {
    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_PRODUCTION_RUNTIME", "1");
    vi.stubEnv("MINDTRACE_PG_APP_PASSWORD", "fictional-leaked-secret-check");

    const req = new Request("https://cn.mindtrace.example.test/api/cn/test", {
      method: "POST",
    });

    const responses = await Promise.all([
      chinaRoute(req, "begin"),
      chinaJournalRoute(req, "list"),
      chinaFeedbackRoute(req, false),
      chinaFeedbackOutcomeRoute(req),
      chinaAccountDeletionRoute(req, "status"),
      chinaAccountExportRoute(req),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toContain("no-store");
      const text = await res.text();
      expect(text).not.toContain("fictional-leaked-secret-check");
    }
  });

  it("dispatches all 5 route adapters to the cached production runtime singleton when opted in", async () => {
    const mocks = createFakeMocks();
    const env = makeWebEnv({ MINDTRACE_CN_PRODUCTION_RUNTIME: "1" });
    expect(resolveChinaRuntime(env, mocks.overrides)).not.toBeNull();

    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_PRODUCTION_RUNTIME", "1");

    const wrongOriginPost = new Request("https://other.example.test/api/cn/x", {
      method: "POST",
    });
    const wrongMethodJournal = new Request(
      "https://cn.mindtrace.example.test/api/cn/journal/list",
      { method: "GET" },
    );
    const unauthFeedback = new Request(
      "https://cn.mindtrace.example.test/api/cn/feedback/get",
      { method: "POST" },
    );

    const unauthOutcome = new Request(
      "https://cn.mindtrace.example.test/api/cn/feedback/outcome",
      { method: "GET" },
    );

    const authRes = await chinaRoute(wrongOriginPost, "begin");
    const journalRes = await chinaJournalRoute(wrongMethodJournal, "list");
    const feedbackRes = await chinaFeedbackRoute(unauthFeedback, false);
    const outcomeRes = await chinaFeedbackOutcomeRoute(unauthOutcome);
    const deletionRes = await chinaAccountDeletionRoute(
      wrongOriginPost,
      "status",
    );
    const exportRes = await chinaAccountExportRoute(wrongOriginPost);

    expect(authRes.status).toBe(400);
    expect(journalRes.status).toBe(405);
    expect(feedbackRes.status).toBe(403);
    expect(outcomeRes.status).toBe(401);
    expect(deletionRes.status).toBe(400);
    expect(exportRes.status).toBe(400);
    expect(mocks.overrides.fetcher).not.toHaveBeenCalled();
  });
});

describe("China page access via resolveChinaRuntime", () => {
  it("fails closed with disabled when neither local nor production runtime is active", async () => {
    expect(await chinaPageAccess("login")).toEqual({ kind: "disabled" });
    expect(await chinaPageAccess("overview")).toEqual({ kind: "disabled" });
  });

  it("fails closed with disabled when production runtime is opted in with invalid config", async () => {
    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_PRODUCTION_RUNTIME", "1");

    expect(await chinaPageAccess("login")).toEqual({ kind: "disabled" });
    expect(await chinaPageAccess("overview")).toEqual({ kind: "disabled" });
  });

  it("evaluates page access against the cached production runtime singleton when opted in", async () => {
    const mocks = createFakeMocks();
    const env = makeWebEnv({ MINDTRACE_CN_PRODUCTION_RUNTIME: "1" });
    expect(resolveChinaRuntime(env, mocks.overrides)).not.toBeNull();

    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_PRODUCTION_RUNTIME", "1");

    expect(await chinaPageAccess("login")).toEqual({
      kind: "allowed",
      authenticated: false,
    });
    expect(await chinaPageAccess("overview")).toEqual({
      kind: "redirect",
      to: "/cn/auth/login",
    });
    expect(await chinaPageAccess("onboarding", "invalid-cookie")).toEqual({
      kind: "redirect",
      to: "/cn/auth/login",
    });
    expect(mocks.overrides.fetcher).not.toHaveBeenCalled();
  });
});
