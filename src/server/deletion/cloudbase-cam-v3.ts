import "server-only";
import { createHash, createHmac } from "node:crypto";
import { z } from "zod";

export const CLOUDBASE_CAM_HOST = "tcb.tencentcloudapi.com" as const;
export const CLOUDBASE_CAM_ENDPOINT = `https://${CLOUDBASE_CAM_HOST}/` as const;
export const CLOUDBASE_CAM_SERVICE = "tcb" as const;
export const CLOUDBASE_CAM_VERSION = "2018-06-08" as const;
export const CLOUDBASE_CAM_CONTENT_TYPE =
  "application/json; charset=utf-8" as const;
export const CLOUDBASE_CAM_SIGNED_HEADERS =
  "content-type;host;x-tc-action" as const;

const MAX_RESPONSE_BYTES = 65536;

export const cloudBaseCamActionSchema = z.enum([
  "DeleteUsers",
  "DescribeUserList",
]);
export type CloudBaseCamAction = z.infer<typeof cloudBaseCamActionSchema>;

export const cloudBaseUserIdSchema = z.string().min(1).max(512).regex(/^\S+$/);

export const cloudBaseCamRequestIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const cloudBaseCamConfigSchema = z
  .object({
    environmentId: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-z0-9][a-z0-9-]{0,127}$/),
    region: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z]{2}-[a-z0-9-]{2,60}$/),
    secretId: z.string().min(1).max(256).regex(/^\S+$/),
    secretKey: z.string().min(1).max(256).regex(/^\S+$/),
    sessionToken: z.string().min(1).max(4096).regex(/^\S+$/).optional(),
  })
  .strict();
export type CloudBaseCamConfig = z.infer<typeof cloudBaseCamConfigSchema>;

export const deleteUsersInputSchema = z
  .object({
    userIds: z
      .array(cloudBaseUserIdSchema)
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
export type DeleteUsersInput = z.infer<typeof deleteUsersInputSchema>;

export const describeUserListInputSchema = z
  .object({
    userId: cloudBaseUserIdSchema,
    pageNo: z.number().int().min(1).max(1000).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type DescribeUserListInput = z.infer<typeof describeUserListInputSchema>;

const camErrorObjectSchema = z
  .object({
    Code: z.string().min(1).max(128),
    Message: z.string().max(2048).optional(),
  })
  .strict();

export const camErrorEnvelopeSchema = z
  .object({
    Response: z
      .object({
        RequestId: cloudBaseCamRequestIdSchema.optional(),
        Error: camErrorObjectSchema,
      })
      .strict(),
  })
  .strict();

const deleteUsersDataSchema = z
  .object({
    SuccessCount: z.number().int().min(0).max(100),
    FailedCount: z.number().int().min(0).max(100),
  })
  .strict();

export const deleteUsersResponseSchema = z
  .object({
    Response: z
      .object({
        RequestId: cloudBaseCamRequestIdSchema,
        Data: deleteUsersDataSchema,
      })
      .strict(),
  })
  .strict();

const describeUserItemSchema = z
  .object({
    Uid: cloudBaseUserIdSchema.optional(),
    UserId: cloudBaseUserIdSchema.optional(),
  })
  .passthrough()
  .refine((item) => item.Uid !== undefined || item.UserId !== undefined)
  .transform((item) => ({
    uid: item.Uid ?? item.UserId!,
  }));

const describeUserListDataSchema = z
  .object({
    Total: z.number().int().min(0).max(1_000_000),
    UserList: z.array(describeUserItemSchema).max(100),
  })
  .strict();

export const describeUserListResponseSchema = z
  .object({
    Response: z
      .object({
        RequestId: cloudBaseCamRequestIdSchema,
        Data: describeUserListDataSchema,
      })
      .strict(),
  })
  .strict();

export const cloudBaseDeletionErrorCategorySchema = z.enum([
  "CAM_CONFIG_INVALID",
  "CAM_AUTH_OR_PERMISSION",
  "CAM_INVALID_PARAMETER",
  "CAM_RATE_LIMITED",
  "CAM_UPSTREAM_TIMEOUT",
  "CAM_UPSTREAM_5XX",
  "CAM_NETWORK_ERROR",
  "CAM_RESPONSE_INVALID",
  "CAM_UPSTREAM_ERROR_UNKNOWN",
]);
export type CloudBaseDeletionErrorCategory = z.infer<
  typeof cloudBaseDeletionErrorCategorySchema
>;

export type CloudBaseDeletionDisposition =
  | "retry_wait"
  | "reconciliation_required"
  | "failed";

export class CloudBaseCamError extends Error {
  readonly category: CloudBaseDeletionErrorCategory;
  readonly disposition: CloudBaseDeletionDisposition;
  readonly requestId?: string;

  constructor(
    category: CloudBaseDeletionErrorCategory,
    disposition: CloudBaseDeletionDisposition,
    requestId?: string,
  ) {
    super(`CLOUDBASE_CAM_ERROR:${category}`);
    this.name = "CloudBaseCamError";
    this.category = category;
    this.disposition = disposition;
    const parsedRequestId = cloudBaseCamRequestIdSchema.safeParse(requestId);
    if (parsedRequestId.success) {
      this.requestId = parsedRequestId.data;
    }
  }

  toJSON(): {
    readonly name: "CloudBaseCamError";
    readonly category: CloudBaseDeletionErrorCategory;
    readonly disposition: CloudBaseDeletionDisposition;
    readonly requestId?: string;
  } {
    return {
      name: "CloudBaseCamError",
      category: this.category,
      disposition: this.disposition,
      ...(this.requestId ? { requestId: this.requestId } : {}),
    };
  }
}

export interface CloudBaseCamHttpRequest {
  readonly url: string;
  readonly method: "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
}

export type CloudBaseCamHttpTransport = (
  request: CloudBaseCamHttpRequest,
) => Promise<Response>;

export interface CloudBaseCamOperationOptions {
  readonly signal?: AbortSignal;
}

export interface CloudBaseCamAdapterOptions {
  readonly timeoutMs?: number;
  readonly nowSeconds?: () => number;
}

export interface CloudBaseCamSignInput {
  readonly action: CloudBaseCamAction;
  readonly payload: string;
  readonly timestampSeconds: number;
  readonly region: string;
  readonly secretId: string;
  readonly secretKey: string;
  readonly sessionToken?: string;
  readonly host?: string;
  readonly service?: string;
  readonly version?: string;
}

export interface CloudBaseCamSignedHeaders {
  readonly Authorization: string;
  readonly "Content-Type": typeof CLOUDBASE_CAM_CONTENT_TYPE;
  readonly Host: string;
  readonly "X-TC-Action": CloudBaseCamAction;
  readonly "X-TC-Region": string;
  readonly "X-TC-Timestamp": string;
  readonly "X-TC-Version": string;
  readonly "X-TC-Token"?: string;
}

export interface CloudBaseDeleteUsersResult {
  readonly requestId: string;
  readonly allSucceeded: boolean;
  readonly failedCount: number;
}

export interface CloudBaseUserVerificationResult {
  readonly requestId: string;
  readonly exists: boolean;
  readonly matchedCount: number;
  readonly total: number;
}

const unixSecondsSchema = z.number().int().min(0).max(253402300799);
const timeoutMsSchema = z.number().int().min(100).max(15000);
const camHostSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(/^[a-z0-9.-]+$/);
const camServiceSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9-]+$/);
const camVersionSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmacSha256(key: string | Buffer, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

function utcDateFromSeconds(timestampSeconds: number): string {
  return new Date(timestampSeconds * 1000).toISOString().slice(0, 10);
}

export function signCloudBaseCamV3Request(input: CloudBaseCamSignInput): {
  readonly headers: CloudBaseCamSignedHeaders;
  readonly date: string;
  readonly credentialScope: string;
  readonly canonicalRequest: string;
  readonly stringToSign: string;
  readonly signature: string;
} {
  const action = cloudBaseCamActionSchema.safeParse(input.action);
  const timestamp = unixSecondsSchema.safeParse(input.timestampSeconds);
  const region = cloudBaseCamConfigSchema.shape.region.safeParse(input.region);
  const secretId = cloudBaseCamConfigSchema.shape.secretId.safeParse(
    input.secretId,
  );
  const secretKey = cloudBaseCamConfigSchema.shape.secretKey.safeParse(
    input.secretKey,
  );
  const sessionToken =
    input.sessionToken === undefined
      ? { success: true as const, data: undefined }
      : cloudBaseCamConfigSchema.shape.sessionToken.safeParse(
          input.sessionToken,
        );
  const host = camHostSchema.safeParse(input.host ?? CLOUDBASE_CAM_HOST);
  const service = camServiceSchema.safeParse(
    input.service ?? CLOUDBASE_CAM_SERVICE,
  );
  const version = camVersionSchema.safeParse(
    input.version ?? CLOUDBASE_CAM_VERSION,
  );

  if (
    !action.success ||
    !timestamp.success ||
    !region.success ||
    !secretId.success ||
    !secretKey.success ||
    !sessionToken.success ||
    !host.success ||
    !service.success ||
    !version.success ||
    typeof input.payload !== "string"
  ) {
    throw new CloudBaseCamError("CAM_CONFIG_INVALID", "failed");
  }

  const date = utcDateFromSeconds(timestamp.data);
  const credentialScope = `${date}/${service.data}/tc3_request`;
  const canonicalHeaders =
    `content-type:${CLOUDBASE_CAM_CONTENT_TYPE}\n` +
    `host:${host.data}\n` +
    `x-tc-action:${action.data.toLowerCase()}\n`;
  const hashedPayload = sha256Hex(input.payload);
  const canonicalRequest = [
    "POST",
    "/",
    "",
    canonicalHeaders,
    CLOUDBASE_CAM_SIGNED_HEADERS,
    hashedPayload,
  ].join("\n");
  const stringToSign = [
    "TC3-HMAC-SHA256",
    String(timestamp.data),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const secretDate = hmacSha256(`TC3${secretKey.data}`, date);
  const secretService = hmacSha256(secretDate, service.data);
  const secretSigning = hmacSha256(secretService, "tc3_request");
  const signature = createHmac("sha256", secretSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  const authorization =
    `TC3-HMAC-SHA256 Credential=${secretId.data}/${credentialScope}, ` +
    `SignedHeaders=${CLOUDBASE_CAM_SIGNED_HEADERS}, ` +
    `Signature=${signature}`;

  const headers: CloudBaseCamSignedHeaders = {
    Authorization: authorization,
    "Content-Type": CLOUDBASE_CAM_CONTENT_TYPE,
    Host: host.data,
    "X-TC-Action": action.data,
    "X-TC-Region": region.data,
    "X-TC-Timestamp": String(timestamp.data),
    "X-TC-Version": version.data,
    ...(sessionToken.data ? { "X-TC-Token": sessionToken.data } : {}),
  };

  return {
    headers,
    date,
    credentialScope,
    canonicalRequest,
    stringToSign,
    signature,
  };
}

export function classifyCamUpstreamError(
  action: CloudBaseCamAction,
  errorCode: string,
  requestId?: string,
): CloudBaseCamError {
  if (
    errorCode === "RequestLimitExceeded" ||
    errorCode.startsWith("RequestLimitExceeded.")
  ) {
    return new CloudBaseCamError("CAM_RATE_LIMITED", "retry_wait", requestId);
  }
  if (
    errorCode === "UnauthorizedOperation" ||
    errorCode.startsWith("UnauthorizedOperation.") ||
    errorCode === "AuthFailure" ||
    errorCode.startsWith("AuthFailure.")
  ) {
    return new CloudBaseCamError("CAM_AUTH_OR_PERMISSION", "failed", requestId);
  }
  if (
    errorCode === "InvalidParameter" ||
    errorCode.startsWith("InvalidParameter.") ||
    errorCode === "InvalidParameterValue" ||
    errorCode.startsWith("InvalidParameterValue.") ||
    errorCode === "MissingParameter" ||
    errorCode.startsWith("MissingParameter.") ||
    errorCode === "UnknownParameter" ||
    errorCode.startsWith("UnknownParameter.") ||
    errorCode === "ResourceNotFound.EnvNotFound" ||
    errorCode === "InvalidAction"
  ) {
    return new CloudBaseCamError("CAM_INVALID_PARAMETER", "failed", requestId);
  }
  if (
    errorCode === "InternalError" ||
    errorCode.startsWith("InternalError.") ||
    errorCode === "ServiceUnavailable"
  ) {
    return new CloudBaseCamError(
      "CAM_UPSTREAM_5XX",
      action === "DeleteUsers" ? "reconciliation_required" : "retry_wait",
      requestId,
    );
  }
  return new CloudBaseCamError(
    "CAM_UPSTREAM_ERROR_UNKNOWN",
    "reconciliation_required",
    requestId,
  );
}

// No default global fetch: caller must inject a trusted transport explicitly.
export function createCloudBaseCamFetchTransport(
  fetcher: typeof globalThis.fetch,
): CloudBaseCamHttpTransport {
  return (request) =>
    fetcher(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: request.signal,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
}

async function readBoundedJson(
  response: Response,
  signal: AbortSignal,
  action: CloudBaseCamAction,
): Promise<unknown> {
  const unknownDisposition: CloudBaseDeletionDisposition =
    action === "DeleteUsers" ? "reconciliation_required" : "retry_wait";
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      response.headers.get("content-type") ?? "",
    ) ||
    !response.body
  ) {
    throw new CloudBaseCamError("CAM_RESPONSE_INVALID", unknownDisposition);
  }
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new CloudBaseCamError("CAM_RESPONSE_INVALID", unknownDisposition);
      }
      chunks.push(value);
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    ) as unknown;
  } catch (error) {
    if (error instanceof CloudBaseCamError) throw error;
    throw new CloudBaseCamError("CAM_RESPONSE_INVALID", unknownDisposition);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export class CloudBaseCamDeletionAdapter {
  private readonly config: CloudBaseCamConfig;
  private readonly transport: CloudBaseCamHttpTransport;
  private readonly timeoutMs: number;
  private readonly clock: () => number;

  constructor(
    config: CloudBaseCamConfig,
    transport: CloudBaseCamHttpTransport,
    options: CloudBaseCamAdapterOptions = {},
  ) {
    const parsedConfig = cloudBaseCamConfigSchema.safeParse(config);
    if (!parsedConfig.success) {
      throw new CloudBaseCamError("CAM_CONFIG_INVALID", "failed");
    }
    const parsedTimeout = timeoutMsSchema.safeParse(options.timeoutMs ?? 10000);
    if (!parsedTimeout.success) {
      throw new CloudBaseCamError("CAM_CONFIG_INVALID", "failed");
    }
    this.config = parsedConfig.data;
    this.transport = transport;
    this.timeoutMs = parsedTimeout.data;
    this.clock = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  private nowSeconds(): number {
    const parsed = unixSecondsSchema.safeParse(this.clock());
    if (!parsed.success) {
      throw new CloudBaseCamError("CAM_CONFIG_INVALID", "failed");
    }
    return parsed.data;
  }

  private async invoke(
    action: CloudBaseCamAction,
    bodyObject: Readonly<Record<string, unknown>>,
    options?: CloudBaseCamOperationOptions,
  ): Promise<unknown> {
    const unknownDisposition: CloudBaseDeletionDisposition =
      action === "DeleteUsers" ? "reconciliation_required" : "retry_wait";
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    try {
      const interrupted = new Promise<never>((_, reject) => {
        onAbort = () =>
          reject(
            new CloudBaseCamError("CAM_UPSTREAM_TIMEOUT", unknownDisposition),
          );
        controller.signal.addEventListener("abort", onAbort, { once: true });
        options?.signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(abort, this.timeoutMs);
        if (options?.signal?.aborted) abort();
      });

      return await Promise.race([
        interrupted,
        Promise.resolve().then(async () => {
          if (controller.signal.aborted) {
            throw new CloudBaseCamError(
              "CAM_UPSTREAM_TIMEOUT",
              unknownDisposition,
            );
          }
          const payload = JSON.stringify(bodyObject);
          const signed = signCloudBaseCamV3Request({
            action,
            payload,
            timestampSeconds: this.nowSeconds(),
            region: this.config.region,
            secretId: this.config.secretId,
            secretKey: this.config.secretKey,
            sessionToken: this.config.sessionToken,
          });
          let response: Response;
          try {
            response = await this.transport({
              url: CLOUDBASE_CAM_ENDPOINT,
              method: "POST",
              headers: {
                Accept: "application/json",
                ...signed.headers,
              },
              body: payload,
              signal: controller.signal,
            });
          } catch (error) {
            if (error instanceof CloudBaseCamError) throw error;
            if (controller.signal.aborted) {
              throw new CloudBaseCamError(
                "CAM_UPSTREAM_TIMEOUT",
                unknownDisposition,
              );
            }
            throw new CloudBaseCamError(
              "CAM_NETWORK_ERROR",
              unknownDisposition,
            );
          }

          if (controller.signal.aborted) {
            throw new CloudBaseCamError(
              "CAM_UPSTREAM_TIMEOUT",
              unknownDisposition,
            );
          }
          if (
            response.redirected ||
            (response.url && response.url !== CLOUDBASE_CAM_ENDPOINT) ||
            (response.status >= 300 && response.status < 400)
          ) {
            throw new CloudBaseCamError(
              "CAM_RESPONSE_INVALID",
              unknownDisposition,
            );
          }
          if (response.status === 429) {
            throw new CloudBaseCamError("CAM_RATE_LIMITED", "retry_wait");
          }
          if (response.status >= 500) {
            throw new CloudBaseCamError("CAM_UPSTREAM_5XX", unknownDisposition);
          }

          const rawJson = await readBoundedJson(
            response,
            controller.signal,
            action,
          );
          if (controller.signal.aborted) {
            throw new CloudBaseCamError(
              "CAM_UPSTREAM_TIMEOUT",
              unknownDisposition,
            );
          }

          const errorEnvelope = camErrorEnvelopeSchema.safeParse(rawJson);
          if (errorEnvelope.success) {
            throw classifyCamUpstreamError(
              action,
              errorEnvelope.data.Response.Error.Code,
              errorEnvelope.data.Response.RequestId,
            );
          }
          if (!response.ok) {
            throw new CloudBaseCamError(
              "CAM_UPSTREAM_ERROR_UNKNOWN",
              unknownDisposition,
            );
          }
          return rawJson;
        }),
      ]);
    } catch (error) {
      if (error instanceof CloudBaseCamError) throw error;
      if (controller.signal.aborted) {
        throw new CloudBaseCamError("CAM_UPSTREAM_TIMEOUT", unknownDisposition);
      }
      throw new CloudBaseCamError("CAM_NETWORK_ERROR", unknownDisposition);
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", abort);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
    }
  }

  async deleteUsers(
    input: DeleteUsersInput,
    options?: CloudBaseCamOperationOptions,
  ): Promise<CloudBaseDeleteUsersResult> {
    const parsedInput = deleteUsersInputSchema.safeParse(input);
    if (!parsedInput.success) {
      throw new CloudBaseCamError("CAM_INVALID_PARAMETER", "failed");
    }
    const raw = await this.invoke(
      "DeleteUsers",
      {
        EnvId: this.config.environmentId,
        Uids: parsedInput.data.userIds,
      },
      options,
    );
    const parsedResponse = deleteUsersResponseSchema.safeParse(raw);
    if (!parsedResponse.success) {
      throw new CloudBaseCamError(
        "CAM_RESPONSE_INVALID",
        "reconciliation_required",
      );
    }
    const { SuccessCount: successCount, FailedCount: failedCount } =
      parsedResponse.data.Response.Data;
    return {
      requestId: parsedResponse.data.Response.RequestId,
      allSucceeded:
        failedCount === 0 && successCount === parsedInput.data.userIds.length,
      failedCount,
    };
  }

  async describeUserExists(
    input: DescribeUserListInput,
    options?: CloudBaseCamOperationOptions,
  ): Promise<CloudBaseUserVerificationResult> {
    const parsedInput = describeUserListInputSchema.safeParse(input);
    if (!parsedInput.success) {
      throw new CloudBaseCamError("CAM_INVALID_PARAMETER", "failed");
    }
    const raw = await this.invoke(
      "DescribeUserList",
      {
        EnvId: this.config.environmentId,
        UidList: [parsedInput.data.userId],
        PageNo: parsedInput.data.pageNo ?? 1,
        PageSize: parsedInput.data.pageSize ?? 20,
      },
      options,
    );
    const parsedResponse = describeUserListResponseSchema.safeParse(raw);
    if (!parsedResponse.success) {
      throw new CloudBaseCamError("CAM_RESPONSE_INVALID", "retry_wait");
    }
    const { Total: total, UserList: userList } =
      parsedResponse.data.Response.Data;
    const matchedCount = userList.filter(
      (item) => item.uid === parsedInput.data.userId,
    ).length;
    return {
      requestId: parsedResponse.data.Response.RequestId,
      exists: matchedCount > 0,
      matchedCount,
      total,
    };
  }
}
