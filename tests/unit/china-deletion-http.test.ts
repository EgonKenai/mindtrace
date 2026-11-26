import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { POST as deletionRoutePost } from "@/app/api/cn/account/deletion/[action]/route";
import {
  ChinaAccountDeletionSection,
  ChinaDeletionClientError,
  cancelAccountDeletion,
  fetchAccountDeletionStatus,
  mapDeletionErrorMessage,
  requestAccountDeletion,
} from "@/features/china-auth/panel";
import { cnAuth } from "@/i18n/messages/cn-auth";
import { createIsolatedChinaAuth } from "@/server/auth/china/factory";
import { installChinaLocalRuntime } from "@/server/auth/china/local-runtime";
import {
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
import { SessionStorageError } from "@/server/auth/storage/model";
import {
  appUserIdSchema,
  type UserScope,
} from "@/server/data/contracts/shared";
import {
  ChinaDeletionHttpError,
  handleChinaAccountDeletion,
  type AccountDeletionGatewayPort,
  type VerifiedDeletionPrincipal,
} from "@/server/deletion/china-deletion-http";
import { DeletionRepositoryError } from "@/server/deletion/postgres-deletion-repository";
import { chinaFixture } from "../fixtures/china-auth";

const ORIGIN = "https://cn.mindtrace.example";
const NOW_SECONDS = 1_795_651_200;
const DELETION_ID = "11111111-2222-4333-8444-555555555555";
const SCOPE: UserScope = {
  appUserId: appUserIdSchema.parse("01234567-89ab-4cde-8f01-23456789abcd"),
};

function createFixture(
  principalOverrides: Partial<VerifiedDeletionPrincipal> = {},
) {
  const security = new ChinaRequestSecurity(
    ORIGIN,
    "cn-test-deployment",
    new Uint8Array(32).fill(7),
    () => NOW_SECONDS,
  );
  const handle = opaque();
  const csrf = security.csrf(handle, "session");

  const gateway: AccountDeletionGatewayPort = {
    requestDeletion: vi.fn(async () => ({
      deletionId: DELETION_ID,
      state: "requested" as const,
      requestedAt: "2026-11-26 03:00:00+00",
      scheduledAt: "2026-12-26 03:00:00+00",
      taskVersion: "1",
    })),
    cancelDeletion: vi.fn(async () => ({
      deletionId: DELETION_ID,
      state: "cancelled" as const,
      cancelledAt: "2026-11-26 03:05:00+00",
      taskVersion: "2",
    })),
    getAccountDeletionStatus: vi.fn(async () => ({
      hasActiveRequest: true as const,
      deletionId: DELETION_ID,
      state: "requested" as const,
      requestedAt: "2026-11-26 03:00:00+00",
      scheduledAt: "2026-12-26 03:00:00+00",
      taskVersion: "1",
      canCancel: true,
    })),
  };

  const resolvePrincipal = vi.fn(
    async (): Promise<VerifiedDeletionPrincipal> => ({
      scope: SCOPE,
      authenticatedAtSeconds: NOW_SECONDS - 60,
      ...principalOverrides,
    }),
  );

  const makeRequest = (
    action: string,
    body: unknown = {},
    overrides: {
      method?: string;
      origin?: string;
      csrfHeader?: string | null;
      cookieHeader?: string | null;
      contentType?: string;
      rawBody?: string;
    } = {},
  ) => {
    const headers = new Headers();
    if (overrides.origin !== "") {
      headers.set("origin", overrides.origin ?? ORIGIN);
    }
    headers.set("sec-fetch-site", "same-origin");
    if (overrides.csrfHeader !== null) {
      headers.set("x-mindtrace-csrf", overrides.csrfHeader ?? csrf);
    }
    if (overrides.cookieHeader !== null) {
      headers.set(
        "cookie",
        overrides.cookieHeader ?? `${sessionCookie}=${handle}`,
      );
    }
    if (overrides.contentType !== "") {
      headers.set("content-type", overrides.contentType ?? "application/json");
    }
    const method = overrides.method ?? "POST";
    return new Request(`${ORIGIN}/api/cn/account/deletion/${action}`, {
      method,
      headers,
      body:
        method === "GET"
          ? undefined
          : (overrides.rawBody ?? JSON.stringify(body)),
    });
  };

  return { security, handle, csrf, gateway, resolvePrincipal, makeRequest };
}

describe("handleChinaAccountDeletion (offline)", () => {
  it("returns deletion status with no-store headers even when auth is older than recent-auth window", async () => {
    const { security, gateway, resolvePrincipal, makeRequest } = createFixture({
      authenticatedAtSeconds: NOW_SECONDS - 3600,
    });

    const response = await handleChinaAccountDeletion(
      makeRequest("status", {}),
      "status",
      {
        gateway,
        security,
        resolvePrincipal,
        nowSeconds: () => NOW_SECONDS,
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toMatchObject({
      data: {
        hasActiveRequest: true,
        deletionId: DELETION_ID,
        canCancel: true,
      },
    });
    expect(gateway.getAccountDeletionStatus).toHaveBeenCalledWith(SCOPE);
  });

  it("requests deletion after recent auth + double confirmation and clears session cookie", async () => {
    const { security, gateway, resolvePrincipal, makeRequest } =
      createFixture();

    const response = await handleChinaAccountDeletion(
      makeRequest("request", { confirmPermanentDeletion: true }),
      "request",
      {
        gateway,
        security,
        resolvePrincipal,
        nowSeconds: () => NOW_SECONDS,
      },
    );

    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBe(
      `${sessionCookie}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
    );
    expect(await response.json()).toEqual({
      data: {
        deletionId: DELETION_ID,
        state: "requested",
        requestedAt: "2026-11-26 03:00:00+00",
        scheduledAt: "2026-12-26 03:00:00+00",
        taskVersion: "1",
      },
    });
    expect(gateway.requestDeletion).toHaveBeenCalledWith(SCOPE);
  });

  it("blocks request and cancel when recent authentication has expired", async () => {
    const { security, gateway, resolvePrincipal, makeRequest } = createFixture({
      authenticatedAtSeconds: NOW_SECONDS - 301,
    });

    const reqRes = await handleChinaAccountDeletion(
      makeRequest("request", { confirmPermanentDeletion: true }),
      "request",
      {
        gateway,
        security,
        resolvePrincipal,
        nowSeconds: () => NOW_SECONDS,
      },
    );
    expect(reqRes.status).toBe(403);
    expect(await reqRes.json()).toEqual({
      error: { code: "RECENT_AUTH_REQUIRED" },
    });

    const cancelRes = await handleChinaAccountDeletion(
      makeRequest("cancel", { deletionId: DELETION_ID }),
      "cancel",
      {
        gateway,
        security,
        resolvePrincipal,
        nowSeconds: () => NOW_SECONDS,
      },
    );
    expect(cancelRes.status).toBe(403);
    expect(await cancelRes.json()).toEqual({
      error: { code: "RECENT_AUTH_REQUIRED" },
    });

    expect(gateway.requestDeletion).not.toHaveBeenCalled();
    expect(gateway.cancelDeletion).not.toHaveBeenCalled();
  });

  it("cancels deletion during cooling-off after recent auth with valid UUID", async () => {
    const { security, gateway, resolvePrincipal, makeRequest } =
      createFixture();

    const response = await handleChinaAccountDeletion(
      makeRequest("cancel", { deletionId: DELETION_ID }),
      "cancel",
      {
        gateway,
        security,
        resolvePrincipal,
        nowSeconds: () => NOW_SECONDS,
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        deletionId: DELETION_ID,
        state: "cancelled",
        cancelledAt: "2026-11-26 03:05:00+00",
        taskVersion: "2",
      },
    });
    expect(gateway.cancelDeletion).toHaveBeenCalledWith(SCOPE, DELETION_ID);
  });

  it("enforces method, action allowlist, Origin/CSRF, strict body schema, and body size cap", async () => {
    const { security, gateway, resolvePrincipal, makeRequest } =
      createFixture();
    const deps = {
      gateway,
      security,
      resolvePrincipal,
      nowSeconds: () => NOW_SECONDS,
    };

    expect(
      (
        await handleChinaAccountDeletion(
          makeRequest("unknown", {}),
          "unknown",
          deps,
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await handleChinaAccountDeletion(
          makeRequest("status", {}, { method: "GET" }),
          "status",
          deps,
        )
      ).status,
    ).toBe(405);

    expect(
      (
        await handleChinaAccountDeletion(
          makeRequest("status", {}, { origin: "https://evil.example" }),
          "status",
          deps,
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await handleChinaAccountDeletion(
          makeRequest("status", {}, { csrfHeader: "bad-csrf" }),
          "status",
          deps,
        )
      ).status,
    ).toBe(400);
    expect(resolvePrincipal).not.toHaveBeenCalled();

    // Extra field (client-supplied appUserId) rejected strictly.
    expect(
      (
        await handleChinaAccountDeletion(
          makeRequest("request", {
            confirmPermanentDeletion: true,
            appUserId: "spoofed-owner",
          }),
          "request",
          deps,
        )
      ).status,
    ).toBe(400);

    // Oversized body (>2KB) rejected before gateway.
    expect(
      (
        await handleChinaAccountDeletion(
          makeRequest(
            "status",
            {},
            { rawBody: JSON.stringify({ x: "a".repeat(3000) }) },
          ),
          "status",
          deps,
        )
      ).status,
    ).toBe(400);

    expect(gateway.requestDeletion).not.toHaveBeenCalled();
    expect(gateway.getAccountDeletionStatus).not.toHaveBeenCalled();
  });

  it("maps repository and auth errors cleanly without leaking internal details", async () => {
    const { security, gateway, resolvePrincipal, makeRequest } =
      createFixture();
    const deps = {
      gateway,
      security,
      resolvePrincipal,
      nowSeconds: () => NOW_SECONDS,
    };

    vi.mocked(gateway.requestDeletion).mockRejectedValueOnce(
      new DeletionRepositoryError("TASK_ALREADY_ACTIVE"),
    );
    const conflict = await handleChinaAccountDeletion(
      makeRequest("request", { confirmPermanentDeletion: true }),
      "request",
      deps,
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({
      error: { code: "DELETION_ALREADY_REQUESTED" },
    });

    vi.mocked(gateway.cancelDeletion).mockRejectedValueOnce(
      new DeletionRepositoryError("CANCEL_CONFLICT"),
    );
    const cancelConflict = await handleChinaAccountDeletion(
      makeRequest("cancel", { deletionId: DELETION_ID }),
      "cancel",
      deps,
    );
    expect(cancelConflict.status).toBe(409);
    expect(await cancelConflict.json()).toEqual({
      error: { code: "DELETION_CANCEL_CONFLICT" },
    });

    resolvePrincipal.mockRejectedValueOnce(
      new ChinaDeletionHttpError("UNAUTHENTICATED"),
    );
    const unauth = await handleChinaAccountDeletion(
      makeRequest("status", {}),
      "status",
      deps,
    );
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toEqual({
      error: { code: "UNAUTHENTICATED" },
    });

    vi.mocked(gateway.getAccountDeletionStatus).mockRejectedValueOnce(
      new Error(`secret=SYNTHETIC_SECRET user=${SCOPE.appUserId}`),
    );
    const internal = await handleChinaAccountDeletion(
      makeRequest("status", {}),
      "status",
      deps,
    );
    expect(internal.status).toBe(503);
    const bodyText = await internal.text();
    expect(JSON.parse(bodyText)).toEqual({ error: { code: "UNAVAILABLE" } });
    expect(bodyText).not.toContain("SYNTHETIC_SECRET");
    expect(bodyText).not.toContain(SCOPE.appUserId);
  });

  it("enforces server-only and never imports CAM V3 credentials or worker modules", () => {
    const source = readFileSync(
      "src/server/deletion/china-deletion-http.ts",
      "utf8",
    );
    expect(source.startsWith('import "server-only";')).toBe(true);
    expect(source).not.toContain("cloudbase-cam-v3");
    expect(source).not.toContain("deletion-worker-service");
    expect(source).not.toContain("PostgresDeletionWorkerRepository");

    const routeSource = readFileSync(
      "src/app/api/cn/account/deletion/[action]/route.ts",
      "utf8",
    );
    expect(routeSource).not.toContain("firebase");
    expect(routeSource).not.toContain("cloudbase-cam-v3");
    expect(routeSource).not.toContain("deletion-worker-service");

    const panelSource = readFileSync(
      "src/features/china-auth/panel.tsx",
      "utf8",
    );
    expect(panelSource).not.toContain("firebase");
    expect(panelSource).not.toContain("@/server/");
    expect(panelSource).not.toContain("cloudbase-cam-v3");
  });
});

describe("Next.js /api/cn/account/deletion/[action] route (offline)", () => {
  const ROUTE_ORIGIN = "https://127.0.0.1:9443";
  let removeRuntime: (() => void) | undefined;

  afterEach(() => {
    removeRuntime?.();
    removeRuntime = undefined;
    vi.unstubAllEnvs();
  });

  function setupRouteRuntime(authenticatedAt = "2026-11-26 02:59:00+00") {
    vi.stubEnv("AUTH_PROVIDER", "cloudbase");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("MINDTRACE_CN_LOCAL_TEST", "1");

    const fixture = chinaFixture();
    const flow = createIsolatedChinaAuth({
      ...fixture.options,
      origin: ROUTE_ORIGIN,
    });
    const sessionReadSpy = vi.spyOn(flow.sessions, "read").mockResolvedValue({
      appUserId: SCOPE.appUserId,
      subject: "synthetic-subject",
      issuer: fixture.options.config.issuer,
      environmentId: fixture.options.config.environmentId,
      clientId: fixture.options.config.clientId,
      sessionId: "22222222-3333-4444-8555-666666666666",
      identityId: "33333333-4444-4555-8666-777777777777",
      version: "1",
      authenticatedAt,
      absoluteExpiresAt: "2026-11-27 03:00:00+00",
      idleExpiresAt: "2026-11-26 04:00:00+00",
    });

    const { gateway } = createFixture();
    const nowSeconds = Math.floor(
      Date.parse("2026-11-26T03:00:00.000Z") / 1000,
    );

    removeRuntime = installChinaLocalRuntime({
      flow,
      origin: ROUTE_ORIGIN,
      recordConsent: vi.fn().mockResolvedValue(undefined),
      deletion: {
        gateway,
        nowSeconds: () => nowSeconds,
      },
    });

    const handle = opaque();
    const csrf = flow.security.csrf(handle, "session");
    const callRoute = (
      action: string,
      body: unknown = {},
      origin = ROUTE_ORIGIN,
    ) =>
      deletionRoutePost(
        new Request(`${origin}/api/cn/account/deletion/${action}`, {
          method: "POST",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            cookie: `${sessionCookie}=${handle}`,
            "x-mindtrace-csrf": csrf,
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ action }) },
      );

    return { gateway, sessionReadSpy, callRoute };
  }

  it("returns 404 when China local runtime or deletion capability is not installed", async () => {
    const response = await deletionRoutePost(
      new Request(`${ROUTE_ORIGIN}/api/cn/account/deletion/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      { params: Promise.resolve({ action: "status" }) },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "NOT_FOUND" } });
  });

  it("mounts status, request, and cancel through runtime session verification and sets proof header", async () => {
    const { gateway, callRoute } = setupRouteRuntime();

    const statusRes = await callRoute("status", {});
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get("x-mindtrace-test-runtime")).toBeTruthy();
    expect(await statusRes.json()).toMatchObject({
      data: { hasActiveRequest: true, deletionId: DELETION_ID },
    });

    const requestRes = await callRoute("request", {
      confirmPermanentDeletion: true,
    });
    expect(requestRes.status).toBe(201);
    expect(requestRes.headers.get("set-cookie")).toContain(
      `${sessionCookie}=;`,
    );
    expect(gateway.requestDeletion).toHaveBeenCalledWith(SCOPE);

    const cancelRes = await callRoute("cancel", { deletionId: DELETION_ID });
    expect(cancelRes.status).toBe(200);
    expect(gateway.cancelDeletion).toHaveBeenCalledWith(SCOPE, DELETION_ID);
  });

  it("rejects mismatched URL origin, stale auth, and rejected session reads", async () => {
    const { sessionReadSpy, callRoute } = setupRouteRuntime(
      "2026-11-26 02:50:00+00",
    );

    const badOrigin = await callRoute("status", {}, "https://evil.invalid");
    expect(badOrigin.status).toBe(400);

    const staleReq = await callRoute("request", {
      confirmPermanentDeletion: true,
    });
    expect(staleReq.status).toBe(403);
    expect(await staleReq.json()).toEqual({
      error: { code: "RECENT_AUTH_REQUIRED" },
    });

    sessionReadSpy.mockRejectedValueOnce(new SessionStorageError("REJECTED"));
    const rejected = await callRoute("status", {});
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toEqual({
      error: { code: "UNAUTHENTICATED" },
    });
  });
});

describe("ChinaAccountDeletionSection UI & client helpers (offline)", () => {
  it("fetches CSRF token and calls status, request, and cancel endpoints with strict payloads", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url === "/api/cn/auth/session") {
          return Response.json({ csrf: "synthetic-csrf-token" });
        }
        if (url === "/api/cn/account/deletion/status") {
          return Response.json({ data: { hasActiveRequest: false } });
        }
        if (url === "/api/cn/account/deletion/request") {
          return Response.json(
            {
              data: {
                deletionId: DELETION_ID,
                state: "requested",
                requestedAt: "2026-11-26 03:00:00+00",
                scheduledAt: "2026-12-26 03:00:00+00",
                taskVersion: "1",
              },
            },
            { status: 201 },
          );
        }
        if (url === "/api/cn/account/deletion/cancel") {
          return Response.json({
            data: {
              deletionId: DELETION_ID,
              state: "cancelled",
              cancelledAt: "2026-11-26 03:05:00+00",
              taskVersion: "2",
            },
          });
        }
        return new Response(null, { status: 404 });
      },
    ) as unknown as typeof fetch;

    expect(await fetchAccountDeletionStatus(mockFetch)).toEqual({
      hasActiveRequest: false,
    });
    expect(await requestAccountDeletion(mockFetch)).toMatchObject({
      deletionId: DELETION_ID,
      state: "requested",
    });
    expect(await cancelAccountDeletion(DELETION_ID, mockFetch)).toMatchObject({
      deletionId: DELETION_ID,
      state: "cancelled",
    });

    const deletionCalls = calls.filter((c) =>
      c.url.startsWith("/api/cn/account/deletion/"),
    );
    expect(deletionCalls).toHaveLength(3);
    expect(deletionCalls[0].init?.body).toBe("{}");
    expect(deletionCalls[1].init?.body).toBe(
      JSON.stringify({ confirmPermanentDeletion: true }),
    );
    expect(deletionCalls[2].init?.body).toBe(
      JSON.stringify({ deletionId: DELETION_ID }),
    );
    for (const call of deletionCalls) {
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.cache).toBe("no-store");
      expect(
        (call.init?.headers as Record<string, string>)["x-mindtrace-csrf"],
      ).toBe("synthetic-csrf-token");
    }
  });

  it("maps API error codes to Simplified Chinese messages without leaking raw errors", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/cn/auth/session") {
        return Response.json({ csrf: "synthetic-csrf-token" });
      }
      return Response.json(
        { error: { code: "RECENT_AUTH_REQUIRED" } },
        { status: 403 },
      );
    }) as unknown as typeof fetch;

    await expect(requestAccountDeletion(mockFetch)).rejects.toEqual(
      new ChinaDeletionClientError("RECENT_AUTH_REQUIRED"),
    );
    expect(mapDeletionErrorMessage("RECENT_AUTH_REQUIRED")).toBe(
      cnAuth.deletion.errors.RECENT_AUTH_REQUIRED,
    );
    expect(mapDeletionErrorMessage("DELETION_CANCEL_CONFLICT")).toBe(
      cnAuth.deletion.errors.DELETION_CANCEL_CONFLICT,
    );
    expect(mapDeletionErrorMessage("UNKNOWN_CODE")).toBe(
      cnAuth.deletion.errors.UNAVAILABLE,
    );
  });

  it("renders Simplified Chinese copy for idle, cancellable cooling-off, and non-cancellable states", () => {
    const idleHtml = renderToStaticMarkup(
      createElement(ChinaAccountDeletionSection, {
        initialStatus: { hasActiveRequest: false },
      }),
    );
    expect(idleHtml).toContain(cnAuth.deletion.title);
    expect(idleHtml).toContain(cnAuth.deletion.confirmLabel);
    expect(idleHtml).toContain(cnAuth.deletion.requestButton);
    expect(idleHtml).toContain("disabled");

    const cancellableHtml = renderToStaticMarkup(
      createElement(ChinaAccountDeletionSection, {
        initialStatus: {
          hasActiveRequest: true,
          deletionId: DELETION_ID,
          state: "requested",
          requestedAt: "2026-11-26 03:00:00+00",
          scheduledAt: "2026-12-26 03:00:00+00",
          taskVersion: "1",
          canCancel: true,
        },
      }),
    );
    expect(cancellableHtml).toContain(cnAuth.deletion.activeTitle);
    expect(cancellableHtml).toContain(cnAuth.deletion.states.requested);
    expect(cancellableHtml).toContain(cnAuth.deletion.cancelButton);
    expect(cancellableHtml).toContain("2026-12-26 03:00:00+00");

    const lockedHtml = renderToStaticMarkup(
      createElement(ChinaAccountDeletionSection, {
        initialStatus: {
          hasActiveRequest: true,
          deletionId: DELETION_ID,
          state: "processing",
          requestedAt: "2026-11-26 03:00:00+00",
          scheduledAt: "2026-12-26 03:00:00+00",
          taskVersion: "2",
          canCancel: false,
        },
      }),
    );
    expect(lockedHtml).toContain(cnAuth.deletion.states.processing);
    expect(lockedHtml).toContain(cnAuth.deletion.cannotCancelHint);
    expect(lockedHtml).not.toContain(cnAuth.deletion.cancelButton);
  });
});
