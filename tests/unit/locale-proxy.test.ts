import { describe, expect, it } from "vitest";

import { resolveRequestLocale } from "@/proxy";

describe("locale request resolution", () => {
  it("uses Simplified Chinese for the root and Chinese routes", () => {
    expect(resolveRequestLocale("/")).toBe("zh-CN");
    expect(resolveRequestLocale("/zh-CN/today")).toBe("zh-CN");
  });

  it("preserves English routes", () => {
    expect(resolveRequestLocale("/en/history")).toBe("en");
  });
});
