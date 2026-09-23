import { describe, expect, it } from "vitest";

import {
  feedbackSurveyUrl,
  getMarketConfig,
  resolveAppMarket,
} from "@/config/market";

describe("market configuration", () => {
  it("defaults this branch to the China market", () => {
    expect(resolveAppMarket(undefined)).toBe("cn");
    expect(getMarketConfig(undefined)).toMatchObject({
      market: "cn",
      defaultLocale: "zh-CN",
      defaultTimeZone: "Asia/Shanghai",
      feedbackSurveyEnabled: true,
    });
  });

  it("keeps a global preset available", () => {
    expect(getMarketConfig("global")).toMatchObject({
      market: "global",
      defaultLocale: "en",
      defaultTimeZone: "UTC",
      feedbackSurveyEnabled: false,
    });
  });

  it("keeps the survey URL in one configuration module", () => {
    expect(feedbackSurveyUrl).toBe("https://example.com/mindtrace-feedback");
  });

  it("rejects unknown market values", () => {
    expect(() => resolveAppMarket("unknown")).toThrow(
      "APP_MARKET must be either global or cn.",
    );
  });
});
