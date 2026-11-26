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

const eventSchema = z.object({
  stage: z.enum(["request", "result"]),
  operation: operationSchema,
  status: z.enum(["passed", "failed"]),
  requestCount: z.number().int().min(0).max(10),
  emailSendCount: z.number().int().min(0).max(2),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  elapsedMs: z.number().int().min(0),
  errorCategory: failureSchema.nullable(),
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
  return {
    transport: wrapped,
    counts: () => ({ requestCount: requests, emailSendCount: sends }),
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
