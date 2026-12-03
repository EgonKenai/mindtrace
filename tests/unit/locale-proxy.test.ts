import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import { config, proxy, resolveRequestLocale } from "@/proxy";

describe("locale request resolution", () => {
  it("marks only the public demo and overwrites client-supplied bypass headers across all 5 locales", () => {
    for (const [path, expected] of [
      ["/zh-CN/demo", "true"],
      ["/en/demo", "true"],
      ["/ja/demo", "true"],
      ["/es/demo", "true"],
      ["/fr/demo", "true"],
      ["/zh-CN/today", "false"],
      ["/ja/history", "false"],
      ["/es/trends", "false"],
      ["/fr/settings", "false"],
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

  it("preserves English, Japanese, Spanish, and French routes and includes them in matcher", () => {
    expect(resolveRequestLocale("/en/history")).toBe("en");
    expect(resolveRequestLocale("/ja/history")).toBe("ja");
    expect(resolveRequestLocale("/es/trends")).toBe("es");
    expect(resolveRequestLocale("/fr/settings")).toBe("fr");
    expect(config.matcher).toEqual(
      expect.arrayContaining([
        "/",
        "/zh-CN/:path*",
        "/en/:path*",
        "/ja/:path*",
        "/es/:path*",
        "/fr/:path*",
      ]),
    );
  });
});
