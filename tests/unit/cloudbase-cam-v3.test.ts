import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CLOUDBASE_CAM_CONTENT_TYPE,
  CLOUDBASE_CAM_ENDPOINT,
  CLOUDBASE_CAM_HOST,
  CLOUDBASE_CAM_SERVICE,
  CLOUDBASE_CAM_SIGNED_HEADERS,
  CLOUDBASE_CAM_VERSION,
  CloudBaseCamDeletionAdapter,
  CloudBaseCamError,
  classifyCamUpstreamError,
  createCloudBaseCamFetchTransport,
  signCloudBaseCamV3Request,
  type CloudBaseCamConfig,
  type CloudBaseCamHttpRequest,
  type CloudBaseCamHttpTransport,
} from "@/server/deletion/cloudbase-cam-v3";

const syntheticConfig: CloudBaseCamConfig = {
  environmentId: "fictional-cn-deletion-env",
  region: "ap-shanghai",
  secretId: "SYNTHETIC_SECRET_ID_DO_NOT_USE",
  secretKey: "SYNTHETIC_SECRET_KEY_DO_NOT_USE",
};

const syntheticStsConfig: CloudBaseCamConfig = {
  ...syntheticConfig,
  sessionToken: "SYNTHETIC_STS_TOKEN_DO_NOT_USE",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function createFixture(
  responses: Response[],
  config: CloudBaseCamConfig = syntheticConfig,
  options: { timeoutMs?: number; nowSeconds?: () => number } = {},
) {
  const queue = [...responses];
  const transport = vi.fn<CloudBaseCamHttpTransport>(async () => {
    const next = queue.shift();
    if (!next) throw new Error("unexpected mock CAM HTTP call");
    return next;
  });
  const adapter = new CloudBaseCamDeletionAdapter(config, transport, {
    nowSeconds: options.nowSeconds ?? (() => 1795651200), // 2026-11-27T00:00:00Z
    timeoutMs: options.timeoutMs ?? 5000,
  });
  return { adapter, transport };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("TC3-HMAC-SHA256 signer (offline)", () => {
  it("computes canonical request, string-to-sign, and signature conforming to Tencent Cloud V3", () => {
    const payload = JSON.stringify({
      EnvId: syntheticConfig.environmentId,
      Uids: ["fictional-sub-001"],
    });
    const timestampSeconds = Math.floor(
      Date.UTC(2026, 10, 26, 23, 59, 59) / 1000,
    );

    const signed = signCloudBaseCamV3Request({
      action: "DeleteUsers",
      payload,
      timestampSeconds,
      region: syntheticConfig.region,
      secretId: syntheticConfig.secretId,
      secretKey: syntheticConfig.secretKey,
    });

    const expectedDate = "2026-11-26";
    const expectedScope = `${expectedDate}/${CLOUDBASE_CAM_SERVICE}/tc3_request`;
    const hashedPayload = createHash("sha256")
      .update(payload, "utf8")
      .digest("hex");
    const expectedCanonicalRequest = [
      "POST",
      "/",
      "",
      `content-type:${CLOUDBASE_CAM_CONTENT_TYPE}\nhost:${CLOUDBASE_CAM_HOST}\nx-tc-action:deleteusers\n`,
      CLOUDBASE_CAM_SIGNED_HEADERS,
      hashedPayload,
    ].join("\n");
    const hashedCanonical = createHash("sha256")
      .update(expectedCanonicalRequest, "utf8")
      .digest("hex");
    const expectedStringToSign = [
      "TC3-HMAC-SHA256",
      String(timestampSeconds),
      expectedScope,
      hashedCanonical,
    ].join("\n");

    const secretDate = createHmac("sha256", `TC3${syntheticConfig.secretKey}`)
      .update(expectedDate, "utf8")
      .digest();
    const secretService = createHmac("sha256", secretDate)
      .update(CLOUDBASE_CAM_SERVICE, "utf8")
      .digest();
    const secretSigning = createHmac("sha256", secretService)
      .update("tc3_request", "utf8")
      .digest();
    const expectedSignature = createHmac("sha256", secretSigning)
      .update(expectedStringToSign, "utf8")
      .digest("hex");

    expect(signed.date).toBe(expectedDate);
    expect(signed.credentialScope).toBe(expectedScope);
    expect(signed.canonicalRequest).toBe(expectedCanonicalRequest);
    expect(signed.stringToSign).toBe(expectedStringToSign);
    expect(signed.signature).toBe(expectedSignature);
    expect(signed.headers).toEqual({
      Authorization: `TC3-HMAC-SHA256 Credential=${syntheticConfig.secretId}/${expectedScope}, SignedHeaders=${CLOUDBASE_CAM_SIGNED_HEADERS}, Signature=${expectedSignature}`,
      "Content-Type": CLOUDBASE_CAM_CONTENT_TYPE,
      Host: CLOUDBASE_CAM_HOST,
      "X-TC-Action": "DeleteUsers",
      "X-TC-Region": syntheticConfig.region,
      "X-TC-Timestamp": String(timestampSeconds),
      "X-TC-Version": CLOUDBASE_CAM_VERSION,
    });
    expect(signed.headers["X-TC-Token"]).toBeUndefined();
  });

  it("uses UTC date across midnight boundaries and attaches X-TC-Token for STS credentials", () => {
    const signed = signCloudBaseCamV3Request({
      action: "DescribeUserList",
      payload: JSON.stringify({ EnvId: syntheticConfig.environmentId }),
      timestampSeconds: Math.floor(Date.UTC(2026, 10, 27, 0, 0, 0) / 1000),
      region: syntheticStsConfig.region,
      secretId: syntheticStsConfig.secretId,
      secretKey: syntheticStsConfig.secretKey,
      sessionToken: syntheticStsConfig.sessionToken,
    });

    expect(signed.date).toBe("2026-11-27");
    expect(signed.headers["X-TC-Token"]).toBe(syntheticStsConfig.sessionToken);
    expect(signed.headers["X-TC-Action"]).toBe("DescribeUserList");
  });

  it("rejects non-allowlisted actions and invalid signing inputs without leaking secrets", () => {
    let caught: unknown;
    try {
      signCloudBaseCamV3Request({
        action: "DestroyEnv" as never,
        payload: "{}",
        timestampSeconds: 1795651200,
        region: syntheticConfig.region,
        secretId: syntheticConfig.secretId,
        secretKey: syntheticConfig.secretKey,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(CloudBaseCamError);
    const err = caught as CloudBaseCamError;
    expect(err.category).toBe("CAM_CONFIG_INVALID");
    expect(err.disposition).toBe("failed");
    const serialized = `${err.message} ${JSON.stringify(err)}`;
    expect(serialized).not.toContain(syntheticConfig.secretId);
    expect(serialized).not.toContain(syntheticConfig.secretKey);
  });
});

describe("CloudBaseCamDeletionAdapter request/response contracts", () => {
  it("sends signed DeleteUsers request with Uids and parses Data.SuccessCount/FailedCount", async () => {
    const { adapter, transport } = createFixture([
      jsonResponse({
        Response: {
          RequestId: "req-del-001",
          Data: {
            SuccessCount: 1,
            FailedCount: 0,
          },
        },
      }),
    ]);

    const result = await adapter.deleteUsers({
      userIds: ["fictional-sub-101"],
    });

    expect(result).toEqual({
      requestId: "req-del-001",
      allSucceeded: true,
      failedCount: 0,
    });
    expect(transport).toHaveBeenCalledTimes(1);
    const req: CloudBaseCamHttpRequest = transport.mock.calls[0][0];
    expect(req.url).toBe(CLOUDBASE_CAM_ENDPOINT);
    expect(req.method).toBe("POST");
    expect(req.headers["X-TC-Action"]).toBe("DeleteUsers");
    expect(req.headers["X-TC-Version"]).toBe(CLOUDBASE_CAM_VERSION);
    expect(req.headers["X-TC-Region"]).toBe(syntheticConfig.region);
    expect(req.headers.Authorization).toMatch(/^TC3-HMAC-SHA256 Credential=/);
    expect(JSON.parse(req.body)).toEqual({
      EnvId: syntheticConfig.environmentId,
      Uids: ["fictional-sub-101"],
    });
  });

  it("surfaces partial failure or count shortfall when DeleteUsers does not delete all requested Uids", async () => {
    const { adapter } = createFixture([
      jsonResponse({
        Response: {
          RequestId: "req-del-partial",
          Data: {
            SuccessCount: 0,
            FailedCount: 1,
          },
        },
      }),
      jsonResponse({
        Response: {
          RequestId: "req-del-shortfall",
          Data: {
            SuccessCount: 0,
            FailedCount: 0,
          },
        },
      }),
    ]);

    const partial = await adapter.deleteUsers({
      userIds: ["fictional-sub-101"],
    });
    expect(partial).toEqual({
      requestId: "req-del-partial",
      allSucceeded: false,
      failedCount: 1,
    });

    const shortfall = await adapter.deleteUsers({
      userIds: ["fictional-sub-101"],
    });
    expect(shortfall).toEqual({
      requestId: "req-del-shortfall",
      allSucceeded: false,
      failedCount: 0,
    });
  });

  it("rejects empty, duplicate, or malformed DeleteUsers inputs before calling transport", async () => {
    const { adapter, transport } = createFixture([]);

    await expect(adapter.deleteUsers({ userIds: [] })).rejects.toMatchObject({
      category: "CAM_INVALID_PARAMETER",
      disposition: "failed",
    });
    await expect(
      adapter.deleteUsers({ userIds: ["dup-1", "dup-1"] }),
    ).rejects.toMatchObject({
      category: "CAM_INVALID_PARAMETER",
      disposition: "failed",
    });
    await expect(
      adapter.deleteUsers({ userIds: ["bad user"] }),
    ).rejects.toMatchObject({
      category: "CAM_INVALID_PARAMETER",
      disposition: "failed",
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it("verifies deleted vs existing user via DescribeUserList (UidList) and strips all PII fields", async () => {
    const { adapter, transport } = createFixture([
      jsonResponse({
        Response: {
          RequestId: "req-desc-gone",
          Data: {
            Total: 0,
            UserList: [],
          },
        },
      }),
      jsonResponse({
        Response: {
          RequestId: "req-desc-present",
          Data: {
            Total: 1,
            UserList: [
              {
                Uid: "fictional-sub-202",
                AvatarUrl: "https://example.invalid/avatar.png",
                Description: "Synthetic description",
                Email: "fictional-pii@example.invalid",
                MainOrg: "synthetic-org",
                Name: "synthetic-name",
                NickName: "SensitiveNickname",
                Phone: "+8613800000000",
                SubOrgList: ["synthetic-sub-org"],
                Type: "internalUser",
                UserStatus: "ACTIVE",
              },
            ],
          },
        },
      }),
      jsonResponse({
        Response: {
          RequestId: "req-desc-other",
          Data: {
            Total: 1,
            UserList: [{ UserId: "fictional-sub-other" }],
          },
        },
      }),
    ]);

    const gone = await adapter.describeUserExists({
      userId: "fictional-sub-202",
    });
    expect(gone).toEqual({
      requestId: "req-desc-gone",
      exists: false,
      matchedCount: 0,
      total: 0,
    });

    const present = await adapter.describeUserExists({
      userId: "fictional-sub-202",
    });
    expect(present).toEqual({
      requestId: "req-desc-present",
      exists: true,
      matchedCount: 1,
      total: 1,
    });
    expect(JSON.stringify(present)).not.toContain("fictional-pii");
    expect(JSON.stringify(present)).not.toContain("13800000000");
    expect(JSON.stringify(present)).not.toContain("SensitiveNickname");
    expect(JSON.stringify(present)).not.toContain("synthetic-org");
    expect(JSON.stringify(present)).not.toContain("synthetic-name");
    expect(JSON.stringify(present)).not.toContain("avatar.png");

    const unmatched = await adapter.describeUserExists({
      userId: "fictional-sub-202",
    });
    expect(unmatched).toEqual({
      requestId: "req-desc-other",
      exists: false,
      matchedCount: 0,
      total: 1,
    });

    const firstReq = transport.mock.calls[0][0];
    expect(firstReq.headers["X-TC-Action"]).toBe("DescribeUserList");
    expect(JSON.parse(firstReq.body)).toEqual({
      EnvId: syntheticConfig.environmentId,
      UidList: ["fictional-sub-202"],
      PageNo: 1,
      PageSize: 20,
    });
  });

  it("rejects unexpected extra top-level keys in Response (strict schema)", async () => {
    const { adapter } = createFixture([
      jsonResponse({
        Response: {
          RequestId: "req-extra",
          Data: { SuccessCount: 1, FailedCount: 0 },
          UnexpectedField: true,
        },
      }),
    ]);

    await expect(
      adapter.deleteUsers({ userIds: ["fictional-sub-301"] }),
    ).rejects.toMatchObject({
      category: "CAM_RESPONSE_INVALID",
      disposition: "reconciliation_required",
    });
  });
});

describe("Fail-closed error classification and zero-leakage guarantees", () => {
  it("routes DeleteUsers timeout, 5xx, network failure, and redirects to reconciliation_required", async () => {
    vi.useFakeTimers();
    const hangingTransport = vi.fn<CloudBaseCamHttpTransport>(
      (req) =>
        new Promise<Response>((_, reject) => {
          req.signal.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    const timeoutAdapter = new CloudBaseCamDeletionAdapter(
      syntheticConfig,
      hangingTransport,
      { timeoutMs: 250, nowSeconds: () => 1795651200 },
    );

    const pending = timeoutAdapter.deleteUsers({
      userIds: ["fictional-sub-401"],
    });
    const assertion = expect(pending).rejects.toMatchObject({
      category: "CAM_UPSTREAM_TIMEOUT",
      disposition: "reconciliation_required",
    });
    await vi.advanceTimersByTimeAsync(300);
    await assertion;
    vi.useRealTimers();

    const { adapter: fiveXxAdapter } = createFixture([
      jsonResponse({ Response: { RequestId: "req-502" } }, 502),
    ]);
    await expect(
      fiveXxAdapter.deleteUsers({ userIds: ["fictional-sub-402"] }),
    ).rejects.toMatchObject({
      category: "CAM_UPSTREAM_5XX",
      disposition: "reconciliation_required",
    });

    const netAdapter = new CloudBaseCamDeletionAdapter(
      syntheticConfig,
      vi.fn(async () => {
        throw new Error(
          `ECONNRESET secret=${syntheticConfig.secretKey} sub=fictional-sub-403`,
        );
      }),
      { nowSeconds: () => 1795651200 },
    );
    let netError: unknown;
    try {
      await netAdapter.deleteUsers({ userIds: ["fictional-sub-403"] });
    } catch (error) {
      netError = error;
    }
    expect(netError).toMatchObject({
      category: "CAM_NETWORK_ERROR",
      disposition: "reconciliation_required",
    });
    expect(String(netError)).not.toContain(syntheticConfig.secretKey);
    expect(String(netError)).not.toContain("fictional-sub-403");

    const { adapter: redirectAdapter } = createFixture([
      new Response(null, { status: 302 }),
    ]);
    await expect(
      redirectAdapter.deleteUsers({ userIds: ["fictional-sub-404"] }),
    ).rejects.toMatchObject({
      category: "CAM_RESPONSE_INVALID",
      disposition: "reconciliation_required",
    });
  });

  it("classifies CAM Error.Code into fixed categories and never leaks raw upstream Error.Message", async () => {
    const { adapter } = createFixture([
      jsonResponse({
        Response: {
          RequestId: "req-rate",
          Error: {
            Code: "RequestLimitExceeded",
            Message: "Raw upstream rate limit detail with synthetic-sub",
          },
        },
      }),
      jsonResponse({
        Response: {
          RequestId: "req-auth",
          Error: {
            Code: "AuthFailure.SignatureFailure",
            Message: `Bad sig for ${syntheticConfig.secretId}`,
          },
        },
      }),
      jsonResponse({
        Response: {
          RequestId: "req-param",
          Error: {
            Code: "ResourceNotFound.EnvNotFound",
            Message: "Env not found",
          },
        },
      }),
      jsonResponse({
        Response: {
          RequestId: "req-internal",
          Error: {
            Code: "InternalError",
            Message: "Internal stack trace",
          },
        },
      }),
    ]);

    await expect(
      adapter.deleteUsers({ userIds: ["fictional-sub-501"] }),
    ).rejects.toMatchObject({
      category: "CAM_RATE_LIMITED",
      disposition: "retry_wait",
      requestId: "req-rate",
    });

    let authErr: unknown;
    try {
      await adapter.deleteUsers({ userIds: ["fictional-sub-502"] });
    } catch (error) {
      authErr = error;
    }
    expect(authErr).toBeInstanceOf(CloudBaseCamError);
    expect(authErr).toMatchObject({
      category: "CAM_AUTH_OR_PERMISSION",
      disposition: "failed",
      requestId: "req-auth",
    });
    const serialized = `${(authErr as Error).message} ${JSON.stringify(authErr)}`;
    expect(serialized).not.toContain(syntheticConfig.secretId);
    expect(serialized).not.toContain("Bad sig");

    await expect(
      adapter.deleteUsers({ userIds: ["fictional-sub-503"] }),
    ).rejects.toMatchObject({
      category: "CAM_INVALID_PARAMETER",
      disposition: "failed",
      requestId: "req-param",
    });

    await expect(
      adapter.deleteUsers({ userIds: ["fictional-sub-504"] }),
    ).rejects.toMatchObject({
      category: "CAM_UPSTREAM_5XX",
      disposition: "reconciliation_required",
      requestId: "req-internal",
    });
  });

  it("allows retry_wait for read-only DescribeUserList transient errors and classifies UnknownParameter/MissingParameter as failed", () => {
    expect(
      classifyCamUpstreamError("DescribeUserList", "InternalError", "req-r1"),
    ).toMatchObject({
      category: "CAM_UPSTREAM_5XX",
      disposition: "retry_wait",
      requestId: "req-r1",
    });
    expect(
      classifyCamUpstreamError(
        "DescribeUserList",
        "UnauthorizedOperation",
        "req-r2",
      ),
    ).toMatchObject({
      category: "CAM_AUTH_OR_PERMISSION",
      disposition: "failed",
      requestId: "req-r2",
    });
    expect(
      classifyCamUpstreamError(
        "DescribeUserList",
        "UnknownParameter",
        "req-r3",
      ),
    ).toMatchObject({
      category: "CAM_INVALID_PARAMETER",
      disposition: "failed",
      requestId: "req-r3",
    });
    expect(
      classifyCamUpstreamError("DeleteUsers", "MissingParameter", "req-r4"),
    ).toMatchObject({
      category: "CAM_INVALID_PARAMETER",
      disposition: "failed",
      requestId: "req-r4",
    });
  });

  it("rejects non-JSON or oversized responses", async () => {
    const { adapter } = createFixture([
      new Response("<html>error</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
      new Response(JSON.stringify({ pad: "x".repeat(70000) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ]);

    await expect(
      adapter.deleteUsers({ userIds: ["fictional-sub-601"] }),
    ).rejects.toMatchObject({
      category: "CAM_RESPONSE_INVALID",
      disposition: "reconciliation_required",
    });
    await expect(
      adapter.describeUserExists({ userId: "fictional-sub-601" }),
    ).rejects.toMatchObject({
      category: "CAM_RESPONSE_INVALID",
      disposition: "retry_wait",
    });
  });
});

describe("Physical isolation and safe fetch transport defaults", () => {
  it("enforces server-only, no default global fetch, and strict fetch options", async () => {
    const camSource = readFileSync(
      "src/server/deletion/cloudbase-cam-v3.ts",
      "utf8",
    );
    const authSource = readFileSync(
      "src/server/auth/providers/cloudbase-http.ts",
      "utf8",
    );

    expect(camSource.startsWith('import "server-only";')).toBe(true);
    expect(camSource).not.toContain("globalThis.fetch(");
    expect(authSource).not.toContain("cloudbase-cam-v3");
    expect(authSource).not.toContain("tcb.tencentcloudapi.com");

    const mockFetch = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse({ Response: { RequestId: "req-fetch-opt" } }),
    );
    const transport = createCloudBaseCamFetchTransport(mockFetch);
    const controller = new AbortController();
    await transport({
      url: CLOUDBASE_CAM_ENDPOINT,
      method: "POST",
      headers: { "Content-Type": CLOUDBASE_CAM_CONTENT_TYPE },
      body: "{}",
      signal: controller.signal,
    });

    expect(mockFetch).toHaveBeenCalledWith(CLOUDBASE_CAM_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": CLOUDBASE_CAM_CONTENT_TYPE },
      body: "{}",
      signal: controller.signal,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
  });
});
