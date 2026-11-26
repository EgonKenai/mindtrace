import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { readChinaAuthJson } from "@/server/auth/china/body";
import { PostgresEmailRateLimiter } from "@/server/auth/china/rate-limiter";
import { ChinaRequestSecurity } from "@/server/auth/china/security";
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
