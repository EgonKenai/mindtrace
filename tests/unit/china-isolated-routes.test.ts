import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { chinaFixture } from "../fixtures/china-auth";
import { createIsolatedChinaAuth } from "@/server/auth/china/factory";
import {
  installChinaLocalRuntime,
  getChinaLocalRuntime,
} from "@/server/auth/china/local-runtime";
import { chinaRoute } from "@/server/auth/china/route-adapter";
import { chinaPageAccess } from "@/server/auth/china/page-access";
import { sessionCookie } from "@/server/auth/china/security";
import {
  CONSENT_VERSIONS,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";
let remove: (() => void) | undefined;
afterEach(() => {
  remove?.();
  remove = undefined;
  vi.unstubAllEnvs();
});
function setup() {
  vi.stubEnv("AUTH_PROVIDER", "cloudbase");
  vi.stubEnv("DATA_BACKEND", "postgres");
  vi.stubEnv("MINDTRACE_CN_LOCAL_TEST", "1");
  const f = chinaFixture(),
    origin = "https://127.0.0.1:9443",
    flow = createIsolatedChinaAuth({ ...f.options, origin });
  const recordConsent = vi.fn().mockResolvedValue(undefined);
  remove = installChinaLocalRuntime({ flow, origin, recordConsent });
  const req = (
    action: string,
    body?: unknown,
    cookie?: string,
    csrf?: string,
  ) =>
    new Request(`${origin}/api/cn/auth/${action}`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
        ...(csrf ? { "x-mindtrace-csrf": csrf } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  return { ...f, flow, req, recordConsent };
}
it("default Firebase deployment and absent runtime deny routes before any provider access", async () => {
  expect(getChinaLocalRuntime()).toBeNull();
  expect(
    (await chinaRoute(new Request("https://localhost"), "begin")).status,
  ).toBe(404);
  expect(await chinaPageAccess("login")).toEqual({ kind: "disabled" });
});
it.each(["AUTH_PROVIDER", "DATA_BACKEND", "MINDTRACE_CN_LOCAL_TEST"])(
  "configuration %s cannot silently select a different authentication system",
  async (key) => {
    const f = setup();
    vi.stubEnv(key, "wrong");
    expect(getChinaLocalRuntime()).toBeNull();
    expect((await chinaRoute(f.req("begin"), "begin")).status).toBe(404);
    expect(f.transport).not.toHaveBeenCalled();
  },
);
it("anonymous, invalid and Firebase-only cookies never authorize onboarding or protected pages", async () => {
  setup();
  expect(await chinaPageAccess("overview")).toMatchObject({
    kind: "redirect",
    to: "/cn/auth/login",
  });
  expect(
    await chinaPageAccess("onboarding", "invalid-firebase-token"),
  ).toMatchObject({ kind: "redirect" });
  expect(await chinaPageAccess("login", "expired")).toMatchObject({
    kind: "allowed",
  });
});
it("complete mock request flow stays within China namespace; consent uses verified owner and CSRF", async () => {
  const f = setup();
  const begin = await chinaRoute(f.req("begin"), "begin"),
    csrf = (await begin.json()).csrf,
    pre = begin.headers.getSetCookie()[0].split(";")[0];
  const sent = await chinaRoute(
    f.req(
      "send",
      {
        email: "fictional@example.invalid",
        intent: "signup",
        defaults: { locale: "zh-CN", timeZone: "Asia/Shanghai" },
      },
      pre,
      csrf,
    ),
    "send",
  );
  const challenge = (await sent.json()).challenge;
  const verified = await chinaRoute(
    f.req("verify", { challenge, code: "123456" }, pre, csrf),
    "verify",
  );
  expect(verified.status).toBe(200);
  const c = verified.headers
      .getSetCookie()
      .find((v) => v.startsWith(sessionCookie + "="))!
      .split(";")[0],
    handle = c.slice(c.indexOf("=") + 1),
    sessionCsrf = (await verified.json()).csrf;
  expect(await chinaPageAccess("login", handle)).toMatchObject({
    to: "/cn/auth/onboarding",
  });
  expect(await chinaPageAccess("overview", handle)).toMatchObject({
    to: "/cn/auth/onboarding",
  });
  const consent = {
    adultConfirmed: true,
    privacyAccepted: true,
    productBoundaryAccepted: true,
    aiProcessingAccepted: false,
    locale: "zh-CN",
    timeZone: "Asia/Shanghai",
  };
  expect(
    (await chinaRoute(f.req("consent", consent, c), "consent")).status,
  ).toBe(400);
  expect(f.recordConsent).not.toHaveBeenCalled();
  expect(
    (
      await chinaRoute(
        f.req("consent", { ...consent, appUserId: "forged" }, c, sessionCsrf),
        "consent",
      )
    ).status,
  ).toBe(400);
  expect(
    (await chinaRoute(f.req("consent", consent, c, sessionCsrf), "consent"))
      .status,
  ).toBe(200);
  expect(f.recordConsent.mock.calls[0][0]).toEqual({
    appUserId: [...f.snapshots.keys()][0],
  });
  const ready = [...f.snapshots.values()][0];
  ready.account!.adultConfirmedAt = { seconds: 1, nanoseconds: 0 };
  ready.productConsent = {
    consentId: CURRENT_PRODUCT_CONSENT_ID,
    privacyAccepted: true,
    privacyVersion: CONSENT_VERSIONS.privacy,
    productBoundaryAccepted: true,
    productBoundaryVersion: CONSENT_VERSIONS.productBoundary,
    acceptedAt: { seconds: 1, nanoseconds: 0 },
    locale: "zh-CN",
  };
  expect(await chinaPageAccess("onboarding", handle)).toMatchObject({
    to: "/cn/auth/today",
  });
  expect(await chinaPageAccess("login", handle)).toMatchObject({
    to: "/cn/auth/today",
  });
  expect(await chinaPageAccess("register", handle)).toMatchObject({
    to: "/cn/auth/today",
  });
  expect(await chinaPageAccess("overview", handle)).toMatchObject({
    kind: "allowed",
  });
  const snapshot = [...f.snapshots.values()][0];
  snapshot.account!.status = "deletion_requested";
  expect(await chinaPageAccess("overview", handle)).toMatchObject({
    to: "/cn/auth/login",
  });
});
it("new namespaces inherit only root layout, never Firebase-specific header or guard", () => {
  for (const file of [
    "src/app/cn/auth/layout.tsx",
    "src/features/china-auth/page.tsx",
    "src/server/auth/china/route-adapter.ts",
  ]) {
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("SiteHeader");
    expect(text).not.toContain("auth/session");
    // The explicitly isolated journal destination is now allowed; every legacy
    // Today destination remains forbidden, including dynamically built paths.
    expect(text.replaceAll('"/cn/auth/today"', '""')).not.toContain("/today");
  }
  const proxy = readFileSync("src/proxy.ts", "utf8");
  expect(proxy).not.toContain("/cn/");
});
it("test runtime cannot be installed against a public host or HTTP origin", () => {
  const f = setup();
  remove!();
  remove = undefined;
  for (const origin of ["http://127.0.0.1:9443", "https://public.invalid"]) {
    expect(() =>
      installChinaLocalRuntime({
        flow: f.flow,
        origin,
        recordConsent: f.recordConsent,
      }),
    ).toThrow("CN_LOCAL_RUNTIME_REJECTED");
  }
});
