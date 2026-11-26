import { createHash } from "node:crypto";
import { z } from "zod";
import { CloudBaseHttpAuthAdapter } from "@/server/auth/providers/cloudbase-http";
import type { CloudBaseHttpTransport } from "@/server/auth/providers/cloudbase-http-transport";
import { sanitizeAuthError } from "@/server/auth/providers/contracts";
import {
  validateAuthConfig,
  type CloudBaseAuthConfig,
} from "@/server/auth/providers/config";

export type Operation = "register" | "login";
const operationSchema = z.enum(["register", "login"]);
const failureSchema = z.enum([
  "configuration_invalid",
  "authorization_required",
  "budget_exceeded",
  "input_invalid",
  "cancelled",
  "timeout",
  "provider_rejected",
  "provider_unavailable",
  "identity_rejected",
  "rate_limited",
]);
export type Failure = z.infer<typeof failureSchema>;
class ProtocolError extends Error {
  constructor(readonly category: Failure) {
    super(category);
  }
}
export function cancelledInput(): Error {
  return new ProtocolError("cancelled");
}
export function category(error: unknown): Failure {
  if (error instanceof ProtocolError) return error.category;
  const code = sanitizeAuthError(error).code;
  if (code === "AUTH_CONFIGURATION_INVALID") return "configuration_invalid";
  if (code === "AUTH_TIMEOUT") return "timeout";
  if (code === "AUTH_RATE_LIMITED") return "rate_limited";
  if (
    code === "AUTH_IDENTITY_MISMATCH" ||
    code === "AUTH_INVALID_PROOF" ||
    code === "AUTH_EXPIRED" ||
    code === "AUTH_REVOKED"
  )
    return "identity_rejected";
  return "provider_unavailable";
}
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
export function liveConfiguration(
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
) {
  const accepted = new Set([
    "--live",
    "--authorize-live",
    "--confirm-cost",
    "--confirm-test-mailbox",
    "--operation=register",
    "--operation=login",
  ]);
  if (
    args.some(
      (a) => !accepted.has(a) && !a.startsWith("--confirm-environment="),
    ) ||
    new Set(args).size !== args.length
  )
    throw new ProtocolError("configuration_invalid");
  if (
    [
      "--live",
      "--authorize-live",
      "--confirm-cost",
      "--confirm-test-mailbox",
    ].some((a) => !args.includes(a))
  )
    throw new ProtocolError("authorization_required");
  const operations = args.filter((a) => a.startsWith("--operation="));
  const confirmations = args.filter((a) =>
    a.startsWith("--confirm-environment="),
  );
  const target = id.safeParse(env.MINDTRACE_CB_TEST_ENV_ID);
  const client = id.safeParse(env.MINDTRACE_CB_TEST_CLIENT_ID);
  const excluded = env.MINDTRACE_CB_PRODUCTION_ENV_IDS?.split(",");
  if (
    env.NODE_ENV === "production" ||
    env.VERCEL ||
    env.CLOUDBASE_ENV_ID ||
    !target.success ||
    !client.success ||
    !excluded?.length ||
    excluded.some((v) => !id.safeParse(v).success) ||
    excluded.includes(target.data) ||
    env.MINDTRACE_CB_TEST_REGION !== "ap-shanghai" ||
    env.CLOUDBASE_AUTH_ENV_ID === target.data ||
    env.MINDTRACE_CB_TEST_PROTOCOL !== "native-auth-v1" ||
    env.MINDTRACE_CB_ISOLATION_CONFIRMED !== "yes" ||
    operations.length !== 1 ||
    confirmations.length !== 1 ||
    confirmations[0] !== `--confirm-environment=${target.data}`
  )
    throw new ProtocolError("configuration_invalid");
  return {
    operation: operationSchema.parse(
      operations[0].slice("--operation=".length),
    ),
    config: validateAuthConfig({
      provider: "cloudbase",
      dataBackend: "postgres",
      environmentId: target.data,
      region: "ap-shanghai",
      clientId: client.data,
      issuer: `cloudbase:ap-shanghai:${target.data}`,
    }) as CloudBaseAuthConfig,
  };
}

const authErrorCodeSchema = z.enum([
  "AUTH_CONFIGURATION_INVALID",
  "AUTH_INVALID_PROOF",
  "AUTH_EXPIRED",
  "AUTH_REVOKED",
  "AUTH_IDENTITY_MISMATCH",
  "AUTH_RATE_LIMITED",
  "AUTH_TIMEOUT",
  "AUTH_PROVIDER_UNAVAILABLE",
]);
const endpointSchema = z.enum([
  "verification",
  "verification_verify",
  "signup",
  "signin",
  "token_introspect",
  "user_me",
]);
const profileStatusDiagnosticSchema = z.enum([
  "DEFAULT",
  "ACTIVE",
  "PENDING",
  "BLOCKED",
  "missing",
  "null",
  "non_string",
  "other_string",
]);
const profileUserTypeDiagnosticSchema = z.enum([
  "generalUser",
  "normal",
  "empty",
  "missing",
  "null",
  "non_string",
  "other_string",
]);
const schemaIssuePathSchema = z.enum([
  "root",
  "sub",
  "status",
  "internal_user_type",
  "error_field_present",
  "non_json_or_too_large",
]);
const diagnosticSchema = z
  .object({
    errorCode: authErrorCodeSchema.nullable(),
    lastEndpoint: endpointSchema.nullable(),
    profileStatus: profileStatusDiagnosticSchema.optional(),
    profileUserType: profileUserTypeDiagnosticSchema.optional(),
    profileSubMatchesIntrospect: z.boolean().optional(),
    profileSchemaIssues: z.array(schemaIssuePathSchema).max(6).optional(),
  })
  .strict();
export type ProtocolDiagnostic = z.infer<typeof diagnosticSchema>;

const eventSchema = z.object({
  stage: z.enum(["request", "result"]),
  operation: operationSchema,
  status: z.enum(["passed", "failed"]),
  requestCount: z.number().int().min(0).max(10),
  emailSendCount: z.number().int().min(0).max(2),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  elapsedMs: z.number().int().min(0),
  errorCategory: failureSchema.nullable(),
  diagnostic: diagnosticSchema.optional(),
});
export type ProtocolEvent = z.infer<typeof eventSchema>;
export function formatEvent(value: ProtocolEvent): string {
  // Parsing strips unknown fields. No caller objects or original errors are serialized.
  return (
    "[MindTrace CloudBase Auth Protocol] " +
    JSON.stringify(eventSchema.parse(value))
  );
}
const methods = new Map([
  ["/auth/v1/verification", "POST"],
  ["/auth/v1/verification/verify", "POST"],
  ["/auth/v1/signup", "POST"],
  ["/auth/v1/signin", "POST"],
  ["/auth/v1/token/introspect", "GET"],
  ["/auth/v1/user/me", "GET"],
]);
const endpointNames = new Map<string, z.infer<typeof endpointSchema>>([
  ["/auth/v1/verification", "verification"],
  ["/auth/v1/verification/verify", "verification_verify"],
  ["/auth/v1/signup", "signup"],
  ["/auth/v1/signin", "signin"],
  ["/auth/v1/token/introspect", "token_introspect"],
  ["/auth/v1/user/me", "user_me"],
]);

function classifyProfileStatus(
  raw: Record<string, unknown>,
): z.infer<typeof profileStatusDiagnosticSchema> {
  if (!("status" in raw) || raw.status === undefined) return "missing";
  if (raw.status === null) return "null";
  if (typeof raw.status !== "string") return "non_string";
  if (
    raw.status === "DEFAULT" ||
    raw.status === "ACTIVE" ||
    raw.status === "PENDING" ||
    raw.status === "BLOCKED"
  )
    return raw.status;
  return "other_string";
}

function classifyProfileUserType(
  raw: Record<string, unknown>,
): z.infer<typeof profileUserTypeDiagnosticSchema> {
  if (!("internal_user_type" in raw) || raw.internal_user_type === undefined)
    return "missing";
  if (raw.internal_user_type === null) return "null";
  if (typeof raw.internal_user_type !== "string") return "non_string";
  if (raw.internal_user_type === "") return "empty";
  if (
    raw.internal_user_type === "generalUser" ||
    raw.internal_user_type === "normal"
  )
    return raw.internal_user_type;
  return "other_string";
}

async function readBoundedCloneJson(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType) || !response.body) {
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) return null;
      chunks.push(value);
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    ) as unknown;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function budgetTransport(
  config: CloudBaseAuthConfig,
  transport: CloudBaseHttpTransport,
  operation: Operation,
  emit: (event: ProtocolEvent) => void,
  now = Date.now,
) {
  let requests = 0,
    sends = 0,
    stopped = false;
  let lastEndpoint: z.infer<typeof endpointSchema> | null = null;
  let introspectSubHashPromise: Promise<string | null> | null = null;
  let userMeClone: Response | null = null;
  const expected = [
    "/auth/v1/verification",
    "/auth/v1/verification/verify",
    operation === "register" ? "/auth/v1/signup" : "/auth/v1/signin",
    "/auth/v1/token/introspect",
    "/auth/v1/user/me",
  ];
  const wrapped: CloudBaseHttpTransport = async (request) => {
    const url = new URL(request.url);
    if (
      stopped ||
      requests >= 5 ||
      url.origin !==
        `https://${config.environmentId}.api.tcloudbasegateway.com` ||
      url.username ||
      url.password ||
      url.hash ||
      url.pathname !== expected[requests] ||
      request.method !== methods.get(url.pathname) ||
      url.search !== `?client_id=${encodeURIComponent(config.clientId)}` ||
      request.signal.aborted
    ) {
      stopped = true;
      throw new ProtocolError("budget_exceeded");
    }
    if (url.pathname === "/auth/v1/verification" && ++sends > 1) {
      stopped = true;
      throw new ProtocolError("budget_exceeded");
    }
    requests++;
    lastEndpoint = endpointNames.get(url.pathname) ?? null;
    const started = now();
    let status: number | null = null;
    let errorCategory: Failure | null = null;
    try {
      const response = await transport(request);
      status =
        response.status >= 100 && response.status <= 599
          ? response.status
          : null;
      if (
        !response.ok ||
        response.redirected ||
        (response.url && response.url !== request.url)
      ) {
        stopped = true;
        errorCategory =
          response.status === 429 ? "rate_limited" : "provider_rejected";
      } else if (typeof response.clone === "function") {
        if (url.pathname === "/auth/v1/token/introspect") {
          const cloned = response.clone();
          introspectSubHashPromise = readBoundedCloneJson(cloned)
            .then((parsed) =>
              typeof parsed === "object" &&
              parsed !== null &&
              "sub" in parsed &&
              typeof parsed.sub === "string" &&
              parsed.sub.length > 0
                ? createHash("sha256").update(parsed.sub).digest("hex")
                : null,
            )
            .catch(() => null);
        } else if (url.pathname === "/auth/v1/user/me") {
          userMeClone = response.clone();
        }
      }
      return response;
    } catch (error) {
      stopped = true;
      errorCategory = request.signal.aborted ? "timeout" : category(error);
      throw error;
    } finally {
      emit({
        stage: "request",
        operation,
        status: errorCategory ? "failed" : "passed",
        requestCount: requests,
        emailSendCount: sends,
        httpStatus: status,
        elapsedMs: Math.max(0, Math.floor(now() - started)),
        errorCategory,
      });
    }
  };
  const inspectFailure = async (
    error: unknown,
  ): Promise<ProtocolDiagnostic> => {
    const rawCode =
      error instanceof ProtocolError ? null : sanitizeAuthError(error).code;
    const parsedCode = rawCode ? authErrorCodeSchema.safeParse(rawCode) : null;
    const errorCode = parsedCode?.success ? parsedCode.data : null;
    if (lastEndpoint !== "user_me" || !userMeClone) {
      return { errorCode, lastEndpoint };
    }
    const parsed = await readBoundedCloneJson(userMeClone);
    userMeClone = null;
    if (parsed === null) {
      return {
        errorCode,
        lastEndpoint,
        profileSchemaIssues: ["non_json_or_too_large"],
      };
    }
    if (typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        errorCode,
        lastEndpoint,
        profileSchemaIssues: ["root"],
      };
    }
    const record = parsed as Record<string, unknown>;
    const issues: z.infer<typeof schemaIssuePathSchema>[] = [];
    if ("error" in record) issues.push("error_field_present");
    if (
      typeof record.sub !== "string" ||
      record.sub.length === 0 ||
      record.sub.length > 512 ||
      !/^\S+$/.test(record.sub)
    )
      issues.push("sub");
    const profileStatus = classifyProfileStatus(record);
    if (
      profileStatus !== "DEFAULT" &&
      profileStatus !== "ACTIVE" &&
      profileStatus !== "PENDING" &&
      profileStatus !== "BLOCKED"
    )
      issues.push("status");
    const profileUserType = classifyProfileUserType(record);
    if (profileUserType === "null" || profileUserType === "non_string")
      issues.push("internal_user_type");
    const introspectSubHash = introspectSubHashPromise
      ? await introspectSubHashPromise
      : null;
    const profileSubHash =
      typeof record.sub === "string" && record.sub.length > 0
        ? createHash("sha256").update(record.sub).digest("hex")
        : null;
    return {
      errorCode,
      lastEndpoint,
      profileStatus,
      profileUserType,
      ...(introspectSubHash !== null && profileSubHash !== null
        ? { profileSubMatchesIntrospect: introspectSubHash === profileSubHash }
        : {}),
      ...(issues.length > 0 ? { profileSchemaIssues: issues } : {}),
    };
  };
  return {
    transport: wrapped,
    counts: () => ({ requestCount: requests, emailSendCount: sends }),
    inspectFailure,
  };
}

export async function runProtocol(options: {
  config: CloudBaseAuthConfig;
  operation: Operation;
  transport: CloudBaseHttpTransport;
  input: (field: "email" | "code", signal: AbortSignal) => Promise<string>;
  emit: (event: ProtocolEvent) => void;
  totalTimeoutMs?: number;
  timeoutMs?: number;
}) {
  const config = validateAuthConfig(options.config);
  if (config.provider !== "cloudbase")
    throw new ProtocolError("configuration_invalid");
  const total = z
    .number()
    .int()
    .min(1)
    .max(900000)
    .parse(options.totalTimeoutMs ?? 900000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), total);
  const started = Date.now();
  const budget = budgetTransport(
    config,
    options.transport,
    options.operation,
    options.emit,
  );
  let failure: Failure | null = null;
  let diagnostic: ProtocolDiagnostic | undefined;
  const abortable = async <T>(task: Promise<T>): Promise<T> => {
    if (controller.signal.aborted) throw new ProtocolError("timeout");
    let abort: (() => void) | undefined;
    try {
      return await Promise.race([
        task,
        new Promise<never>((_, reject) => {
          abort = () => reject(new ProtocolError("timeout"));
          controller.signal.addEventListener("abort", abort, { once: true });
        }),
      ]);
    } finally {
      if (abort) controller.signal.removeEventListener("abort", abort);
    }
  };
  try {
    const email = await abortable(options.input("email", controller.signal));
    if (!z.email().max(254).safeParse(email).success)
      throw new ProtocolError("input_invalid");
    const digest = createHash("sha256")
      .update("one-local-admin-run")
      .digest("hex");
    const adapter = new CloudBaseHttpAuthAdapter(config, budget.transport, {
      timeoutMs: options.timeoutMs ?? 10000,
      // This is a closed CLI budget, NOT a production/shared abuse-control implementation.
      rateLimiter: {
        consume: async () =>
          !controller.signal.aborted && budget.counts().requestCount < 5,
      },
    });
    const context = { addressKey: digest, networkKey: digest };
    const op = { signal: controller.signal };
    const sent = await adapter.sendEmailCode({ email }, context, op);
    const expiresAt = Date.now() + sent.expiresIn * 1000;
    const code = await abortable(options.input("code", controller.signal));
    if (!/^\d{6}$/.test(code)) throw new ProtocolError("input_invalid");
    if (Date.now() >= expiresAt) throw new ProtocolError("timeout");
    const proof = await adapter.verifyEmailCode(
      { verificationId: sent.verificationId, code },
      context,
      op,
    );
    const result =
      options.operation === "register"
        ? await adapter.signUpWithVerificationToken(
            { email, verificationToken: proof.verificationToken },
            context,
            op,
          )
        : await adapter.signInWithVerificationToken(
            { verificationToken: proof.verificationToken },
            context,
            op,
          );
    if (result.identity.identity.issuer !== config.issuer)
      throw new ProtocolError("identity_rejected");
  } catch (error) {
    failure = controller.signal.aborted ? "timeout" : category(error);
    diagnostic = await budget.inspectFailure(error).catch(() => undefined);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  options.emit({
    stage: "result",
    operation: options.operation,
    status: failure ? "failed" : "passed",
    ...budget.counts(),
    httpStatus: null,
    elapsedMs: Date.now() - started,
    errorCategory: failure,
    ...(diagnostic ? { diagnostic } : {}),
  });
  return {
    passed: failure === null,
    errorCategory: failure,
    ...budget.counts(),
  };
}

export function offlineFixture() {
  const config = validateAuthConfig({
    provider: "cloudbase",
    dataBackend: "postgres",
    environmentId: "fictional-protocol-test",
    region: "ap-shanghai",
    clientId: "fictional-client",
    issuer: "cloudbase:ap-shanghai:fictional-protocol-test",
  }) as CloudBaseAuthConfig;
  const transport: CloudBaseHttpTransport = async (request) => {
    const pathname = new URL(request.url).pathname;
    const sub = "fictional-test-subject";
    const payload = pathname.endsWith("/verification")
      ? { verification_id: "fictional-id", expires_in: 600 }
      : pathname.endsWith("/verify")
        ? { verification_token: "fictional-proof", expires_in: 600 }
        : pathname.endsWith("/introspect")
          ? {
              token_type: "Bearer",
              client_id: config.clientId,
              sub,
              scope: "user",
            }
          : pathname.endsWith("/me")
            ? { sub, status: "ACTIVE", internal_user_type: "generalUser" }
            : {
                token_type: "Bearer",
                access_token: "fictional-access",
                refresh_token: "fictional-refresh",
                expires_in: 7200,
                sub,
              };
    return new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json" },
    });
  };
  return {
    config,
    transport,
    input: async (field: "email" | "code") =>
      field === "email" ? "protocol@example.invalid" : "123456",
  };
}
