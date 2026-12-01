import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { readChinaAuthJson } from "@/server/auth/china/body";
import { PostgresEmailRateLimiter } from "@/server/auth/china/rate-limiter";
import {
  ChinaRequestSecurity,
  inspectChinaRequestOrigin,
  matchesChinaRequestOrigin,
  resolveChinaRequestOrigin,
} from "@/server/auth/china/security";
import type { AuthSql } from "@/server/auth/storage/model";
import { chinaConfig, chinaFixture, origin } from "../fixtures/china-auth";
afterEach(() => vi.useRealTimers());
it.each(["oversized", "malformed", "wrong-type", "absent"])(
  "rejects %s authentication request body",
  async (kind) => {
    const request = new Request(origin, {
      method: "POST",
      headers: {
        "content-type":
          kind === "wrong-type" ? "text/plain" : "application/json",
      },
      ...(kind !== "absent"
        ? {
            body:
              kind === "oversized"
                ? JSON.stringify({ text: "x".repeat(2049) })
                : "{",
          }
        : {}),
    });
    await expect(readChinaAuthJson(request)).rejects.toThrow("INVALID");
  },
);
it("bounds a stalled body read and honours caller cancellation without logging input", async () => {
  vi.useFakeTimers();
  const stream = new ReadableStream<Uint8Array>({
    pull: () => new Promise(() => {}),
  });
  const request = new Request(origin, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    duplex: "half",
  } as RequestInit);
  const pending = expect(readChinaAuthJson(request)).rejects.toThrow("INVALID");
  await vi.advanceTimersByTimeAsync(5001);
  await pending;
  const controller = new AbortController();
  controller.abort();
  await expect(
    readChinaAuthJson(
      new Request(origin, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal: controller.signal,
      }),
    ),
  ).rejects.toThrow("INVALID");
});
it("limiter isolates environment/client/operation, commits denial and never retries it", async () => {
  const security = new ChinaRequestSecurity(
    origin,
    "fictional",
    randomBytes(32),
  );
  const call = vi.fn<AuthSql["call"]>().mockResolvedValue(false),
    limiter = new PostgresEmailRateLimiter({ call }, chinaConfig, security),
    context = limiter.context("Fictional@example.invalid", "trusted-peer");
  expect(context.addressKey).toBe(
    limiter.context("fictional@example.invalid", "trusted-peer").addressKey,
  );
  expect(
    await limiter.consume(
      {
        ...context,
        operation: "email_send",
        environmentId: chinaConfig.environmentId,
        clientId: chinaConfig.clientId,
      },
      new AbortController().signal,
    ),
  ).toBe(false);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0].slice(0, 2)).toEqual(["gateway", "consume_limit"]);
  await expect(
    limiter.consume(
      {
        ...context,
        operation: "email_send",
        environmentId: "foreign",
        clientId: chinaConfig.clientId,
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow("INVALID");
  expect(call).toHaveBeenCalledTimes(1);
});
it("purposefully missing network provenance fails closed, not through browser forwarding headers", async () => {
  const f = chinaFixture(),
    b = await f.begin();
  f.network.mockResolvedValue("");
  const result = await f.handlers.send(
    f.req(
      "send",
      {
        email: "fictional@example.invalid",
        intent: "signin",
        defaults: { locale: "en", timeZone: "Asia/Shanghai" },
      },
      b.cookie,
      b.csrf,
      { "x-forwarded-for": "fabricated" },
    ),
  );
  expect(result.status).toBe(400);
  expect(f.sql.call).not.toHaveBeenCalled();
  expect(f.transport).not.toHaveBeenCalled();
});
it("preserves immutable migrations and does not mount isolated handlers in live app routes", () => {
  const launcher = readFileSync(
    "scripts/run-postgres-session-local.ps1",
    "utf8",
  );
  expect(launcher).toContain("[switch]$ChinaEmailFlow");
  expect(launcher).toContain("vitest.postgres-china-auth.config.ts");
  const test = readFileSync(
    "tests/postgres/china-auth.integration.test.ts",
    "utf8",
  );
  expect(
    test.indexOf("LOCAL_CHINA_AUTH_GATES_REQUIRED_NO_CONNECTION"),
  ).toBeLessThan(test.indexOf("new Pool("));
  expect(test).not.toContain("ALTER TABLE");
  expect(test).not.toContain("DROP SCHEMA");
  expect(test).toContain("expect(rows).toHaveLength(3)");
  for (const path of [
    "src/app/api/v1/auth/session/route.ts",
    "src/server/auth/session.ts",
  ]) {
    const text = readFileSync(path, "utf8");
    expect(text).not.toContain("auth/china");
  }
});

it("resolves direct HTTPS and TLS-terminating reverse proxy origins while failing closed", async () => {
  const expectedHost = new URL(origin).host;
  const security = new ChinaRequestSecurity(
    origin,
    "fictional",
    randomBytes(32),
  );

  // Direct HTTPS matches
  const directReq = new Request(`${origin}/api/cn/auth/begin`, {
    method: "POST",
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
    },
  });
  expect(resolveChinaRequestOrigin(directReq, origin)).toBe(origin);
  expect(matchesChinaRequestOrigin(directReq, origin)).toBe(true);
  expect(() => security.requireOrigin(directReq)).not.toThrow();

  // Reverse proxy HTTP -> localhost with x-forwarded-proto + x-forwarded-host
  const proxyForwardedHostReq = new Request(
    "http://127.0.0.1:3000/api/cn/auth/begin",
    {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
        "x-forwarded-host": expectedHost,
      },
    },
  );
  expect(resolveChinaRequestOrigin(proxyForwardedHostReq, origin)).toBe(origin);
  expect(() => security.requireOrigin(proxyForwardedHostReq)).not.toThrow();

  // Reverse proxy HTTP with preserved Host header (e.g. cloudflared) and no x-forwarded-host
  const proxyHostHeaderReq = new Request(
    `http://${expectedHost}/api/cn/auth/begin`,
    {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "HTTPS",
        host: expectedHost,
      },
    },
  );
  expect(resolveChinaRequestOrigin(proxyHostHeaderReq, origin)).toBe(origin);
  expect(() => security.requireOrigin(proxyHostHeaderReq)).not.toThrow();

  // Cloudflare tunnel with cf-visitor JSON and loopback Host (127.0.0.1:3000)
  const cloudflaredLoopbackReq = new Request(
    "http://127.0.0.1:3000/api/cn/auth/begin",
    {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "cf-visitor": '{"scheme":"https"}',
        host: "127.0.0.1:3000",
      },
    },
  );
  expect(resolveChinaRequestOrigin(cloudflaredLoopbackReq, origin)).toBe(
    origin,
  );
  expect(() => security.requireOrigin(cloudflaredLoopbackReq)).not.toThrow();

  // Next.js standalone reconstructing https://127.0.0.1:3000 with loopback x-forwarded-host
  const nextStandaloneLoopbackHttpsReq = new Request(
    "https://127.0.0.1:3000/api/cn/auth/begin",
    {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "127.0.0.1:3000",
        host: "127.0.0.1:3000",
      },
    },
  );
  expect(
    resolveChinaRequestOrigin(nextStandaloneLoopbackHttpsReq, origin),
  ).toBe(origin);
  expect(() =>
    security.requireOrigin(nextStandaloneLoopbackHttpsReq),
  ).not.toThrow();

  // Diagnostic output reports structured rejectReason without leaking secrets
  const diag = inspectChinaRequestOrigin(
    new Request("https://evil.invalid/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
        "x-forwarded-host": expectedHost,
      },
    }),
    origin,
  );
  expect(diag.matched).toBe(false);
  expect(diag.rejectReason).toBe("non_loopback_https_mismatch");
  expect(diag.requestUrlOrigin).toBe("https://evil.invalid");
  expect(diag.hasXForwardedProto).toBe(true);
  expect(diag.hasXForwardedHost).toBe(true);

  // End-to-end auth begin handler accepts both forwarded-host and cloudflared loopback requests
  const f = chinaFixture();
  const beginRes = await f.handlers.begin(proxyForwardedHostReq);
  expect(beginRes.status).toBe(200);
  const cfBeginRes = await f.handlers.begin(cloudflaredLoopbackReq);
  expect(cfBeginRes.status).toBe(200);

  // Fail closed on missing/invalid/spoofed proxy headers or mismatched HTTPS origin
  const rejectedRequests: Request[] = [
    // Plain HTTP without x-forwarded-proto or cf-visitor
    new Request(`http://${expectedHost}/api/cn/auth/begin`, {
      method: "POST",
      headers: { origin, "sec-fetch-site": "same-origin", host: expectedHost },
    }),
    // Explicit x-forwarded-proto: http must NOT fall back to cf-visitor
    new Request("http://127.0.0.1:3000/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "http",
        "cf-visitor": '{"scheme":"https"}',
        host: "127.0.0.1:3000",
      },
    }),
    // cf-visitor with non-https scheme or extra keys
    new Request("http://127.0.0.1:3000/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "cf-visitor": '{"scheme":"http"}',
        host: "127.0.0.1:3000",
      },
    }),
    // Loopback proxy without Origin/Sec-Fetch-Site proof
    new Request("http://127.0.0.1:3000/api/cn/auth/begin", {
      method: "POST",
      headers: {
        "cf-visitor": '{"scheme":"https"}',
        host: "127.0.0.1:3000",
      },
    }),
    // Non-loopback foreign Host with cf-visitor must still be rejected
    new Request("http://127.0.0.1:3000/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "cf-visitor": '{"scheme":"https"}',
        host: "evil.invalid",
      },
    }),
    // Multi-value x-forwarded-proto
    new Request("http://127.0.0.1:3000/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https, http",
        "x-forwarded-host": expectedHost,
      },
    }),
    // Multi-value x-forwarded-host
    new Request("http://127.0.0.1:3000/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
        "x-forwarded-host": `evil.invalid, ${expectedHost}`,
      },
    }),
    // Mismatched x-forwarded-host must NOT fall back to host header
    new Request("http://127.0.0.1:3000/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "evil.invalid",
        host: expectedHost,
      },
    }),
    // Host injection attempt with path/userinfo
    new Request("http://127.0.0.1:3000/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
        "x-forwarded-host": `user@${expectedHost}`,
      },
    }),
    // Mismatched HTTPS origin must NOT be overridden by x-forwarded-host
    new Request("https://evil.invalid/api/cn/auth/begin", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
        "x-forwarded-host": expectedHost,
      },
    }),
  ];

  for (const badReq of rejectedRequests) {
    expect(resolveChinaRequestOrigin(badReq, origin)).toBeNull();
    expect(matchesChinaRequestOrigin(badReq, origin)).toBe(false);
    expect(() => security.requireOrigin(badReq)).toThrow("INVALID");
  }

  // CSRF headers remain strictly enforced even when reverse proxy headers match
  const missingOriginHeader = new Request(
    "http://127.0.0.1:3000/api/cn/auth/begin",
    {
      method: "POST",
      headers: {
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
        "x-forwarded-host": expectedHost,
      },
    },
  );
  expect(() => security.requireOrigin(missingOriginHeader)).toThrow("INVALID");

  const crossSiteFetch = new Request(
    "http://127.0.0.1:3000/api/cn/auth/begin",
    {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "cross-site",
        "x-forwarded-proto": "https",
        "x-forwarded-host": expectedHost,
      },
    },
  );
  expect(() => security.requireOrigin(crossSiteFetch)).toThrow("INVALID");
});
