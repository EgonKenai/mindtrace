import { afterEach, describe, expect, it, vi } from "vitest";

import * as reportAppRoute from "@/app/api/cn/reports/30-day/route";
import {
  CHINA_REPORT_MIN_ENTRY_DAYS,
  type BillingProvider,
} from "@/lib/validation/china-reports-billing";
import { installChinaLocalRuntime } from "@/server/auth/china/local-runtime";
import { opaque, sessionCookie } from "@/server/auth/china/security";
import {
  parseChinaWebRuntimeConfig,
  type EnvRecord,
} from "@/server/china-runtime/config";
import {
  closeChinaProductionRuntime,
  createChinaWebRuntime,
  resolveChinaRuntime,
  type CloseableAuthSql,
  type CloseableDeletionExecutor,
} from "@/server/china-runtime/web-runtime";
import {
  CONSENT_VERSIONS,
  CURRENT_AI_PROCESSING_CONSENT_ID,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";
import { userScopeSchema } from "@/server/data/contracts/shared";
import type { PostgresConfig } from "@/server/data/postgres/config";
import {
  PostgresPool,
  type DatabaseRow,
} from "@/server/data/postgres/connection";
import { chinaMonthlyReportRoute } from "@/server/reports/china-monthly-report-http";
import type { ChinaMonthlyReportProvider } from "@/server/reports/china-monthly-report-service";

const FAKE_SESSION_KEY = "11".repeat(32);
const FAKE_CHALLENGE_KEY = "22".repeat(32);
const FAKE_HMAC_KEY = "33".repeat(32);
const PROD_ORIGIN = "https://cn.mindtrace.example.test";
const LOCAL_ORIGIN = "https://127.0.0.1:3000";

function makeWebEnv(overrides: EnvRecord = {}): EnvRecord {
  return {
    NODE_ENV: "production",
    APP_MARKET: "cn",
    AUTH_PROVIDER: "cloudbase",
    DATA_BACKEND: "postgres",
    APP_ORIGIN: PROD_ORIGIN,
    POSTHOG_ENABLED: "false",
    POSTHOG_PROJECT_KEY: "",
    CLOUDBASE_AUTH_ENV_ID: "mindtrace-cn-test-01",
    CLOUDBASE_AUTH_REGION: "ap-shanghai",
    CLOUDBASE_AUTH_CLIENT_ID: "mindtrace-web-client",
    MINDTRACE_CHINA_KEY_VERSION: "v2026_11",
    MINDTRACE_CHINA_SESSION_KEY: FAKE_SESSION_KEY,
    MINDTRACE_CHINA_CHALLENGE_KEY: FAKE_CHALLENGE_KEY,
    MINDTRACE_CHINA_HMAC_KEY: FAKE_HMAC_KEY,
    MINDTRACE_PG_HOST: "pg.internal.example.test",
    MINDTRACE_PG_PORT: "5432",
    MINDTRACE_PG_DATABASE: "mindtrace_cn_test",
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

function createOfflineMocks(options?: {
  readonly onAppQuery?: (
    sql: string,
    parameters: readonly unknown[],
  ) => { rows: DatabaseRow[]; rowCount: number };
}) {
  const closed: string[] = [];
  const logs: Array<Readonly<Record<string, unknown>>> = [];
  const appQueries: string[] = [];

  const createPostgresPool = (cfg: PostgresConfig) =>
    new PostgresPool(cfg, {
      connect: async () => ({
        query: async (sql: string, parameters: readonly unknown[] = []) => {
          if (cfg.role === "application") {
            appQueries.push(sql);
            if (options?.onAppQuery) {
              return options.onAppQuery(sql, parameters);
            }
          }
          return { rows: [], rowCount: 0 };
        },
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
    appQueries,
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

let uninstallLocal: (() => void) | null = null;

afterEach(async () => {
  uninstallLocal?.();
  uninstallLocal = null;
  await closeChinaProductionRuntime();
  vi.unstubAllEnvs();
});

describe("P2-C China monthlyReports runtime wiring (offline)", () => {
  it("freezes and mounts monthlyReports on createChinaWebRuntime without network calls or secret leaks", async () => {
    const config = parseChinaWebRuntimeConfig(makeWebEnv());
    const mocks = createOfflineMocks();
    const createMonthlyReportProvider = vi.fn<
      (config: { enabled: true; model: string }) => ChinaMonthlyReportProvider
    >(() => ({
      providerType: "fake-monthly-report",
      modelVersion: "fake-v1",
      generateMonthlyReport: async () => ({}),
    }));
    const createBillingProvider = vi.fn<(repo: unknown) => BillingProvider>(
      () => ({
        providerName: "test",
        getEntitlements: async () => null,
      }),
    );

    const handle = createChinaWebRuntime(config, {
      ...mocks.overrides,
      createBillingProvider,
      createMonthlyReportProvider,
    });

    expect(Object.isFrozen(handle.runtime)).toBe(true);
    expect(handle.runtime.monthlyReports).toBeDefined();
    expect(Object.isFrozen(handle.runtime.monthlyReports)).toBe(true);
    expect(handle.runtime.monthlyReports?.service).toBeDefined();
    expect(handle.runtime.monthlyReports?.accounts).toBeDefined();

    // Billing provider override receives the PostgresReportsBillingRepository;
    // monthlyReportProvider override is NOT invoked when AI is disabled.
    expect(createBillingProvider).toHaveBeenCalledTimes(1);
    expect(createMonthlyReportProvider).not.toHaveBeenCalled();
    expect(mocks.overrides.fetcher).not.toHaveBeenCalled();

    await handle.close();
    expect(mocks.closed.sort()).toEqual([
      "auth",
      "deletion_gateway",
      "pg:application",
      "pg:identity",
    ]);
    const serializedLogs = JSON.stringify(mocks.logs);
    expect(serializedLogs).not.toContain("fictional-app-password-secret");
    expect(serializedLogs).not.toContain(FAKE_SESSION_KEY);
  });

  it("invokes createMonthlyReportProvider override only when Qwen AI config is enabled", async () => {
    const config = parseChinaWebRuntimeConfig(
      makeWebEnv({
        AI_PROVIDER: "qwen",
        QWEN_API_KEY: "sk-fictional-qwen-key",
        QWEN_BASE_URL: "https://dashscope.example.test/compatible-mode/v1",
        QWEN_MODEL: "qwen-plus",
      }),
    );
    const mocks = createOfflineMocks();
    const createMonthlyReportProvider = vi.fn(() => ({
      providerType: "fake-qwen-report",
      modelVersion: "qwen-plus-fake",
      generateMonthlyReport: async () => ({}),
    }));

    const handle = createChinaWebRuntime(config, {
      ...mocks.overrides,
      createMonthlyReportProvider,
    });

    expect(handle.runtime.monthlyReports).toBeDefined();
    expect(createMonthlyReportProvider).toHaveBeenCalledTimes(1);
    expect(createMonthlyReportProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        model: "qwen-plus",
        baseUrl: "https://dashscope.example.test/compatible-mode/v1",
      }),
    );
    expect(mocks.overrides.fetcher).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.logs)).not.toContain("sk-fictional-qwen-key");

    await handle.close();
  });

  it("serves /api/cn/reports/30-day GET and POST through closed local runtime without touching Firebase/Firestore", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_LOCAL_TEST", "1");

    const appUserId = "fictional-p2c-wiring-user";
    const nowIso = "2026-11-27T08:00:00.000Z";

    const mocks = createOfflineMocks({
      onAppQuery(sql) {
        if (sql.includes("FROM pg_roles")) {
          return { rows: [{ allowed: true }], rowCount: 1 };
        }
        if (sql.includes("FROM mindtrace.accounts")) {
          const baseAccountRow = {
            app_user_id: appUserId,
            locale: "zh-CN",
            time_zone: "Asia/Shanghai",
            status: "active",
            display_name: null,
            safety_region: "CN",
            adult_confirmed_at_seconds: "1795680000",
            adult_confirmed_at_nanoseconds: 0,
            created_at_seconds: "1795680000",
            created_at_nanoseconds: 0,
            updated_at_seconds: "1795680000",
            updated_at_nanoseconds: 0,
          };
          if (sql.includes("product_consent")) {
            return {
              rows: [
                {
                  ...baseAccountRow,
                  product_consent: {
                    app_user_id: appUserId,
                    consent_id: CURRENT_PRODUCT_CONSENT_ID,
                    privacy_accepted: true,
                    privacy_version: CONSENT_VERSIONS.privacy,
                    product_boundary_accepted: true,
                    product_boundary_version: CONSENT_VERSIONS.productBoundary,
                    locale: "zh-CN",
                    accepted_at_seconds: "1795680000",
                    accepted_at_nanoseconds: 0,
                  },
                  ai_consent: {
                    app_user_id: appUserId,
                    consent_id: CURRENT_AI_PROCESSING_CONSENT_ID,
                    accepted: true,
                    ai_processing_version: CONSENT_VERSIONS.aiProcessing,
                    locale: "zh-CN",
                    decided_at_seconds: "1795680000",
                    decided_at_nanoseconds: 0,
                  },
                },
              ],
              rowCount: 1,
            };
          }
          return {
            rows: [baseAccountRow],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM mindtrace.feature_flags")) {
          return {
            rows: [
              {
                flag_key: "report_30_day",
                enabled: true,
                rollout_percent: 100,
                description: "30-day report test flag",
                schema_version: 1,
                created_at: nowIso,
                updated_at: nowIso,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM mindtrace.monthly_reports")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM mindtrace.journal_entries")) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      },
    });

    const billingProvider: BillingProvider = {
      providerName: "test",
      getEntitlements: vi.fn(async () => ({
        provider: "test" as const,
        features: { report30Day: true },
        validUntil: null,
        reason: "offline_test_fixture",
        schemaVersion: 1 as const,
        createdAt: nowIso,
        updatedAt: nowIso,
      })),
    };

    const config = parseChinaWebRuntimeConfig(
      makeWebEnv({
        NODE_ENV: "test",
        APP_ORIGIN: LOCAL_ORIGIN,
      }),
    );
    const handle = createChinaWebRuntime(config, {
      ...mocks.overrides,
      createBillingProvider: () => billingProvider,
    });

    // Stub session verification on the runtime flow service for offline test isolation.
    vi.spyOn(handle.runtime.flow.service, "access").mockResolvedValue({
      scope: userScopeSchema.parse({ appUserId }),
      hasProductAccess: true,
      hasAiAccess: true,
      session: {
        appUserId,
        subject: "fictional-cb-sub",
        issuer:
          "https://mindtrace-cn-test-01.ap-shanghai.tcb-api.tencentcloudapi.com/auth/v1",
        environmentId: "mindtrace-cn-test-01",
        clientId: "mindtrace-web-client",
        sessionId: "fictional-session-id",
        identityId: "fictional-identity-id",
        version: "v2026_11",
        authenticatedAt: nowIso,
        absoluteExpiresAt: "2026-12-04T08:00:00.000Z",
        idleExpiresAt: "2026-11-28T08:00:00.000Z",
      },
    });

    uninstallLocal = installChinaLocalRuntime(handle.runtime);

    // 1. Unauthenticated GET fails closed with 401 + no-store
    const unauthRes = await reportAppRoute.GET(
      new Request(`${LOCAL_ORIGIN}/api/cn/reports/30-day`, { method: "GET" }),
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("private, no-store");

    // 2. Authenticated GET returns overview from wired PostgresReportsBillingRepository + BillingProvider
    const sessionHandle = opaque();
    const getRes = await reportAppRoute.GET(
      new Request(`${LOCAL_ORIGIN}/api/cn/reports/30-day`, {
        method: "GET",
        headers: {
          cookie: `${sessionCookie}=${sessionHandle}`,
          "sec-fetch-site": "same-origin",
        },
      }),
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("private, no-store");
    expect(await getRes.json()).toEqual({
      data: {
        featureEnabled: true,
        entitled: true,
        hasAiAccess: true,
        reports: [],
      },
    });

    // 3. Authenticated POST with 0 recorded days returns insufficient_data (200) and makes 0 AI/network calls
    const csrfToken = handle.runtime.flow.security.csrf(
      sessionHandle,
      "session",
    );
    const postRes = await reportAppRoute.POST(
      new Request(`${LOCAL_ORIGIN}/api/cn/reports/30-day`, {
        method: "POST",
        headers: {
          origin: LOCAL_ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `${sessionCookie}=${sessionHandle}`,
          "x-mindtrace-csrf": csrfToken,
        },
        body: JSON.stringify({ periodEnd: "2026-11-27", locale: "zh-CN" }),
      }),
    );
    expect(postRes.status).toBe(200);
    const postJson = (await postRes.json()) as {
      data: {
        status: string;
        created: boolean;
        reasonCodes: string[];
        requiredDays: number;
        remainingDaysNeeded: number;
      };
    };
    expect(postJson.data.status).toBe("insufficient_data");
    expect(postJson.data.created).toBe(false);
    expect(postJson.data.reasonCodes).toEqual(["INSUFFICIENT_DATA"]);
    expect(postJson.data.requiredDays).toBe(CHINA_REPORT_MIN_ENTRY_DAYS);
    expect(postJson.data.remainingDaysNeeded).toBe(CHINA_REPORT_MIN_ENTRY_DAYS);

    expect(billingProvider.getEntitlements).toHaveBeenCalledTimes(2);
    expect(mocks.overrides.fetcher).not.toHaveBeenCalled();

    await handle.close();
  });

  it("fails closed with 503 on invalid production runtime config and dispatches when cached production singleton is active", async () => {
    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_PRODUCTION_RUNTIME", "1");
    vi.stubEnv("MINDTRACE_PG_APP_PASSWORD", "fictional-secret-no-leak");

    const invalidRes = await chinaMonthlyReportRoute(
      new Request(`${PROD_ORIGIN}/api/cn/reports/30-day`, { method: "GET" }),
    );
    expect(invalidRes.status).toBe(503);
    expect(invalidRes.headers.get("cache-control")).toBe("private, no-store");
    const invalidText = await invalidRes.text();
    expect(invalidText).not.toContain("fictional-secret-no-leak");

    // Initialize valid cached singleton and verify dispatch hits monthlyReports (401 unauth instead of 404/503)
    const mocks = createOfflineMocks();
    const validEnv = makeWebEnv({ MINDTRACE_CN_PRODUCTION_RUNTIME: "1" });
    expect(resolveChinaRuntime(validEnv, mocks.overrides)).not.toBeNull();

    const unauthRes = await chinaMonthlyReportRoute(
      new Request(`${PROD_ORIGIN}/api/cn/reports/30-day`, { method: "GET" }),
    );
    expect(unauthRes.status).toBe(401);
    expect(mocks.overrides.fetcher).not.toHaveBeenCalled();
  });
});
