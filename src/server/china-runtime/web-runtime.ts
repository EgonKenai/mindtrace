import "server-only";
import { Pool } from "pg";

import type { BillingProvider } from "@/lib/validation/china-reports-billing";
import {
  UnconfiguredAiFeedbackProvider,
  type AiFeedbackProvider,
} from "@/server/ai/provider";
import type { SafetyClassifier } from "@/server/ai/safety-classifier";
import { createIsolatedChinaAuth } from "@/server/auth/china/factory";
import {
  getChinaLocalRuntime,
  type ChinaLocalRuntime,
} from "@/server/auth/china/local-runtime";
import { createCloudBaseFetchTransport } from "@/server/auth/providers/cloudbase-http-transport";
import type { AuthSql } from "@/server/auth/storage/model";
import {
  AuthConnectionPool,
  type AuthPoolConfig,
} from "@/server/auth/storage/pool";
import { createTestBillingProvider } from "@/server/billing/test-billing-provider";
import { PostgresAccountRepository } from "@/server/data/postgres/account-repository";
import type { PostgresConfig } from "@/server/data/postgres/config";
import {
  createPostgresPool,
  postgresTypeParser,
  type PostgresPool,
} from "@/server/data/postgres/connection";
import { PostgresFeedbackRepository } from "@/server/data/postgres/feedback-repository";
import { PostgresIdentityRepository } from "@/server/data/postgres/identity-repository";
import { PostgresJournalRepository } from "@/server/data/postgres/journal-repository";
import { PostgresLongTermInsightsRepository } from "@/server/data/postgres/long-term-insights-repository";
import { PostgresPlansRepository } from "@/server/data/postgres/plans-repository";
import { PostgresReportsBillingRepository } from "@/server/data/postgres/reports-billing-repository";
import {
  PostgresAccountDeletionGatewayRepository,
  type DeletionQueryExecutor,
  type DeletionQueryResult,
  type DeletionQueryRow,
} from "@/server/deletion/postgres-deletion-repository";
import { ChinaExportService } from "@/server/export/china-export-service";
import { PostgresExportRepository } from "@/server/export/postgres-export-repository";
import { ChinaFeedbackService } from "@/server/journal/china-feedback";
import {
  createChinaFeedbackProvider,
  createChinaSafetyClassifier,
} from "@/server/journal/china-feedback-provider";
import {
  createChinaLongTermInsightProvider,
  createChinaPlanSuggestionProvider,
  type ChinaLongTermInsightProvider,
  type ChinaPlanSuggestionProvider,
} from "@/server/long-term/china-ai-providers";
import { ChinaLongTermInsightService } from "@/server/long-term/china-long-term-insight-service";
import { ChinaPlanSuggestionService } from "@/server/long-term/china-plan-suggestion-service";
import {
  ChinaMonthlyReportService,
  UnconfiguredChinaMonthlyReportProvider,
  type ChinaMonthlyReportProvider,
} from "@/server/reports/china-monthly-report-service";

import {
  parseChinaWebRuntimeConfig,
  summarizeChinaWebRuntimeConfig,
  type ChinaWebRuntimeConfig,
  type EnvRecord,
} from "./config";
import { createTrustedNetworkResolver } from "./network";

export interface CloseableAuthSql extends AuthSql {
  close(): Promise<void>;
}

export interface CloseableDeletionExecutor {
  readonly executor: DeletionQueryExecutor;
  close(): Promise<void>;
}

export interface ChinaWebRuntimeOverrides {
  readonly createPostgresPool?: (config: PostgresConfig) => PostgresPool;
  readonly createAuthPool?: (
    configs: Record<"gateway" | "worker", AuthPoolConfig>,
  ) => CloseableAuthSql;
  readonly createDeletionGatewayExecutor?: (
    config: AuthPoolConfig,
  ) => CloseableDeletionExecutor;
  readonly fetcher?: typeof globalThis.fetch;
  readonly createFeedbackProvider?: (
    config: Extract<ChinaWebRuntimeConfig["aiFeedback"], { enabled: true }>,
  ) => AiFeedbackProvider;
  readonly createSafetyClassifier?: (
    config: Extract<ChinaWebRuntimeConfig["aiFeedback"], { enabled: true }>,
  ) => SafetyClassifier;
  readonly createPlanSuggestionProvider?: (
    config: Extract<ChinaWebRuntimeConfig["aiFeedback"], { enabled: true }>,
  ) => ChinaPlanSuggestionProvider;
  readonly createLongTermInsightProvider?: (
    config: Extract<ChinaWebRuntimeConfig["aiFeedback"], { enabled: true }>,
  ) => ChinaLongTermInsightProvider;
  readonly createBillingProvider?: (
    repository: PostgresReportsBillingRepository,
  ) => BillingProvider;
  readonly createMonthlyReportProvider?: (
    config: Extract<ChinaWebRuntimeConfig["aiFeedback"], { enabled: true }>,
  ) => ChinaMonthlyReportProvider;
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
}

export interface ChinaWebRuntimeHandle {
  readonly runtime: ChinaLocalRuntime;
  readonly summary: ReturnType<typeof summarizeChinaWebRuntimeConfig>;
  close(): Promise<void>;
}

const CHINA_FEEDBACK_PROMPT_VERSION = "china-feedback-v1";
const CHINA_FEEDBACK_SAFETY_POLICY_VERSION = "china-safety-v1";

function createDeletionGatewayPgExecutor(
  config: AuthPoolConfig,
): CloseableDeletionExecutor {
  const pool = new Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.tls ? { rejectUnauthorized: true } : false,
    max: 2,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 10_000,
    statement_timeout: 5_000,
    query_timeout: 6_000,
    lock_timeout: 4_000,
    idle_in_transaction_session_timeout: 10_000,
    options: "-c timezone=UTC -c search_path=pg_catalog",
    client_encoding: "UTF8",
    application_name: "mindtrace_deletion_gateway",
    types: { getTypeParser: postgresTypeParser },
  });
  pool.on("error", () => {});

  const executor: DeletionQueryExecutor = {
    async query<Row extends DeletionQueryRow = DeletionQueryRow>(
      sql: string,
      parameters: readonly unknown[] = [],
    ): Promise<DeletionQueryResult<Row>> {
      const command = {
        text: sql,
        values: [...parameters],
        queryMode: "extended",
      };
      const result = await pool.query(command);
      return {
        rows: result.rows as unknown as readonly Row[],
        rowCount: result.rowCount,
      };
    },
  };

  let closing: Promise<void> | undefined;
  return {
    executor,
    close() {
      if (!closing) {
        closing = pool.end();
      }
      return closing;
    },
  };
}

/**
 * Composes the isolated China mainland web runtime from a validated
 * configuration without importing or touching any Firebase/Firestore module.
 */
export function createChinaWebRuntime(
  config: ChinaWebRuntimeConfig,
  overrides: ChinaWebRuntimeOverrides = {},
): ChinaWebRuntimeHandle {
  const makePgPool = overrides.createPostgresPool ?? createPostgresPool;
  const makeAuthPool =
    overrides.createAuthPool ?? ((configs) => new AuthConnectionPool(configs));
  const makeDeletionGateway =
    overrides.createDeletionGatewayExecutor ?? createDeletionGatewayPgExecutor;
  const fetcher = overrides.fetcher ?? globalThis.fetch;
  const makeFeedbackProvider =
    overrides.createFeedbackProvider ??
    ((aiConfig) =>
      createChinaFeedbackProvider({
        apiKey: aiConfig.apiKey,
        baseUrl: aiConfig.baseUrl,
        model: aiConfig.model,
      }));
  const logger =
    overrides.logger ??
    ((record) =>
      console.info("[MindTrace China Web Runtime]", JSON.stringify(record)));

  const applicationPool = makePgPool(config.postgres.application);
  const identityPool = makePgPool(config.postgres.identity);
  const authPool = makeAuthPool({
    gateway: config.postgres.authGateway,
    worker: config.postgres.authWorker,
  });
  const deletionGatewayHandle = makeDeletionGateway(
    config.postgres.deletionGateway,
  );

  const accounts = new PostgresAccountRepository(applicationPool);
  const identities = new PostgresIdentityRepository(identityPool);
  const journals = new PostgresJournalRepository(applicationPool);
  const feedbackRepository = new PostgresFeedbackRepository(applicationPool);
  const plansRepository = new PostgresPlansRepository(applicationPool);
  const longTermInsightsRepository = new PostgresLongTermInsightsRepository(
    applicationPool,
  );
  const reportsBillingRepository = new PostgresReportsBillingRepository(
    applicationPool,
  );
  const billingProvider: BillingProvider = overrides.createBillingProvider
    ? overrides.createBillingProvider(reportsBillingRepository)
    : createTestBillingProvider(reportsBillingRepository);
  const exportRepository = new PostgresExportRepository(applicationPool);
  const exportService = new ChinaExportService({
    repository: exportRepository,
  });
  const deletionGateway = new PostgresAccountDeletionGatewayRepository(
    deletionGatewayHandle.executor,
  );

  const flow = createIsolatedChinaAuth({
    config: config.auth,
    origin: config.origin,
    sql: authPool,
    accounts,
    identities,
    transport: createCloudBaseFetchTransport(fetcher),
    network: createTrustedNetworkResolver(config.proxy),
    keys: config.keys,
  });

  const enabledAiConfig = config.aiFeedback.enabled ? config.aiFeedback : null;
  const feedbackProvider: AiFeedbackProvider = enabledAiConfig
    ? makeFeedbackProvider(enabledAiConfig)
    : new UnconfiguredAiFeedbackProvider();
  const customSafetyClassifier = overrides.createSafetyClassifier;
  const safetyClassifier: SafetyClassifier = enabledAiConfig
    ? createChinaSafetyClassifier(
        {
          apiKey: enabledAiConfig.apiKey,
          baseUrl: enabledAiConfig.baseUrl,
          model: enabledAiConfig.model,
          timeoutMs: enabledAiConfig.timeoutMs,
          fetcher,
        },
        customSafetyClassifier
          ? () => customSafetyClassifier(enabledAiConfig)
          : undefined,
      )
    : createChinaSafetyClassifier(null);
  const feedbackTimeoutMs = enabledAiConfig
    ? enabledAiConfig.timeoutMs
    : 30_000;
  const feedbackMetadata: Record<string, string> = {
    sourceType: enabledAiConfig ? "ai_generated" : "safe_fallback",
    modelVersion: enabledAiConfig ? enabledAiConfig.model : "unconfigured",
    promptVersion: CHINA_FEEDBACK_PROMPT_VERSION,
    safetyPolicyVersion: CHINA_FEEDBACK_SAFETY_POLICY_VERSION,
  };
  const feedbackService = new ChinaFeedbackService(
    journals,
    feedbackRepository,
    feedbackProvider,
    (handle) => flow.service.authorize(handle, true),
    feedbackMetadata,
    feedbackTimeoutMs,
    safetyClassifier,
  );

  const planSuggestionProvider: ChinaPlanSuggestionProvider = enabledAiConfig
    ? overrides.createPlanSuggestionProvider
      ? overrides.createPlanSuggestionProvider(enabledAiConfig)
      : createChinaPlanSuggestionProvider({
          apiKey: enabledAiConfig.apiKey,
          baseUrl: enabledAiConfig.baseUrl,
          model: enabledAiConfig.model,
          fetcher,
        })
    : createChinaPlanSuggestionProvider(null);
  const longTermInsightProvider: ChinaLongTermInsightProvider = enabledAiConfig
    ? overrides.createLongTermInsightProvider
      ? overrides.createLongTermInsightProvider(enabledAiConfig)
      : createChinaLongTermInsightProvider({
          apiKey: enabledAiConfig.apiKey,
          baseUrl: enabledAiConfig.baseUrl,
          model: enabledAiConfig.model,
          fetcher,
        })
    : createChinaLongTermInsightProvider(null);
  const planSuggestionService = new ChinaPlanSuggestionService({
    journal: journals,
    accounts,
    plans: plansRepository,
    provider: planSuggestionProvider,
    timeoutMs: feedbackTimeoutMs,
  });
  const longTermInsightService = new ChinaLongTermInsightService({
    journal: journals,
    accounts,
    insights: longTermInsightsRepository,
    provider: longTermInsightProvider,
    timeoutMs: feedbackTimeoutMs,
  });
  const monthlyReportProvider: ChinaMonthlyReportProvider =
    enabledAiConfig && overrides.createMonthlyReportProvider
      ? overrides.createMonthlyReportProvider(enabledAiConfig)
      : new UnconfiguredChinaMonthlyReportProvider();
  const monthlyReportService = new ChinaMonthlyReportService({
    journal: journals,
    accounts,
    reports: reportsBillingRepository,
    billing: billingProvider,
    provider: monthlyReportProvider,
    timeoutMs: feedbackTimeoutMs,
  });

  const runtime: ChinaLocalRuntime = Object.freeze({
    flow,
    origin: config.origin,
    recordConsent: (scope, input) => accounts.recordConsent(scope, input),
    journal: Object.freeze({
      repository: journals,
      accounts,
    }),
    longTerm: Object.freeze({
      journal: journals,
      accounts,
      plans: plansRepository,
      planSuggestions: planSuggestionService,
      insights: longTermInsightService,
      feedback: feedbackRepository,
    }),
    monthlyReports: Object.freeze({
      service: monthlyReportService,
      accounts,
    }),
    feedback: feedbackService,
    deletion: Object.freeze({
      gateway: deletionGateway,
    }),
    export: Object.freeze({
      service: exportService,
    }),
  });

  const summary = summarizeChinaWebRuntimeConfig(config);
  logger({ event: "runtime_initialized", ...summary });

  let closing: Promise<void> | undefined;
  return Object.freeze({
    runtime,
    summary,
    close(): Promise<void> {
      if (!closing) {
        closing = Promise.allSettled([
          applicationPool.close(),
          identityPool.close(),
          authPool.close(),
          deletionGatewayHandle.close(),
        ]).then((results) => {
          const failedCount = results.filter(
            (item) => item.status === "rejected",
          ).length;
          logger({ event: "runtime_closed", failedPools: failedCount });
          if (failedCount > 0) {
            throw new Error("CHINA_WEB_RUNTIME_CLOSE_FAILED");
          }
        });
      }
      return closing;
    },
  });
}

const productionSlot = Symbol.for("mindtrace.cn.production-runtime.v1");
type ProductionProcess = NodeJS.Process & {
  [productionSlot]?: {
    readonly pid: number;
    readonly handle: ChinaWebRuntimeHandle;
  };
};

/**
 * Explicit opt-in gate for the live China production web runtime. Never
 * activates implicitly for international builds or closed local test runs.
 */
export function isChinaProductionRuntimeEnabled(
  env: EnvRecord = process.env,
): boolean {
  return (
    env.AUTH_PROVIDER === "cloudbase" &&
    env.DATA_BACKEND === "postgres" &&
    env.MINDTRACE_CN_LOCAL_TEST !== "1" &&
    env.MINDTRACE_CN_PRODUCTION_RUNTIME === "1"
  );
}

/**
 * Unified China runtime resolver for `/api/cn/*` and `/cn/*`.
 * Precedence:
 * 1. Closed local test harness (`getChinaLocalRuntime()`) when installed.
 * 2. Explicitly opted-in production runtime (`MINDTRACE_CN_PRODUCTION_RUNTIME=1`).
 * 3. `null` (fail-closed: routes return 404).
 */
export function resolveChinaRuntime(
  env: EnvRecord = process.env,
  overrides?: ChinaWebRuntimeOverrides,
): ChinaLocalRuntime | null {
  const local = getChinaLocalRuntime();
  if (local) return local;

  if (!isChinaProductionRuntimeEnabled(env)) {
    return null;
  }

  const host = process as ProductionProcess;
  const cached = host[productionSlot];
  if (cached && cached.pid === process.pid) {
    return cached.handle.runtime;
  }

  const config = parseChinaWebRuntimeConfig(env);
  const handle = createChinaWebRuntime(config, overrides);
  Object.defineProperty(host, productionSlot, {
    value: Object.freeze({ pid: process.pid, handle }),
    configurable: true,
  });
  return handle.runtime;
}

export async function closeChinaProductionRuntime(): Promise<void> {
  const host = process as ProductionProcess;
  const cached = host[productionSlot];
  if (!cached || cached.pid !== process.pid) return;
  delete host[productionSlot];
  await cached.handle.close();
}
