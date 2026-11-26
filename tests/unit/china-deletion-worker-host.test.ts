import { describe, expect, it, vi } from "vitest";

import {
  parseChinaDeletionWorkerConfig,
  type EnvRecord,
} from "@/server/china-runtime/config";
import {
  createChinaDeletionWorkerHost,
  parseDeletionWorkerCliArgs,
  runChinaDeletionWorkerCli,
  type CloseableWorkerExecutor,
} from "@/server/china-runtime/deletion-worker-host";

function makeWorkerEnv(overrides: EnvRecord = {}): EnvRecord {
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

describe("parseDeletionWorkerCliArgs", () => {
  it("accepts only explicit single mode flags", () => {
    expect(parseDeletionWorkerCliArgs(["--preflight"])).toBe("preflight");
    expect(parseDeletionWorkerCliArgs(["--once"])).toBe("once");
    expect(parseDeletionWorkerCliArgs(["--loop"])).toBe("loop");
    expect(() => parseDeletionWorkerCliArgs([])).toThrow("INVALID_CLI_ARGS");
    expect(() => parseDeletionWorkerCliArgs(["--unknown"])).toThrow(
      "INVALID_CLI_ARGS",
    );
    expect(() => parseDeletionWorkerCliArgs(["--once", "--loop"])).toThrow(
      "INVALID_CLI_ARGS",
    );
  });
});

describe("createChinaDeletionWorkerHost & CLI", () => {
  it("runs --preflight without creating a DB executor or network transport and logs zero secrets", async () => {
    const createWorkerExecutor = vi.fn<() => CloseableWorkerExecutor>();
    const logs: Array<Readonly<Record<string, unknown>>> = [];

    const code = await runChinaDeletionWorkerCli({
      argv: ["--preflight"],
      env: makeWorkerEnv(),
      overrides: {
        createWorkerExecutor,
        logger: (record) => logs.push(record),
      },
    });

    expect(code).toBe(0);
    expect(createWorkerExecutor).not.toHaveBeenCalled();
    expect(logs).toHaveLength(1);
    expect(logs[0].event).toBe("preflight_passed");

    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain("fictional-del-wk-password-secret");
    expect(serialized).not.toContain("AKIDfictionalSecretId0001");
    expect(serialized).not.toContain("fictionalCamSecretKey0001");
  });

  it("returns exit code 1 with sanitized diagnostics on invalid config", async () => {
    const logs: Array<Readonly<Record<string, unknown>>> = [];
    const code = await runChinaDeletionWorkerCli({
      argv: ["--preflight"],
      env: makeWorkerEnv({
        POSTHOG_ENABLED: "true",
        CLOUDBASE_CAM_SECRET_KEY: "secret with spaces",
      }),
      overrides: {
        logger: (record) => logs.push(record),
      },
    });

    expect(code).toBe(1);
    expect(logs[0].event).toBe("config_invalid");
    expect(JSON.stringify(logs)).not.toContain("secret with spaces");
  });

  it("executes a single batch via --once and closes the worker pool", async () => {
    const close = vi.fn(async () => {});
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const logs: Array<Readonly<Record<string, unknown>>> = [];

    const code = await runChinaDeletionWorkerCli({
      argv: ["--once"],
      env: makeWorkerEnv(),
      overrides: {
        createWorkerExecutor: () => ({
          executor: { query },
          close,
        }),
        createCamTransport: () => async () => {
          throw new Error("UNEXPECTED_CAM_CALL");
        },
        logger: (record) => logs.push(record),
      },
    });

    expect(code).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(logs.map((l) => l.event)).toEqual([
      "worker_initialized",
      "batch_completed",
      "worker_closed",
    ]);
  });

  it("runs loop iterations and shuts down cleanly when AbortSignal fires", async () => {
    const config = parseChinaDeletionWorkerConfig(
      makeWorkerEnv({ MINDTRACE_DELETION_POLL_INTERVAL_MS: "1000" }),
    );
    const close = vi.fn(async () => {});
    const controller = new AbortController();
    let polls = 0;

    const host = createChinaDeletionWorkerHost(config, {
      createWorkerExecutor: () => ({
        executor: {
          query: async () => {
            polls += 1;
            if (polls >= 2) controller.abort();
            return { rows: [], rowCount: 0 };
          },
        },
        close,
      }),
      createCamTransport: () => async () => {
        throw new Error("UNEXPECTED_CAM_CALL");
      },
      sleep: async () => {},
      logger: () => {},
    });

    const result = await host.runLoop(controller.signal);
    expect(result.iterations).toBe(2);
    await host.close();
    await host.close();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
