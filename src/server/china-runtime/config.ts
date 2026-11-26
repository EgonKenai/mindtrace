import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";

import {
  readAuthConfig,
  type CloudBaseAuthConfig,
} from "@/server/auth/providers/config";
import type { AuthPoolConfig } from "@/server/auth/storage/pool";
import {
  validatePostgresConfig,
  type PostgresConfig,
} from "@/server/data/postgres/config";
import {
  cloudBaseCamConfigSchema,
  type CloudBaseCamConfig,
} from "@/server/deletion/cloudbase-cam-v3";

import {
  TRUSTED_SINGLE_IP_HEADERS,
  trustedProxyPolicySchema,
  type TrustedProxyPolicy,
} from "./network";

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export interface ChinaRuntimeConfigIssue {
  readonly field: string;
  readonly code: string;
}

/**
 * Sanitized configuration error. Never includes environment variable values,
 * passwords, cryptographic keys, tokens, or connection strings.
 */
export class ChinaRuntimeConfigError extends Error {
  readonly code = "CHINA_RUNTIME_CONFIG_INVALID" as const;
  readonly issues: readonly ChinaRuntimeConfigIssue[];

  constructor(issues: readonly ChinaRuntimeConfigIssue[]) {
    super(
      `CHINA_RUNTIME_CONFIG_INVALID (${issues.map((item) => `${item.field}:${item.code}`).join(",")})`,
    );
    this.name = "ChinaRuntimeConfigError";
    this.issues = Object.freeze(
      issues.map((item) =>
        Object.freeze({ field: item.field, code: item.code }),
      ),
    );
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      issues: this.issues,
    };
  }
}

export interface ChinaAiFeedbackConfigDisabled {
  readonly enabled: false;
}

export interface ChinaAiFeedbackConfigEnabled {
  readonly enabled: true;
  readonly provider: "qwen";
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs: number;
}

export type ChinaAiFeedbackConfig =
  | ChinaAiFeedbackConfigDisabled
  | ChinaAiFeedbackConfigEnabled;

export interface ChinaWebRuntimeConfig {
  readonly nodeEnv: "development" | "test" | "production";
  readonly origin: string;
  readonly auth: CloudBaseAuthConfig;
  readonly keys: {
    readonly version: string;
    readonly session: Uint8Array;
    readonly challenge: Uint8Array;
    readonly hmac: Uint8Array;
  };
  readonly postgres: {
    readonly application: PostgresConfig;
    readonly identity: PostgresConfig;
    readonly authGateway: AuthPoolConfig;
    readonly authWorker: AuthPoolConfig;
    readonly deletionGateway: AuthPoolConfig;
  };
  readonly proxy: TrustedProxyPolicy;
  readonly aiFeedback: ChinaAiFeedbackConfig;
}

export interface ChinaDeletionWorkerConfig {
  readonly nodeEnv: "development" | "test" | "production";
  readonly postgres: AuthPoolConfig;
  readonly cam: CloudBaseCamConfig;
  readonly worker: {
    readonly leaseSeconds: number;
    readonly batchLimit: number;
    readonly pollIntervalMs: number;
    readonly jitterRatio: number;
    readonly camTimeoutMs: number;
  };
}

const nodeEnvSchema = z.enum(["development", "test", "production"]);
const keyVersionSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const pgHostSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(/^[a-zA-Z0-9.:-]+$/);
const pgPortSchema = z.number().int().min(1).max(65535);
const pgIdentifierSchema = z.string().min(1).max(63);
const nonEmptySecretSchema = z.string().min(1).max(4096);
const qwenModelSchema = z.string().trim().min(1).max(128).regex(/^\S+$/);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const FORBIDDEN_PG_USERS = new Set(["postgres", "mindtrace_owner"]);

function readTrimmed(env: EnvRecord, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseNodeEnv(
  env: EnvRecord,
  issues: ChinaRuntimeConfigIssue[],
): "development" | "test" | "production" {
  const raw = env.NODE_ENV ?? "development";
  const parsed = nodeEnvSchema.safeParse(raw);
  if (!parsed.success) {
    issues.push({ field: "NODE_ENV", code: "INVALID_NODE_ENV" });
    return "development";
  }
  return parsed.data;
}

function validateCommonChinaGuards(
  env: EnvRecord,
  nodeEnv: "development" | "test" | "production",
  issues: ChinaRuntimeConfigIssue[],
): void {
  if (env.AUTH_PROVIDER !== "cloudbase") {
    issues.push({ field: "AUTH_PROVIDER", code: "MUST_BE_CLOUDBASE" });
  }
  if (env.DATA_BACKEND !== "postgres") {
    issues.push({ field: "DATA_BACKEND", code: "MUST_BE_POSTGRES" });
  }
  if (
    env.APP_MARKET !== undefined &&
    env.APP_MARKET !== "" &&
    env.APP_MARKET !== "cn"
  ) {
    issues.push({ field: "APP_MARKET", code: "MUST_BE_CN" });
  }
  if (
    env.POSTHOG_ENABLED !== undefined &&
    env.POSTHOG_ENABLED !== "" &&
    env.POSTHOG_ENABLED !== "false"
  ) {
    issues.push({ field: "POSTHOG_ENABLED", code: "MUST_BE_DISABLED" });
  }
  if (
    env.POSTHOG_PROJECT_KEY !== undefined &&
    env.POSTHOG_PROJECT_KEY.trim() !== ""
  ) {
    issues.push({ field: "POSTHOG_PROJECT_KEY", code: "MUST_BE_EMPTY" });
  }
  if (nodeEnv === "production" && env.MINDTRACE_CN_LOCAL_TEST === "1") {
    issues.push({
      field: "MINDTRACE_CN_LOCAL_TEST",
      code: "FORBIDDEN_IN_PRODUCTION",
    });
  }
}

function parsePgTarget(
  env: EnvRecord,
  nodeEnv: "development" | "test" | "production",
  issues: ChinaRuntimeConfigIssue[],
): { host: string; port: number; database: string; tls: boolean } | null {
  const host = readTrimmed(env, "MINDTRACE_PG_HOST");
  const portRaw = readTrimmed(env, "MINDTRACE_PG_PORT");
  const database = readTrimmed(env, "MINDTRACE_PG_DATABASE");
  const tlsRaw = readTrimmed(env, "MINDTRACE_PG_TLS");

  let valid = true;
  if (!host || !pgHostSchema.safeParse(host).success) {
    issues.push({ field: "MINDTRACE_PG_HOST", code: "INVALID_PG_HOST" });
    valid = false;
  }
  const portNum = portRaw !== undefined ? Number(portRaw) : Number.NaN;
  if (!pgPortSchema.safeParse(portNum).success) {
    issues.push({ field: "MINDTRACE_PG_PORT", code: "INVALID_PG_PORT" });
    valid = false;
  }
  if (!database || !pgIdentifierSchema.safeParse(database).success) {
    issues.push({
      field: "MINDTRACE_PG_DATABASE",
      code: "INVALID_PG_DATABASE",
    });
    valid = false;
  }

  let tls: boolean | undefined;
  if (tlsRaw === "true") tls = true;
  else if (tlsRaw === "false") tls = false;
  else {
    issues.push({ field: "MINDTRACE_PG_TLS", code: "INVALID_PG_TLS" });
    valid = false;
  }

  if (valid && tls === false) {
    if (nodeEnv === "production") {
      issues.push({
        field: "MINDTRACE_PG_TLS",
        code: "TLS_REQUIRED_IN_PRODUCTION",
      });
      valid = false;
    } else if (host !== "127.0.0.1" && host !== "::1") {
      issues.push({
        field: "MINDTRACE_PG_TLS",
        code: "TLS_REQUIRED_FOR_NON_LOOPBACK",
      });
      valid = false;
    }
  }

  if (!valid || !host || !database || tls === undefined) return null;
  return { host, port: portNum, database, tls };
}

function parsePgRoleCredentials(
  env: EnvRecord,
  userKey: string,
  passwordKey: string,
  issues: ChinaRuntimeConfigIssue[],
): { user: string; password: string } | null {
  const user = readTrimmed(env, userKey);
  const password = env[passwordKey];
  let valid = true;

  if (!user || !pgIdentifierSchema.safeParse(user).success) {
    issues.push({ field: userKey, code: "INVALID_PG_USER" });
    valid = false;
  } else if (FORBIDDEN_PG_USERS.has(user.toLowerCase())) {
    issues.push({ field: userKey, code: "SUPERUSER_ROLE_FORBIDDEN" });
    valid = false;
  }

  if (!password || !nonEmptySecretSchema.safeParse(password).success) {
    issues.push({ field: passwordKey, code: "MISSING_PG_PASSWORD" });
    valid = false;
  }

  if (!valid || !user || !password) return null;
  return { user, password };
}

function decode32ByteKey(
  env: EnvRecord,
  field: string,
  issues: ChinaRuntimeConfigIssue[],
): Uint8Array | null {
  const raw = readTrimmed(env, field);
  if (!raw) {
    issues.push({ field, code: "MISSING_KEY" });
    return null;
  }

  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    const bytes = Buffer.from(raw, "hex");
    if (bytes.length === 32) return new Uint8Array(bytes);
  }

  if (/^[A-Za-z0-9+/=]{43,44}$/.test(raw)) {
    const bytes = Buffer.from(raw, "base64");
    const canonical = bytes.toString("base64");
    if (
      bytes.length === 32 &&
      (canonical === raw || canonical.replace(/=+$/, "") === raw)
    ) {
      return new Uint8Array(bytes);
    }
  }

  issues.push({ field, code: "INVALID_32_BYTE_KEY" });
  return null;
}

function parseOrigin(
  env: EnvRecord,
  nodeEnv: "development" | "test" | "production",
  issues: ChinaRuntimeConfigIssue[],
): string | null {
  const raw = readTrimmed(env, "APP_ORIGIN");
  if (!raw) {
    issues.push({ field: "APP_ORIGIN", code: "MISSING_ORIGIN" });
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    issues.push({ field: "APP_ORIGIN", code: "INVALID_ORIGIN" });
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.origin !== raw) {
    issues.push({ field: "APP_ORIGIN", code: "HTTPS_EXACT_ORIGIN_REQUIRED" });
    return null;
  }
  if (
    nodeEnv === "production" &&
    LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  ) {
    issues.push({
      field: "APP_ORIGIN",
      code: "LOOPBACK_ORIGIN_FORBIDDEN_IN_PRODUCTION",
    });
    return null;
  }
  return parsed.origin;
}

function parseTrustedProxyPolicy(
  env: EnvRecord,
  issues: ChinaRuntimeConfigIssue[],
): TrustedProxyPolicy | null {
  const mode = readTrimmed(env, "MINDTRACE_TRUSTED_PROXY_MODE");
  if (mode === "single-header") {
    const headerName = readTrimmed(
      env,
      "MINDTRACE_TRUSTED_PROXY_HEADER",
    )?.toLowerCase();
    const parsed = trustedProxyPolicySchema.safeParse({
      mode: "single-header",
      headerName,
    });
    if (!parsed.success) {
      issues.push({
        field: "MINDTRACE_TRUSTED_PROXY_HEADER",
        code: `MUST_BE_ONE_OF_${TRUSTED_SINGLE_IP_HEADERS.join("|")}`,
      });
      return null;
    }
    return Object.freeze(parsed.data);
  }

  if (mode === "forwarded-for") {
    const hopsRaw = readTrimmed(env, "MINDTRACE_TRUSTED_PROXY_HOPS");
    const parsed = trustedProxyPolicySchema.safeParse({
      mode: "forwarded-for",
      trustedHops: hopsRaw !== undefined ? Number(hopsRaw) : Number.NaN,
    });
    if (!parsed.success) {
      issues.push({
        field: "MINDTRACE_TRUSTED_PROXY_HOPS",
        code: "INVALID_TRUSTED_HOPS",
      });
      return null;
    }
    return Object.freeze(parsed.data);
  }

  issues.push({
    field: "MINDTRACE_TRUSTED_PROXY_MODE",
    code: "INVALID_TRUSTED_PROXY_MODE",
  });
  return null;
}

function parseOptionalBoundedInt(
  env: EnvRecord,
  field: string,
  defaultValue: number,
  min: number,
  max: number,
  issues: ChinaRuntimeConfigIssue[],
): number {
  const raw = readTrimmed(env, field);
  if (raw === undefined) return defaultValue;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    issues.push({ field, code: "OUT_OF_RANGE" });
    return defaultValue;
  }
  return num;
}

function parseOptionalBoundedNumber(
  env: EnvRecord,
  field: string,
  defaultValue: number,
  min: number,
  max: number,
  issues: ChinaRuntimeConfigIssue[],
): number {
  const raw = readTrimmed(env, field);
  if (raw === undefined) return defaultValue;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) {
    issues.push({ field, code: "OUT_OF_RANGE" });
    return defaultValue;
  }
  return num;
}

function parseChinaAiFeedbackConfig(
  env: EnvRecord,
  issues: ChinaRuntimeConfigIssue[],
): ChinaAiFeedbackConfig {
  const provider = readTrimmed(env, "AI_PROVIDER");
  const apiKey = readTrimmed(env, "QWEN_API_KEY");
  const baseUrl = readTrimmed(env, "QWEN_BASE_URL");
  const model = readTrimmed(env, "QWEN_MODEL");
  const timeoutMs = parseOptionalBoundedInt(
    env,
    "QWEN_PROVIDER_TIMEOUT_MS",
    30_000,
    1_000,
    30_000,
    issues,
  );

  if (provider !== undefined && provider !== "qwen") {
    issues.push({ field: "AI_PROVIDER", code: "MUST_BE_QWEN_OR_EMPTY" });
    return Object.freeze({ enabled: false });
  }

  const anyQwenFieldSet = Boolean(apiKey || baseUrl || model);
  if (!anyQwenFieldSet) {
    return Object.freeze({ enabled: false });
  }

  if (provider !== "qwen") {
    issues.push({ field: "AI_PROVIDER", code: "REQUIRED_WHEN_QWEN_SET" });
  }
  if (!apiKey) {
    issues.push({ field: "QWEN_API_KEY", code: "MISSING_QWEN_API_KEY" });
  }
  if (!baseUrl) {
    issues.push({ field: "QWEN_BASE_URL", code: "MISSING_QWEN_BASE_URL" });
  } else {
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(baseUrl);
    } catch {
      parsedUrl = null;
    }
    if (!parsedUrl || parsedUrl.protocol !== "https:") {
      issues.push({ field: "QWEN_BASE_URL", code: "HTTPS_URL_REQUIRED" });
    } else if (/\/chat\/completions\/?$/i.test(parsedUrl.pathname)) {
      issues.push({
        field: "QWEN_BASE_URL",
        code: "MUST_NOT_INCLUDE_CHAT_COMPLETIONS",
      });
    }
  }
  if (!model || !qwenModelSchema.safeParse(model).success) {
    issues.push({ field: "QWEN_MODEL", code: "INVALID_QWEN_MODEL" });
  }

  if (!apiKey || !baseUrl || !model) {
    return Object.freeze({ enabled: false });
  }

  return Object.freeze({
    enabled: true,
    provider: "qwen",
    apiKey,
    baseUrl,
    model,
    timeoutMs,
  });
}

/**
 * Validates and parses all required server environment variables for the China
 * web runtime without opening any network or database connection.
 */
export function parseChinaWebRuntimeConfig(
  env: EnvRecord,
): ChinaWebRuntimeConfig {
  const issues: ChinaRuntimeConfigIssue[] = [];
  const nodeEnv = parseNodeEnv(env, issues);
  validateCommonChinaGuards(env, nodeEnv, issues);

  const origin = parseOrigin(env, nodeEnv, issues);

  let auth: CloudBaseAuthConfig | null = null;
  if (env.AUTH_PROVIDER === "cloudbase" && env.DATA_BACKEND === "postgres") {
    try {
      const parsedAuth = readAuthConfig(env);
      if (parsedAuth.provider === "cloudbase") {
        auth = parsedAuth;
      } else {
        issues.push({ field: "AUTH_PROVIDER", code: "MUST_BE_CLOUDBASE" });
      }
    } catch {
      issues.push({
        field: "CLOUDBASE_AUTH",
        code: "INVALID_CLOUDBASE_AUTH_CONFIG",
      });
    }
  }

  const keyVersion = readTrimmed(env, "MINDTRACE_CHINA_KEY_VERSION");
  if (!keyVersion || !keyVersionSchema.safeParse(keyVersion).success) {
    issues.push({
      field: "MINDTRACE_CHINA_KEY_VERSION",
      code: "INVALID_KEY_VERSION",
    });
  }
  const sessionKey = decode32ByteKey(
    env,
    "MINDTRACE_CHINA_SESSION_KEY",
    issues,
  );
  const challengeKey = decode32ByteKey(
    env,
    "MINDTRACE_CHINA_CHALLENGE_KEY",
    issues,
  );
  const hmacKey = decode32ByteKey(env, "MINDTRACE_CHINA_HMAC_KEY", issues);
  if (sessionKey && challengeKey && hmacKey) {
    const digests = new Set(
      [sessionKey, challengeKey, hmacKey].map((key) =>
        createHash("sha256").update(key).digest("hex"),
      ),
    );
    if (digests.size !== 3) {
      issues.push({
        field: "MINDTRACE_CHINA_KEYS",
        code: "KEY_REUSE_FORBIDDEN",
      });
    }
  }

  const pgTarget = parsePgTarget(env, nodeEnv, issues);
  const appCreds = parsePgRoleCredentials(
    env,
    "MINDTRACE_PG_APP_USER",
    "MINDTRACE_PG_APP_PASSWORD",
    issues,
  );
  const identityCreds = parsePgRoleCredentials(
    env,
    "MINDTRACE_PG_IDENTITY_USER",
    "MINDTRACE_PG_IDENTITY_PASSWORD",
    issues,
  );
  const authGatewayCreds = parsePgRoleCredentials(
    env,
    "MINDTRACE_PG_AUTH_GATEWAY_USER",
    "MINDTRACE_PG_AUTH_GATEWAY_PASSWORD",
    issues,
  );
  const authWorkerCreds = parsePgRoleCredentials(
    env,
    "MINDTRACE_PG_AUTH_WORKER_USER",
    "MINDTRACE_PG_AUTH_WORKER_PASSWORD",
    issues,
  );
  const deletionGatewayCreds = parsePgRoleCredentials(
    env,
    "MINDTRACE_PG_DELETION_GATEWAY_USER",
    "MINDTRACE_PG_DELETION_GATEWAY_PASSWORD",
    issues,
  );

  const webRoleEntries = [
    { field: "MINDTRACE_PG_APP_USER", creds: appCreds },
    { field: "MINDTRACE_PG_IDENTITY_USER", creds: identityCreds },
    { field: "MINDTRACE_PG_AUTH_GATEWAY_USER", creds: authGatewayCreds },
    { field: "MINDTRACE_PG_AUTH_WORKER_USER", creds: authWorkerCreds },
    {
      field: "MINDTRACE_PG_DELETION_GATEWAY_USER",
      creds: deletionGatewayCreds,
    },
  ];
  const seenUsers = new Set<string>();
  for (const entry of webRoleEntries) {
    if (!entry.creds) continue;
    const normalized = entry.creds.user.toLowerCase();
    if (seenUsers.has(normalized)) {
      issues.push({ field: entry.field, code: "ROLE_USER_REUSE_FORBIDDEN" });
    } else {
      seenUsers.add(normalized);
    }
  }

  const proxy = parseTrustedProxyPolicy(env, issues);
  const aiFeedback = parseChinaAiFeedbackConfig(env, issues);

  if (
    issues.length > 0 ||
    !origin ||
    !auth ||
    !keyVersion ||
    !sessionKey ||
    !challengeKey ||
    !hmacKey ||
    !pgTarget ||
    !appCreds ||
    !identityCreds ||
    !authGatewayCreds ||
    !authWorkerCreds ||
    !deletionGatewayCreds ||
    !proxy
  ) {
    throw new ChinaRuntimeConfigError(issues);
  }

  const application = validatePostgresConfig({
    role: "application",
    host: pgTarget.host,
    port: pgTarget.port,
    database: pgTarget.database,
    user: appCreds.user,
    password: appCreds.password,
    tls: pgTarget.tls,
  });
  const identity = validatePostgresConfig({
    role: "identity",
    host: pgTarget.host,
    port: pgTarget.port,
    database: pgTarget.database,
    user: identityCreds.user,
    password: identityCreds.password,
    tls: pgTarget.tls,
  });

  const makeAuthPool = (creds: {
    user: string;
    password: string;
  }): AuthPoolConfig =>
    Object.freeze({
      host: pgTarget.host,
      port: pgTarget.port,
      database: pgTarget.database,
      user: creds.user,
      password: creds.password,
      tls: pgTarget.tls,
    });

  return Object.freeze({
    nodeEnv,
    origin,
    auth,
    keys: Object.freeze({
      version: keyVersion,
      session: sessionKey,
      challenge: challengeKey,
      hmac: hmacKey,
    }),
    postgres: Object.freeze({
      application,
      identity,
      authGateway: makeAuthPool(authGatewayCreds),
      authWorker: makeAuthPool(authWorkerCreds),
      deletionGateway: makeAuthPool(deletionGatewayCreds),
    }),
    proxy,
    aiFeedback,
  });
}

/**
 * Validates and parses all required server environment variables for the
 * standalone China account-deletion worker process without touching PG or CAM.
 */
export function parseChinaDeletionWorkerConfig(
  env: EnvRecord,
): ChinaDeletionWorkerConfig {
  const issues: ChinaRuntimeConfigIssue[] = [];
  const nodeEnv = parseNodeEnv(env, issues);
  validateCommonChinaGuards(env, nodeEnv, issues);

  const pgTarget = parsePgTarget(env, nodeEnv, issues);
  const workerCreds = parsePgRoleCredentials(
    env,
    "MINDTRACE_PG_DELETION_WORKER_USER",
    "MINDTRACE_PG_DELETION_WORKER_PASSWORD",
    issues,
  );

  // If other role usernames happen to be present in the same env, ensure the
  // worker does not share any web-facing database login role.
  if (workerCreds) {
    const workerUserLower = workerCreds.user.toLowerCase();
    const otherRoleKeys = [
      "MINDTRACE_PG_APP_USER",
      "MINDTRACE_PG_IDENTITY_USER",
      "MINDTRACE_PG_AUTH_GATEWAY_USER",
      "MINDTRACE_PG_AUTH_WORKER_USER",
      "MINDTRACE_PG_DELETION_GATEWAY_USER",
    ];
    for (const key of otherRoleKeys) {
      const other = readTrimmed(env, key);
      if (other && other.toLowerCase() === workerUserLower) {
        issues.push({
          field: "MINDTRACE_PG_DELETION_WORKER_USER",
          code: "ROLE_USER_REUSE_FORBIDDEN",
        });
        break;
      }
    }
  }

  const camInput = {
    environmentId:
      readTrimmed(env, "CLOUDBASE_CAM_ENV_ID") ??
      readTrimmed(env, "CLOUDBASE_AUTH_ENV_ID"),
    region:
      readTrimmed(env, "CLOUDBASE_CAM_REGION") ??
      readTrimmed(env, "CLOUDBASE_AUTH_REGION"),
    secretId: readTrimmed(env, "CLOUDBASE_CAM_SECRET_ID"),
    secretKey: readTrimmed(env, "CLOUDBASE_CAM_SECRET_KEY"),
    ...(readTrimmed(env, "CLOUDBASE_CAM_SESSION_TOKEN")
      ? { sessionToken: readTrimmed(env, "CLOUDBASE_CAM_SESSION_TOKEN") }
      : {}),
  };
  const camParsed = cloudBaseCamConfigSchema.safeParse(camInput);
  if (!camParsed.success) {
    issues.push({
      field: "CLOUDBASE_CAM",
      code: "INVALID_CLOUDBASE_CAM_CONFIG",
    });
  }

  const leaseSeconds = parseOptionalBoundedInt(
    env,
    "MINDTRACE_DELETION_LEASE_SECONDS",
    300,
    30,
    900,
    issues,
  );
  const batchLimit = parseOptionalBoundedInt(
    env,
    "MINDTRACE_DELETION_BATCH_LIMIT",
    20,
    1,
    100,
    issues,
  );
  const pollIntervalMs = parseOptionalBoundedInt(
    env,
    "MINDTRACE_DELETION_POLL_INTERVAL_MS",
    10_000,
    1_000,
    300_000,
    issues,
  );
  const jitterRatio = parseOptionalBoundedNumber(
    env,
    "MINDTRACE_DELETION_JITTER_RATIO",
    0.15,
    0,
    0.5,
    issues,
  );
  const camTimeoutMs = parseOptionalBoundedInt(
    env,
    "MINDTRACE_DELETION_CAM_TIMEOUT_MS",
    10_000,
    100,
    15_000,
    issues,
  );

  if (issues.length > 0 || !pgTarget || !workerCreds || !camParsed.success) {
    throw new ChinaRuntimeConfigError(issues);
  }

  return Object.freeze({
    nodeEnv,
    postgres: Object.freeze({
      host: pgTarget.host,
      port: pgTarget.port,
      database: pgTarget.database,
      user: workerCreds.user,
      password: workerCreds.password,
      tls: pgTarget.tls,
    }),
    cam: Object.freeze(camParsed.data),
    worker: Object.freeze({
      leaseSeconds,
      batchLimit,
      pollIntervalMs,
      jitterRatio,
      camTimeoutMs,
    }),
  });
}

/**
 * Non-secret startup diagnostics summary for the China web runtime.
 */
export function summarizeChinaWebRuntimeConfig(config: ChinaWebRuntimeConfig) {
  return Object.freeze({
    nodeEnv: config.nodeEnv,
    origin: config.origin,
    authProvider: config.auth.provider,
    authRegion: config.auth.region,
    authEnvId: config.auth.environmentId,
    pgHost: config.postgres.application.host,
    pgPort: config.postgres.application.port,
    pgDatabase: config.postgres.application.database,
    pgTls: config.postgres.application.tls,
    keyVersion: config.keys.version,
    proxyMode: config.proxy.mode,
    aiFeedbackEnabled: config.aiFeedback.enabled,
    ...(config.aiFeedback.enabled ? { aiModel: config.aiFeedback.model } : {}),
    posthogEnabled: false as const,
  });
}

/**
 * Non-secret startup diagnostics summary for the China deletion worker.
 */
export function summarizeChinaDeletionWorkerConfig(
  config: ChinaDeletionWorkerConfig,
) {
  return Object.freeze({
    nodeEnv: config.nodeEnv,
    pgHost: config.postgres.host,
    pgPort: config.postgres.port,
    pgDatabase: config.postgres.database,
    pgTls: config.postgres.tls,
    camRegion: config.cam.region,
    camEnvId: config.cam.environmentId,
    hasSessionToken: Boolean(config.cam.sessionToken),
    leaseSeconds: config.worker.leaseSeconds,
    batchLimit: config.worker.batchLimit,
    pollIntervalMs: config.worker.pollIntervalMs,
    camTimeoutMs: config.worker.camTimeoutMs,
  });
}
