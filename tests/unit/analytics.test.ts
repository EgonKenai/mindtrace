import { describe, expect, it, vi } from "vitest";
import {
  analyticsConfig,
  deletionContactEmail,
} from "@/features/analytics/server-config";
import {
  connectAnalytics,
  trackAnalytics,
  stopAnalytics,
} from "@/features/analytics/events";
import { lockedConfig } from "@/features/analytics/posthog";
describe("global analytics boundary", () => {
  it.each([
    {},
    { APP_MARKET: "cn" },
    { APP_MARKET: "global", AUTH_PROVIDER: "cloudbase" },
    { APP_MARKET: "global", DATA_BACKEND: "postgres" },
  ])("fails closed %j", (env) => {
    expect(
      analyticsConfig({
        POSTHOG_ENABLED: "true",
        ANALYTICS_DELETION_PRIVACY_EMAIL: "privacy@example.test",
        POSTHOG_PROJECT_KEY: "phc_fictional",
        ...env,
      }),
    ).toBeNull();
  });
  it("accepts only explicit global + Firebase + Firestore + public key", () => {
    expect(
      analyticsConfig({
        APP_MARKET: "global",
        POSTHOG_ENABLED: "true",
        ANALYTICS_DELETION_PRIVACY_EMAIL: "privacy@example.test",
        POSTHOG_PROJECT_KEY: "phc_fictional",
      }),
    ).toEqual({ key: "phc_fictional" });
    expect(
      analyticsConfig({
        APP_MARKET: "global",
        POSTHOG_ENABLED: "true",
        ANALYTICS_DELETION_PRIVACY_EMAIL: "privacy@example.test",
        POSTHOG_PROJECT_KEY: "364088",
      }),
    ).toBeNull();
  });
  it.each([undefined, "false", "TRUE", "1", ""])(
    "requires exact runtime true: %s",
    (value) => {
      expect(
        analyticsConfig({
          POSTHOG_ENABLED: value,
          APP_MARKET: "global",
          POSTHOG_PROJECT_KEY: "phc_fictional",
        }),
      ).toBeNull();
    },
  );
  it("business operations survive analytics failure and never buffer", () => {
    trackAnalytics("signup_completed");
    const send = vi.fn(() => {
      throw new Error("offline");
    });
    connectAnalytics(send, send);
    expect(() => trackAnalytics("journal_created")).not.toThrow();
    expect(() => stopAnalytics()).not.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
    connectAnalytics();
  });
  it("locks SDK automation and profiles off", () => {
    expect(lockedConfig.person_profiles).toBe("never");
    expect(lockedConfig.advanced_disable_flags).toBe(true);
    expect(lockedConfig.disable_persistence).toBe(true);
    expect(lockedConfig.capture_exceptions).toBe(false);
  });
});

it("dedicated privacy email is optional, global-only and rejects mailto injection", () => {
  const base = {
    APP_MARKET: "global",
    ANALYTICS_DELETION_PRIVACY_EMAIL: "privacy@example.test",
  };
  expect(deletionContactEmail(base)).toBe("privacy@example.test");
  expect(deletionContactEmail({ ...base, APP_MARKET: "cn" })).toBeUndefined();
  expect(deletionContactEmail({ APP_MARKET: "global" })).toBeUndefined();
  for (const value of [
    "",
    "privacy@example.test?body=secret",
    "privacy@example.test\r\nBcc:x@example.test",
    "not-an-email",
  ])
    expect(
      deletionContactEmail({
        ...base,
        ANALYTICS_DELETION_PRIVACY_EMAIL: value,
      }),
    ).toBeUndefined();
});

it("never enables collection before dedicated intake is configured", () => {
  expect(
    analyticsConfig({
      APP_MARKET: "global",
      POSTHOG_ENABLED: "true",
      POSTHOG_PROJECT_KEY: "phc_fictional",
    }),
  ).toBeNull();
});
