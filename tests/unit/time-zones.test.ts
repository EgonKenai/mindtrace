import { describe, expect, it } from "vitest";

import {
  formatTimeZoneLabel,
  getOnboardingTimeZones,
  resolveInitialTimeZone,
} from "@/i18n/time-zones";

describe("onboarding time zones", () => {
  it("prefers a detected browser time zone", () => {
    expect(resolveInitialTimeZone("Asia/Tokyo", "Asia/Shanghai")).toBe(
      "Asia/Tokyo",
    );
  });

  it("falls back to the configured China-market time zone", () => {
    expect(resolveInitialTimeZone(undefined, "Asia/Shanghai")).toBe(
      "Asia/Shanghai",
    );
  });

  it("keeps internal identifiers while presenting friendly labels", () => {
    expect(getOnboardingTimeZones("Asia/Shanghai")[0]).toBe("Asia/Shanghai");
    expect(formatTimeZoneLabel("Asia/Shanghai", "zh-CN")).toBe(
      "中国标准时间（UTC+8）",
    );
    expect(formatTimeZoneLabel("Asia/Tokyo", "en")).toBe(
      "Japan Standard Time (UTC+9)",
    );
  });
});
