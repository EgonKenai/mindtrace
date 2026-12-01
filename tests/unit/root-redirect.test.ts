import { describe, expect, it, vi } from "vitest";

import { resolveRootRedirectPath } from "@/server/root-redirect";

describe("root path / redirect resolution (offline)", () => {
  it("redirects / to /cn when APP_MARKET === cn and user is unauthenticated", async () => {
    const checkChinaAccess = vi.fn();
    const target = await resolveRootRedirectPath("cn", {
      getSessionHandle: async () => undefined,
      checkChinaAccess,
    });
    expect(target).toBe("/cn");
    expect(checkChinaAccess).not.toHaveBeenCalled();
  });

  it("redirects / directly to /cn/auth/today when APP_MARKET === cn and user has active CN session", async () => {
    const checkChinaAccess = vi.fn(async () => ({
      kind: "redirect" as const,
      to: "/cn/auth/today",
    }));
    const target = await resolveRootRedirectPath("cn", {
      getSessionHandle: async () => "synthetic-session-handle",
      checkChinaAccess,
    });
    expect(target).toBe("/cn/auth/today");
    expect(checkChinaAccess).toHaveBeenCalledWith(
      "login",
      "synthetic-session-handle",
    );
  });

  it("redirects / to /cn/auth/onboarding when APP_MARKET === cn and logged-in user has not finished onboarding", async () => {
    const checkChinaAccess = vi.fn(async () => ({
      kind: "redirect" as const,
      to: "/cn/auth/onboarding",
    }));
    const target = await resolveRootRedirectPath("cn", {
      getSessionHandle: async () => "synthetic-onboarding-handle",
      checkChinaAccess,
    });
    expect(target).toBe("/cn/auth/onboarding");
  });

  it("falls back to /cn when APP_MARKET === cn and session cookie is expired or invalid", async () => {
    const checkChinaAccess = vi.fn(async () => ({
      kind: "allowed" as const,
      authenticated: false,
    }));
    const target = await resolveRootRedirectPath("cn", {
      getSessionHandle: async () => "expired-session-handle",
      checkChinaAccess,
    });
    expect(target).toBe("/cn");
  });

  it("preserves international root redirect behavior when APP_MARKET is not cn", async () => {
    const getSessionHandle = vi.fn();
    const checkChinaAccess = vi.fn();

    expect(
      await resolveRootRedirectPath("global", {
        getSessionHandle,
        checkChinaAccess,
      }),
    ).toBe("/en");

    expect(
      await resolveRootRedirectPath(undefined, {
        getSessionHandle,
        checkChinaAccess,
      }),
    ).toBe("/zh-CN");

    expect(getSessionHandle).not.toHaveBeenCalled();
    expect(checkChinaAccess).not.toHaveBeenCalled();
  });
});
