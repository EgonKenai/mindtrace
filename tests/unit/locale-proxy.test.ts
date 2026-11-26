import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import { proxy, resolveRequestLocale } from "@/proxy";

describe("locale request resolution", () => {
  it("marks only the public demo and overwrites client-supplied bypass headers", () => {
    for (const [path, expected] of [
      ["/zh-CN/demo", "true"],
      ["/en/demo", "true"],
      ["/zh-CN/today", "false"],
    ]) {
      const response = proxy(
        new NextRequest(`http://localhost${path}`, {
          headers: { "x-mindtrace-public-demo": "true" },
        }),
      );
      expect(
        response.headers.get("x-middleware-request-x-mindtrace-public-demo"),
      ).toBe(expected);
    }
  });
  it("uses Simplified Chinese for the root and Chinese routes", () => {
    expect(resolveRequestLocale("/")).toBe("zh-CN");
    expect(resolveRequestLocale("/zh-CN/today")).toBe("zh-CN");
  });

  it("preserves English routes", () => {
    expect(resolveRequestLocale("/en/history")).toBe("en");
  });
});
