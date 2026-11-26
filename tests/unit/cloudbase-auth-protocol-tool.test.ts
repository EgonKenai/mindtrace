import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  budgetTransport,
  cancelledInput,
  formatEvent,
  liveConfiguration,
  offlineFixture,
  runProtocol,
  type ProtocolEvent,
} from "../../scripts/cloudbase-auth-protocol-runner";

const env = {
  MINDTRACE_CB_TEST_ENV_ID: "isolated-test",
  MINDTRACE_CB_TEST_CLIENT_ID: "test-client",
  MINDTRACE_CB_PRODUCTION_ENV_IDS: "production-one,production-two",
  MINDTRACE_CB_TEST_REGION: "ap-shanghai",
  MINDTRACE_CB_TEST_PROTOCOL: "native-auth-v1",
  MINDTRACE_CB_ISOLATION_CONFIRMED: "yes",
};
const args = [
  "--live",
  "--authorize-live",
  "--confirm-cost",
  "--confirm-test-mailbox",
  "--operation=register",
  "--confirm-environment=isolated-test",
];
describe("closed CloudBase protocol authorization", () => {
  it("requires explicit live, account intent, cost, mailbox and matching environment", () => {
    expect(liveConfiguration(env, args).operation).toBe("register");
    for (const missing of args)
      expect(() =>
        liveConfiguration(
          env,
          args.filter((a) => a !== missing),
        ),
      ).toThrow();
  });
  it.each([
    { NODE_ENV: "production" },
    { VERCEL: "1" },
    { CLOUDBASE_ENV_ID: "cloud-runtime" },
    { MINDTRACE_CB_PRODUCTION_ENV_IDS: "isolated-test" },
    { CLOUDBASE_AUTH_ENV_ID: "isolated-test" },
    { MINDTRACE_CB_TEST_PROTOCOL: "gotrue" },
    { MINDTRACE_CB_TEST_REGION: "ap-beijing" },
    { MINDTRACE_CB_ISOLATION_CONFIRMED: "no" },
    { MINDTRACE_CB_PRODUCTION_ENV_IDS: "" },
    { MINDTRACE_CB_TEST_ENV_ID: "https://attacker.invalid" },
  ])(
    "rejects unsafe deployment or unconfirmed configuration %j",
    (override) => {
      expect(() => liveConfiguration({ ...env, ...override }, args)).toThrow();
    },
  );
  it("rejects arbitrary URL arguments, duplicate intent and mismatched confirmation", () => {
    for (const more of [
      ["--url=https://attacker.invalid"],
      ["--operation=login"],
      ["--confirm-environment=production-one"],
      ["--live"],
    ])
      expect(() => liveConfiguration(env, [...args, ...more])).toThrow();
  });
});

describe("real adapter with strictly mock protocol transport", () => {
  it("rejects a GoTrue-style token response instead of accepting its nested user ID", async () => {
    const fixture = offlineFixture();
    const transport = vi.fn(
      async (request: Parameters<typeof fixture.transport>[0]) => {
        if (new URL(request.url).pathname.endsWith("signup"))
          return Response.json({
            token_type: "Bearer",
            access_token: "PRIVATE",
            refresh_token: "PRIVATE",
            expires_in: 7200,
            user: { id: "unverified-nested-subject" },
          });
        return fixture.transport(request);
      },
    );
    const logs: ProtocolEvent[] = [];
    const result = await runProtocol({
      ...fixture,
      transport,
      operation: "register",
      emit: (e) => logs.push(e),
    });
    expect(result.passed).toBe(false);
    expect(result.requestCount).toBe(3);
    expect(JSON.stringify(logs)).not.toMatch(/PRIVATE|unverified-nested/);
  });
  it.each(["register", "login"] as const)(
    "%s uses exactly one send and five requests without the other intent",
    async (operation) => {
      const fixture = offlineFixture();
      const transport = vi.fn(fixture.transport);
      const logs: ProtocolEvent[] = [];
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("NETWORK_FORBIDDEN"));
      const result = await runProtocol({
        ...fixture,
        transport,
        operation,
        emit: (e) => logs.push(e),
      });
      expect(result).toEqual({
        passed: true,
        errorCategory: null,
        requestCount: 5,
        emailSendCount: 1,
      });
      expect(
        transport.mock.calls.map(([r]) => new URL(r.url).pathname),
      ).toEqual([
        "/auth/v1/verification",
        "/auth/v1/verification/verify",
        operation === "register" ? "/auth/v1/signup" : "/auth/v1/signin",
        "/auth/v1/token/introspect",
        "/auth/v1/user/me",
      ]);
      expect(fetch).not.toHaveBeenCalled();
      expect(logs.at(-1)?.status).toBe("passed");
    },
  );
  it.each([400, 401, 403, 404, 429, 500, 503])(
    "stops at HTTP %i without resend or fallback registration",
    async (status) => {
      const fixture = offlineFixture();
      const transport = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "synthetic-private-error" }), {
            status,
            headers: { "Content-Type": "application/json" },
          }),
      );
      const logs: ProtocolEvent[] = [];
      const result = await runProtocol({
        ...fixture,
        operation: "login",
        transport,
        emit: (e) => logs.push(e),
      });
      expect(result.passed).toBe(false);
      expect(transport).toHaveBeenCalledTimes(1);
      expect(logs[0].httpStatus).toBe(status);
      expect(JSON.stringify(logs)).not.toContain("synthetic-private-error");
    },
  );
  it.each([
    "network",
    "invalid-json",
    "invalid-schema",
    "cross-client",
    "blocked-user",
  ])("rejects %s and never logs raw bodies", async (fault) => {
    const fixture = offlineFixture();
    const logs: ProtocolEvent[] = [];
    const transport = vi.fn(
      async (request: Parameters<typeof fixture.transport>[0]) => {
        const p = new URL(request.url).pathname;
        if (fault === "network")
          throw new Error("email=secret@example.invalid token=PRIVATE");
        if (fault === "invalid-json")
          return new Response("PRIVATE not-json", {
            headers: { "Content-Type": "application/json" },
          });
        if (fault === "invalid-schema")
          return Response.json({ private: "PRIVATE" });
        if (fault === "cross-client" && p.endsWith("introspect"))
          return Response.json({
            token_type: "Bearer",
            client_id: "other",
            sub: "fictional-test-subject",
            scope: "user",
          });
        if (fault === "blocked-user" && p.endsWith("/me"))
          return Response.json({
            sub: "fictional-test-subject",
            status: "BLOCKED",
          });
        return fixture.transport(request);
      },
    );
    const result = await runProtocol({
      ...fixture,
      operation: "register",
      transport,
      emit: (e) => logs.push(e),
    });
    expect(result.passed).toBe(false);
    expect(result.requestCount).toBeLessThanOrEqual(5);
    expect(JSON.stringify(logs)).not.toMatch(
      /PRIVATE|secret@example|fictional-access|fictional-proof/,
    );
  });
  it("times out unknown network results and makes no new request", async () => {
    const fixture = offlineFixture();
    const transport = vi.fn(() => new Promise<Response>(() => {}));
    const result = await runProtocol({
      ...fixture,
      operation: "register",
      transport,
      emit: () => {},
      timeoutMs: 100,
      totalTimeoutMs: 150,
    });
    expect(result.errorCategory).toBe("timeout");
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("bounds stalled hidden input without sending mail", async () => {
    const fixture = offlineFixture();
    const transport = vi.fn(fixture.transport);
    const result = await runProtocol({
      ...fixture,
      operation: "register",
      transport,
      input: async () => new Promise<string>(() => {}),
      emit: () => {},
      totalTimeoutMs: 10,
    });
    expect(result.errorCategory).toBe("timeout");
    expect(transport).not.toHaveBeenCalled();
  });
  it("rejects invalid OTP without consuming it upstream", async () => {
    const fixture = offlineFixture();
    const transport = vi.fn(fixture.transport);
    const result = await runProtocol({
      ...fixture,
      operation: "register",
      transport,
      input: async (field) =>
        field === "email" ? "protocol@example.invalid" : "private-invalid-code",
      emit: () => {},
    });
    expect(result.errorCategory).toBe("input_invalid");
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("classifies administrator cancellation without a provider call", async () => {
    const fixture = offlineFixture();
    const transport = vi.fn(fixture.transport);
    const result = await runProtocol({
      ...fixture,
      operation: "register",
      transport,
      input: async () => {
        throw cancelledInput();
      },
      emit: () => {},
    });
    expect(result.errorCategory).toBe("cancelled");
    expect(transport).not.toHaveBeenCalled();
  });
  it("stops after an unknown signup result, never signs in or retries", async () => {
    const fixture = offlineFixture();
    const transport = vi.fn(
      async (request: Parameters<typeof fixture.transport>[0]) => {
        if (new URL(request.url).pathname.endsWith("signup"))
          throw new Error("PRIVATE_UNKNOWN_RESULT");
        return fixture.transport(request);
      },
    );
    const result = await runProtocol({
      ...fixture,
      transport,
      operation: "register",
      emit: () => {},
    });
    expect(result.passed).toBe(false);
    expect(result.requestCount).toBe(3);
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it("emits strictly sanitized user/me verification diagnostics on failure without leaking PII", async () => {
    const fixture = offlineFixture();
    const cases = [
      {
        payload: {
          sub: "fictional-test-subject",
          email: "pii-secret@example.invalid",
          status: "PENDING",
          internal_user_type: "generalUser",
        },
        expectedCategory: "identity_rejected",
        expectedDiagnostic: {
          errorCode: "AUTH_INVALID_PROOF",
          lastEndpoint: "user_me",
          profileStatus: "PENDING",
          profileUserType: "generalUser",
          profileSubMatchesIntrospect: true,
        },
      },
      {
        payload: {
          sub: "fictional-test-subject",
          email: "pii-secret@example.invalid",
          status: "UNEXPECTED_STATUS",
          internal_user_type: null,
        },
        expectedCategory: "provider_unavailable",
        expectedDiagnostic: {
          errorCode: "AUTH_PROVIDER_UNAVAILABLE",
          lastEndpoint: "user_me",
          profileStatus: "other_string",
          profileUserType: "null",
          profileSubMatchesIntrospect: true,
          profileSchemaIssues: ["status", "internal_user_type"],
        },
      },
      {
        payload: {
          sub: "fictional-test-subject",
          email: "pii-secret@example.invalid",
          status: "ACTIVE",
          internal_user_type: "custom_secret_type",
        },
        expectedCategory: "identity_rejected",
        expectedDiagnostic: {
          errorCode: "AUTH_INVALID_PROOF",
          lastEndpoint: "user_me",
          profileStatus: "ACTIVE",
          profileUserType: "other_string",
          profileSubMatchesIntrospect: true,
        },
      },
    ] as const;

    for (const item of cases) {
      const logs: ProtocolEvent[] = [];
      const transport = vi.fn(
        async (request: Parameters<typeof fixture.transport>[0]) => {
          if (new URL(request.url).pathname.endsWith("/me")) {
            return Response.json(item.payload);
          }
          return fixture.transport(request);
        },
      );
      const result = await runProtocol({
        ...fixture,
        operation: "login",
        transport,
        emit: (e) => logs.push(e),
      });
      expect(result.passed).toBe(false);
      expect(result.errorCategory).toBe(item.expectedCategory);
      const last = logs.at(-1);
      expect(last?.stage).toBe("result");
      expect(last?.diagnostic).toEqual(item.expectedDiagnostic);
      const formatted = formatEvent(last!);
      expect(formatted).not.toMatch(
        /fictional-test-subject|pii-secret|custom_secret_type|fictional-access|fictional-proof/,
      );
    }
  });
});

describe("budget and diagnostic output boundary", () => {
  it("denies repeated sends, sixth requests, foreign URLs, wrong methods and other intent", async () => {
    const fixture = offlineFixture();
    const base = `https://${fixture.config.environmentId}.api.tcloudbasegateway.com`;
    const make = (p: string) => ({
      url: `${base}${p}?client_id=${fixture.config.clientId}`,
      method: "POST" as const,
      headers: {},
      signal: new AbortController().signal,
    });
    const transport = vi.fn(fixture.transport);
    const budget = budgetTransport(
      fixture.config,
      transport,
      "register",
      () => {},
    );
    await budget.transport(make("/auth/v1/verification"));
    await expect(
      budget.transport(make("/auth/v1/verification")),
    ).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(1);
    for (const request of [
      { ...make("/auth/v1/verification"), url: "https://attacker.invalid" },
      { ...make("/auth/v1/verification"), method: "GET" as const },
      make("/auth/v1/signin"),
    ]) {
      const fresh = budgetTransport(
        fixture.config,
        transport,
        "register",
        () => {},
      );
      await expect(fresh.transport(request)).rejects.toThrow();
    }
    const full = budgetTransport(
      fixture.config,
      transport,
      "register",
      () => {},
    );
    for (const p of [
      "verification",
      "verification/verify",
      "signup",
      "token/introspect",
      "user/me",
    ]) {
      const req = make(`/auth/v1/${p}`);
      await full.transport({
        ...req,
        method: p === "token/introspect" || p === "user/me" ? "GET" : "POST",
      });
    }
    await expect(
      full.transport(make("/auth/v1/verification")),
    ).rejects.toThrow();
    expect(full.counts()).toEqual({ requestCount: 5, emailSendCount: 1 });
  });
  it("strips unknown log fields and rejects secret-bearing categories", () => {
    const event: ProtocolEvent = {
      stage: "result",
      operation: "login",
      status: "failed",
      requestCount: 1,
      emailSendCount: 1,
      httpStatus: 401,
      elapsedMs: 3,
      errorCategory: "identity_rejected",
    };
    const line = formatEvent({
      ...event,
      ...{ email: "PRIVATE", token: "PRIVATE", raw: "PRIVATE" },
    });
    expect(line).not.toContain("PRIVATE");
    expect(() =>
      formatEvent({
        ...event,
        errorCategory: "PRIVATE" as ProtocolEvent["errorCategory"],
      }),
    ).toThrow();
  });
  it("has no environment-file, database, session or refresh imports in the entry", () => {
    const source = readFileSync(
      new URL("../../scripts/diagnose-cloudbase-auth.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /dotenv|readFileSync|FIREBASE_PRIVATE|QWEN_API_KEY|\.env\.local|refreshToken/,
    );
    expect(source).toContain("process.stdin.setRawMode(true)");
    expect(source).toContain("runner.liveConfiguration(process.env, args)");
  });
});
