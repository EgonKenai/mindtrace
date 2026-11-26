import "server-only";
import { Pool } from "pg";

import type { AuthPoolConfig } from "@/server/auth/storage/pool";
import { postgresTypeParser } from "@/server/data/postgres/connection";
import {
  CloudBaseCamDeletionAdapter,
  createCloudBaseCamFetchTransport,
  type CloudBaseCamHttpTransport,
} from "@/server/deletion/cloudbase-cam-v3";
import {
  AccountDeletionWorkerService,
  type DeletionWorkerBatchResult,
  type DeletionWorkerOutcomeKind,
} from "@/server/deletion/deletion-worker-service";
import {
  PostgresDeletionWorkerRepository,
  type DeletionQueryExecutor,
  type DeletionQueryResult,
  type DeletionQueryRow,
} from "@/server/deletion/postgres-deletion-repository";

import {
  ChinaRuntimeConfigError,
  parseChinaDeletionWorkerConfig,
  summarizeChinaDeletionWorkerConfig,
  type ChinaDeletionWorkerConfig,
  type EnvRecord,
} from "./config";

export type DeletionWorkerCliMode = "preflight" | "once" | "loop";

export interface CloseableWorkerExecutor {
  readonly executor: DeletionQueryExecutor;
  close(): Promise<void>;
}

export interface ChinaDeletionWorkerHostOverrides {
  readonly createWorkerExecutor?: (
    config: AuthPoolConfig,
  ) => CloseableWorkerExecutor;
  readonly createCamTransport?: () => CloudBaseCamHttpTransport;
  readonly fetcher?: typeof globalThis.fetch;
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
  readonly nowMs?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface ChinaDeletionWorkerHost {
  readonly summary: ReturnType<typeof summarizeChinaDeletionWorkerConfig>;
  runOnce(signal?: AbortSignal): Promise<DeletionWorkerBatchResult>;
  runLoop(signal: AbortSignal): Promise<{ readonly iterations: number }>;
  close(): Promise<void>;
}

function createDeletionWorkerPgExecutor(
  config: AuthPoolConfig,
): CloseableWorkerExecutor {
  const pool = new Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.tls ? { rejectUnauthorized: true } : false,
    max: 2,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    statement_timeout: 10_000,
    query_timeout: 11_000,
    lock_timeout: 5_000,
    idle_in_transaction_session_timeout: 15_000,
    options: "-c timezone=UTC -c search_path=pg_catalog",
    client_encoding: "UTF8",
    application_name: "mindtrace_deletion_worker",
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

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function summarizeBatchOutcomes(
  batch: DeletionWorkerBatchResult,
): Readonly<Partial<Record<DeletionWorkerOutcomeKind, number>>> {
  const counts: Partial<Record<DeletionWorkerOutcomeKind, number>> = {};
  for (const item of batch.results) {
    counts[item.outcome] = (counts[item.outcome] ?? 0) + 1;
  }
  return Object.freeze(counts);
}

/**
 * Composes the standalone China account-deletion worker host.
 * Logs strictly sanitized metrics (never subjects, emails, appUserIds,
 * credentials, or raw upstream payloads).
 */
export function createChinaDeletionWorkerHost(
  config: ChinaDeletionWorkerConfig,
  overrides: ChinaDeletionWorkerHostOverrides = {},
): ChinaDeletionWorkerHost {
  const makeExecutor =
    overrides.createWorkerExecutor ?? createDeletionWorkerPgExecutor;
  const fetcher = overrides.fetcher ?? globalThis.fetch;
  const transport =
    overrides.createCamTransport?.() ??
    createCloudBaseCamFetchTransport(fetcher);
  const logger =
    overrides.logger ??
    ((record) =>
      console.info("[MindTrace Deletion Worker]", JSON.stringify(record)));
  const nowMs = overrides.nowMs ?? (() => Date.now());
  const sleep = overrides.sleep ?? abortableSleep;

  const executorHandle = makeExecutor(config.postgres);
  const repository = new PostgresDeletionWorkerRepository(
    executorHandle.executor,
  );
  const camAdapter = new CloudBaseCamDeletionAdapter(config.cam, transport, {
    timeoutMs: config.worker.camTimeoutMs,
  });
  const service = new AccountDeletionWorkerService(repository, camAdapter, {
    leaseSeconds: config.worker.leaseSeconds,
    batchLimit: config.worker.batchLimit,
    jitterRatio: config.worker.jitterRatio,
    nowMs,
  });

  const summary = summarizeChinaDeletionWorkerConfig(config);
  logger({ event: "worker_initialized", ...summary });

  let closing: Promise<void> | undefined;

  async function runOnce(
    signal?: AbortSignal,
  ): Promise<DeletionWorkerBatchResult> {
    const startedAt = nowMs();
    const batch = await service.runOnce({ signal });
    logger({
      event: "batch_completed",
      scanned: batch.scanned,
      processed: batch.results.length,
      outcomes: summarizeBatchOutcomes(batch),
      durationMs: Math.max(0, nowMs() - startedAt),
    });
    return batch;
  }

  async function runLoop(
    signal: AbortSignal,
  ): Promise<{ readonly iterations: number }> {
    let iterations = 0;
    logger({
      event: "worker_loop_started",
      pollIntervalMs: config.worker.pollIntervalMs,
    });
    while (!signal.aborted) {
      iterations += 1;
      try {
        await runOnce(signal);
      } catch (error) {
        logger({
          event: "batch_error",
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
      if (signal.aborted) break;
      await sleep(config.worker.pollIntervalMs, signal);
    }
    logger({ event: "worker_loop_stopped", iterations });
    return { iterations };
  }

  return Object.freeze({
    summary,
    runOnce,
    runLoop,
    close(): Promise<void> {
      if (!closing) {
        closing = executorHandle.close().then(() => {
          logger({ event: "worker_closed" });
        });
      }
      return closing;
    },
  });
}

export function parseDeletionWorkerCliArgs(
  argv: readonly string[],
): DeletionWorkerCliMode {
  if (argv.length !== 1) {
    throw new Error("INVALID_CLI_ARGS");
  }
  const flag = argv[0];
  if (flag === "--preflight") return "preflight";
  if (flag === "--once") return "once";
  if (flag === "--loop") return "loop";
  throw new Error("INVALID_CLI_ARGS");
}

export interface DeletionWorkerCliOptions {
  readonly argv: readonly string[];
  readonly env: EnvRecord;
  readonly signal?: AbortSignal;
  readonly overrides?: ChinaDeletionWorkerHostOverrides;
}

export async function runChinaDeletionWorkerCli(
  options: DeletionWorkerCliOptions,
): Promise<number> {
  const logger =
    options.overrides?.logger ??
    ((record) =>
      console.info("[MindTrace Deletion Worker]", JSON.stringify(record)));

  let mode: DeletionWorkerCliMode;
  try {
    mode = parseDeletionWorkerCliArgs(options.argv);
  } catch {
    logger({
      event: "cli_argument_error",
      expected: ["--preflight", "--once", "--loop"],
    });
    return 1;
  }

  let config: ChinaDeletionWorkerConfig;
  try {
    config = parseChinaDeletionWorkerConfig(options.env);
  } catch (error) {
    if (error instanceof ChinaRuntimeConfigError) {
      logger({ event: "config_invalid", ...error.toJSON() });
    } else {
      logger({ event: "config_invalid", code: "UNKNOWN_CONFIG_ERROR" });
    }
    return 1;
  }

  if (mode === "preflight") {
    logger({
      event: "preflight_passed",
      ...summarizeChinaDeletionWorkerConfig(config),
    });
    return 0;
  }

  const host = createChinaDeletionWorkerHost(config, {
    ...options.overrides,
    logger,
  });
  try {
    if (mode === "once") {
      await host.runOnce(options.signal);
    } else {
      const controller = new AbortController();
      const signal = options.signal ?? controller.signal;
      await host.runLoop(signal);
    }
    return 0;
  } catch (error) {
    logger({
      event: "worker_fatal_error",
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return 1;
  } finally {
    await host.close().catch(() => undefined);
  }
}
