import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export default {};",
      };
    }
    const base = specifier.startsWith("@/")
      ? path.join(root, "src", specifier.slice(2))
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:")
        ? path.resolve(
            path.dirname(fileURLToPath(context.parentURL)),
            specifier,
          )
        : undefined;
    if (base && base.startsWith(root + path.sep)) {
      const resolved = [base, `${base}.ts`, path.join(base, "index.ts")].find(
        (candidate) =>
          existsSync(candidate) && path.extname(candidate) === ".ts",
      );
      if (resolved) {
        return { shortCircuit: true, url: pathToFileURL(resolved).href };
      }
    }
    return nextResolve(specifier, context);
  },
});

const camModule = (await import(
  pathToFileURL(path.join(root, "src/server/deletion/cloudbase-cam-v3.ts")).href
)) as typeof import("../src/server/deletion/cloudbase-cam-v3");

interface ProbeCallSummary {
  readonly action: "DescribeUserList" | "DeleteUsers";
  readonly httpStatus: number;
  readonly elapsedMs: number;
  readonly requestId: string | null;
  readonly responseKeys: readonly string[];
  readonly dataKeys: readonly string[];
  readonly errorCode: string | null;
  readonly strictSchemaAccepted: boolean;
  readonly describe?: {
    readonly total: number | null;
    readonly listKey: string | null;
    readonly listLength: number;
    readonly userItemKeys: readonly string[];
    readonly exactUidMatched: boolean;
    readonly matchedField: "Uid" | "UserId" | "none";
  };
  readonly delete?: {
    readonly successCount: number | null;
    readonly failedCount: number | null;
    readonly failListKey: string | null;
    readonly failListLength: number;
    readonly failItemKeys: readonly string[];
  };
}

interface ProbeEvidence {
  readonly runId: string;
  readonly mode: "offline" | "live";
  readonly region: string;
  readonly externalRequests: number;
  readonly probes: {
    readonly preDeleteDescribe: ProbeCallSummary;
    readonly firstDelete: ProbeCallSummary;
    readonly postDeleteReconciliation: ReadonlyArray<{
      readonly attempt: number;
      readonly sinceDeleteMs: number;
      readonly summary: ProbeCallSummary;
    }>;
    readonly repeatDelete: ProbeCallSummary;
  };
}

type RawTransport = (
  url: string,
  init: {
    readonly method: "POST";
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly signal: AbortSignal;
  },
) => Promise<{ readonly status: number; readonly json: unknown }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeRequestId(value: unknown): string | null {
  const parsed = camModule.cloudBaseCamRequestIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function safeErrorCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^[A-Za-z0-9._-]{1,128}$/.test(value) ? value : "UNSAFE_CODE_REDACTED";
}

function summarizeResponse(
  action: "DescribeUserList" | "DeleteUsers",
  httpStatus: number,
  elapsedMs: number,
  rawJson: unknown,
  targetUid: string,
): ProbeCallSummary {
  const resp =
    isRecord(rawJson) && isRecord(rawJson.Response) ? rawJson.Response : {};
  const responseKeys = Object.keys(resp).sort();
  const dataObj = isRecord(resp.Data) ? resp.Data : undefined;
  const dataKeys = dataObj ? Object.keys(dataObj).sort() : [];
  const container = dataObj ?? resp;
  const errorObj = isRecord(resp.Error) ? resp.Error : undefined;
  const errorCode = errorObj ? safeErrorCode(errorObj.Code) : null;
  const requestId = safeRequestId(resp.RequestId);

  if (action === "DescribeUserList") {
    const strictSchemaAccepted =
      camModule.describeUserListResponseSchema.safeParse(rawJson).success;
    const total =
      typeof container.Total === "number"
        ? container.Total
        : typeof container.TotalCount === "number"
          ? container.TotalCount
          : null;
    const listKey = Array.isArray(container.UserList)
      ? "UserList"
      : Array.isArray(container.Users)
        ? "Users"
        : Array.isArray(resp.Data)
          ? "Data"
          : null;
    const items =
      listKey === "Data"
        ? (resp.Data as unknown[])
        : listKey
          ? (container[listKey] as unknown[])
          : [];
    const keySet = new Set<string>();
    let matchedField: "Uid" | "UserId" | "none" = "none";
    for (const item of items) {
      if (!isRecord(item)) continue;
      for (const key of Object.keys(item)) keySet.add(key);
      if (item.Uid === targetUid) matchedField = "Uid";
      else if (item.UserId === targetUid) matchedField = "UserId";
    }
    return {
      action,
      httpStatus,
      elapsedMs,
      requestId,
      responseKeys,
      dataKeys,
      errorCode,
      strictSchemaAccepted,
      describe: {
        total,
        listKey,
        listLength: items.length,
        userItemKeys: Array.from(keySet).sort(),
        exactUidMatched: matchedField !== "none",
        matchedField,
      },
    };
  }

  const strictSchemaAccepted =
    camModule.deleteUsersResponseSchema.safeParse(rawJson).success;
  const successCount =
    typeof container.SuccessCount === "number" ? container.SuccessCount : null;
  const failedCount =
    typeof container.FailedCount === "number" ? container.FailedCount : null;
  const failListKey = Array.isArray(container.FailList)
    ? "FailList"
    : Array.isArray(container.FailedUsers)
      ? "FailedUsers"
      : null;
  const failItems = failListKey ? (container[failListKey] as unknown[]) : [];
  const failKeys = new Set<string>();
  for (const item of failItems) {
    if (!isRecord(item)) continue;
    for (const key of Object.keys(item)) failKeys.add(key);
  }
  return {
    action,
    httpStatus,
    elapsedMs,
    requestId,
    responseKeys,
    dataKeys,
    errorCode,
    strictSchemaAccepted,
    delete: {
      successCount,
      failedCount,
      failListKey,
      failListLength: failItems.length,
      failItemKeys: Array.from(failKeys).sort(),
    },
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function runProbe(params: {
  readonly mode: "offline" | "live";
  readonly envId: string;
  readonly region: string;
  readonly secretId: string;
  readonly secretKey: string;
  readonly sessionToken?: string;
  readonly targetUid: string;
  readonly transport: RawTransport;
  readonly pollDelaysMs: readonly number[];
}): Promise<ProbeEvidence> {
  const runId = randomUUID().replaceAll("-", "");
  let externalRequests = 0;

  const callCam = async (
    action: "DescribeUserList" | "DeleteUsers",
    bodyObject: Record<string, unknown>,
  ): Promise<ProbeCallSummary> => {
    const payload = JSON.stringify(bodyObject);
    const signed = camModule.signCloudBaseCamV3Request({
      action,
      payload,
      timestampSeconds: Math.floor(Date.now() / 1000),
      region: params.region,
      secretId: params.secretId,
      secretKey: params.secretKey,
      sessionToken: params.sessionToken,
    });
    const startedAt = Date.now();
    externalRequests += 1;
    const response = await params.transport(camModule.CLOUDBASE_CAM_ENDPOINT, {
      method: "POST",
      headers: {
        Accept: "application/json",
        ...signed.headers,
      },
      body: payload,
      signal: AbortSignal.timeout(10_000),
    });
    const elapsedMs = Date.now() - startedAt;
    return summarizeResponse(
      action,
      response.status,
      elapsedMs,
      response.json,
      params.targetUid,
    );
  };

  // Probe 1: sub/Uid mapping + DescribeUserList real structure before deletion
  const preDeleteDescribe = await callCam("DescribeUserList", {
    EnvId: params.envId,
    UidList: [params.targetUid],
    PageNo: 1,
    PageSize: 20,
  });

  // Probe 2: First DeleteUsers for the single fictional test user
  const deleteStartedMs = Date.now();
  const firstDelete = await callCam("DeleteUsers", {
    EnvId: params.envId,
    Uids: [params.targetUid],
  });

  // Probe 3: Post-delete DescribeUserList reconciliation delay checks
  const postDeleteReconciliation: Array<{
    readonly attempt: number;
    readonly sinceDeleteMs: number;
    readonly summary: ProbeCallSummary;
  }> = [];
  for (let i = 0; i < params.pollDelaysMs.length; i += 1) {
    const waitMs = params.pollDelaysMs[i];
    if (waitMs > 0) await sleep(waitMs);
    const summary = await callCam("DescribeUserList", {
      EnvId: params.envId,
      UidList: [params.targetUid],
      PageNo: 1,
      PageSize: 20,
    });
    postDeleteReconciliation.push({
      attempt: i + 1,
      sinceDeleteMs: Date.now() - deleteStartedMs,
      summary,
    });
    if (
      summary.errorCode === null &&
      summary.describe?.exactUidMatched === false
    ) {
      break;
    }
  }

  // Probe 4: Repeat DeleteUsers on the already-deleted Uid to observe idempotency
  const repeatDelete = await callCam("DeleteUsers", {
    EnvId: params.envId,
    Uids: [params.targetUid],
  });

  return {
    runId,
    mode: params.mode,
    region: params.region,
    externalRequests: params.mode === "offline" ? 0 : externalRequests,
    probes: {
      preDeleteDescribe,
      firstDelete,
      postDeleteReconciliation,
      repeatDelete,
    },
  };
}

const liveTransport: RawTransport = async (url, init) => {
  const response = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  const text = await response.text();
  if (text.length > 65536) {
    throw new Error("PROBE_RESPONSE_TOO_LARGE");
  }
  let json: unknown = {};
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    json = { parseError: true };
  }
  return { status: response.status, json };
};

function createOfflineMockTransport(targetUid: string): RawTransport {
  let deleted = false;
  return async (_url, init) => {
    const action = init.headers["X-TC-Action"];
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (action === "DescribeUserList") {
      if (!Array.isArray(body.UidList) || body.UidList[0] !== targetUid) {
        return {
          status: 200,
          json: {
            Response: {
              RequestId: "offline-desc-unknown-param",
              Error: {
                Code: "UnknownParameter",
                Message: "Expected UidList array",
              },
            },
          },
        };
      }
      return {
        status: 200,
        json: {
          Response: {
            RequestId: deleted ? "offline-desc-after" : "offline-desc-before",
            Data: {
              Total: deleted ? 0 : 1,
              UserList: deleted
                ? []
                : [
                    {
                      Uid: targetUid,
                      Email: "redacted-in-probe@example.invalid",
                    },
                  ],
            },
          },
        },
      };
    }
    if (action === "DeleteUsers") {
      if (!Array.isArray(body.Uids) || body.Uids[0] !== targetUid) {
        return {
          status: 200,
          json: {
            Response: {
              RequestId: "offline-del-missing-param",
              Error: {
                Code: "MissingParameter",
                Message: "Expected Uids array",
              },
            },
          },
        };
      }
      if (!deleted) {
        deleted = true;
        return {
          status: 200,
          json: {
            Response: {
              RequestId: "offline-del-1",
              Data: { SuccessCount: 1, FailedCount: 0 },
            },
          },
        };
      }
      return {
        status: 200,
        json: {
          Response: {
            RequestId: "offline-del-repeat",
            Data: { SuccessCount: 0, FailedCount: 1 },
          },
        },
      };
    }
    throw new Error("UNEXPECTED_OFFLINE_ACTION");
  };
}

function readRequiredEnv(name: string): string {
  const value = process.env[name]?.trim() ?? "";
  if (!value) {
    throw new Error(`MISSING_REQUIRED_ENV:${name}`);
  }
  return value;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const isLive = args.has("--live");

  if (!isLive) {
    const targetUid = "fictional-offline-uid-001";
    const evidence = await runProbe({
      mode: "offline",
      envId: "fictional-cn-offline-env",
      region: "ap-shanghai",
      secretId: "SYNTHETIC_OFFLINE_SECRET_ID",
      secretKey: "SYNTHETIC_OFFLINE_SECRET_KEY",
      targetUid,
      transport: createOfflineMockTransport(targetUid),
      pollDelaysMs: [0],
    });
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    return;
  }

  if (process.env.CLOUDBASE_CAM_TEST_AUTHORIZED !== "1") {
    throw new Error("CLOUDBASE_CAM_TEST_AUTHORIZATION_REQUIRED");
  }

  const envId = readRequiredEnv("CLOUDBASE_CAM_TEST_ENV_ID");
  const region = readRequiredEnv("CLOUDBASE_CAM_TEST_REGION");
  const secretId = readRequiredEnv("CLOUDBASE_CAM_TEST_SECRET_ID");
  const secretKey = readRequiredEnv("CLOUDBASE_CAM_TEST_SECRET_KEY");
  const sessionToken =
    process.env.CLOUDBASE_CAM_TEST_SESSION_TOKEN?.trim() || undefined;
  const targetUid = readRequiredEnv("CLOUDBASE_CAM_TEST_TARGET_UID");

  const evidence = await runProbe({
    mode: "live",
    envId,
    region,
    secretId,
    secretKey,
    sessionToken,
    targetUid,
    transport: liveTransport,
    pollDelaysMs: [0, 1000, 3000, 5000],
  });

  const evidenceDir = path.join(
    root,
    ".tmp",
    `cloudbase-cam-probe-${evidence.runId}`,
  );
  mkdirSync(evidenceDir, { recursive: true });
  const resultPath = path.join(evidenceDir, "result.json");
  writeFileSync(resultPath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");

  process.stdout.write(`Evidence: ${resultPath}\n`);
  process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
}

await main();
