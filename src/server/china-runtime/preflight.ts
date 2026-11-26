import "server-only";

import {
  ChinaRuntimeConfigError,
  parseChinaWebRuntimeConfig,
  summarizeChinaWebRuntimeConfig,
  type ChinaRuntimeConfigIssue,
  type EnvRecord,
} from "./config";
import { isChinaProductionRuntimeEnabled } from "./web-runtime";

export type ChinaWebRuntimeSummary = ReturnType<
  typeof summarizeChinaWebRuntimeConfig
>;

export type ChinaWebPreflightResult =
  | {
      readonly ok: true;
      readonly productionRuntimeOptedIn: boolean;
      readonly summary: ChinaWebRuntimeSummary;
    }
  | {
      readonly ok: false;
      readonly productionRuntimeOptedIn: boolean;
      readonly errorCode:
        | "CHINA_RUNTIME_CONFIG_INVALID"
        | "PREFLIGHT_UNEXPECTED_ERROR";
      readonly issues: readonly ChinaRuntimeConfigIssue[];
    };

/**
 * Pure offline configuration preflight for the China mainland web runtime.
 * Never opens database pools, never performs network requests, and never
 * echoes environment variable values or secrets.
 */
export function runChinaWebRuntimePreflight(
  env: EnvRecord = process.env,
): ChinaWebPreflightResult {
  const productionRuntimeOptedIn = isChinaProductionRuntimeEnabled(env);

  try {
    const config = parseChinaWebRuntimeConfig(env);
    return Object.freeze({
      ok: true as const,
      productionRuntimeOptedIn,
      summary: summarizeChinaWebRuntimeConfig(config),
    });
  } catch (error) {
    if (error instanceof ChinaRuntimeConfigError) {
      return Object.freeze({
        ok: false as const,
        productionRuntimeOptedIn,
        errorCode: error.code,
        issues: error.issues,
      });
    }
    return Object.freeze({
      ok: false as const,
      productionRuntimeOptedIn,
      errorCode: "PREFLIGHT_UNEXPECTED_ERROR" as const,
      issues: Object.freeze([]),
    });
  }
}

export interface WebPreflightCliArgs {
  readonly requireOptIn: boolean;
}

export function parseWebPreflightCliArgs(
  argv: readonly string[],
): WebPreflightCliArgs {
  if (argv.length === 0) {
    return Object.freeze({ requireOptIn: false });
  }
  if (argv.length === 1 && argv[0] === "--require-opt-in") {
    return Object.freeze({ requireOptIn: true });
  }
  throw new Error("INVALID_CLI_ARGS");
}

export interface WebPreflightCliOptions {
  readonly argv: readonly string[];
  readonly env: EnvRecord;
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
}

/**
 * Runs the sanitized offline China web runtime preflight CLI.
 * Exit codes: 0 = passed, 1 = config/opt-in failed, 2 = invalid CLI args.
 */
export function runChinaWebRuntimePreflightCli(
  options: WebPreflightCliOptions,
): number {
  const logger =
    options.logger ??
    ((record) =>
      console.info("[MindTrace China Web Preflight]", JSON.stringify(record)));

  let args: WebPreflightCliArgs;
  try {
    args = parseWebPreflightCliArgs(options.argv);
  } catch {
    logger({
      event: "invalid_cli_args",
      allowedFlags: ["--require-opt-in"],
    });
    return 2;
  }

  const result = runChinaWebRuntimePreflight(options.env);
  if (!result.ok) {
    logger({
      event: "web_preflight_failed",
      productionRuntimeOptedIn: result.productionRuntimeOptedIn,
      errorCode: result.errorCode,
      issues: result.issues,
    });
    return 1;
  }

  if (args.requireOptIn && !result.productionRuntimeOptedIn) {
    logger({
      event: "web_preflight_failed",
      productionRuntimeOptedIn: false,
      errorCode: "CHINA_RUNTIME_CONFIG_INVALID",
      issues: [
        {
          field: "MINDTRACE_CN_PRODUCTION_RUNTIME",
          code: "OPT_IN_REQUIRED",
        },
      ],
    });
    return 1;
  }

  logger({
    event: "web_preflight_passed",
    productionRuntimeOptedIn: result.productionRuntimeOptedIn,
    summary: result.summary,
  });
  return 0;
}
