import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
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
  });
});
