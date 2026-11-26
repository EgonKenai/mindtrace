import { describe, expect, it } from "vitest";
import { createDemoRateLimiter } from "@/server/ai/demo-rate-limit";

describe("anonymous demo server budget", () => {
  it("caps concurrent requests and releases slots idempotently", () => {
    const limiter = createDemoRateLimiter(() => 0);
    const first = limiter.acquire()!;
    const second = limiter.acquire()!;
    expect(limiter.acquire()).toBeNull();
    first();
    first();
    const third = limiter.acquire()!;
    expect(third).toBeTypeOf("function");
    expect(limiter.acquire()).toBeNull();
    second();
    third();
  });
  it("keeps a server budget independent of cookies and resets after ten minutes", () => {
    let now = 0;
    const limiter = createDemoRateLimiter(() => now);
    for (let index = 0; index < 20; index += 1) limiter.acquire()!();
    expect(limiter.acquire()).toBeNull();
    now = 600000;
    expect(limiter.acquire()).toBeTypeOf("function");
  });
});
