import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { POST as exportRoutePost } from "@/app/api/cn/account/export/route";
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
  ChinaExportHttpError,
  handleChinaAccountExport,
  type AccountExportServicePort,
} from "@/server/export/china-export-http";
import {
  CHINA_EXPORT_FORMAT,
  CHINA_EXPORT_REGION,
  CHINA_EXPORT_SCHEMA_VERSION,
  ChinaExportSchemaError,
} from "@/server/export/china-export-schema";
import {
  ChinaExportService,
  ChinaExportServiceError,
  type VerifiedChinaExportPrincipal,
} from "@/server/export/china-export-service";
import type {
  ChinaExportRepository,
  ChinaExportSnapshot,
} from "@/server/export/postgres-export-repository";
import { chinaFixture } from "../fixtures/china-auth";

const ORIGIN = "https://cn.mindtrace.example";
const FIXED_NOW = new Date("2026-11-26T06:05:09.000Z");
const NOW_SECONDS = Math.floor(FIXED_NOW.getTime() / 1000);
const SCOPE: UserScope = {
  appUserId: appUserIdSchema.parse("01234567-89ab-4cde-8f01-23456789abcd"),
};

function createSnapshot(): ChinaExportSnapshot {
  return {
    account: {
      locale: "zh-CN",
      timeZone: "Asia/Shanghai",
      status: "active",
      displayName: "虚构测试用户",
      safetyRegion: "CN",
      adultConfirmedAt: { seconds: 1763625600, nanoseconds: 0 },
      createdAt: { seconds: 1763625300, nanoseconds: 0 },
      updatedAt: { seconds: 1764065730, nanoseconds: 0 },
    },
    productConsents: [
      {
        consentId: "2026-06-22-v1",
        privacyAccepted: true,
        privacyVersion: "2026-06-22-v1",
        productBoundaryAccepted: true,
        productBoundaryVersion: "2026-06-22-v1",
        locale: "zh-CN",
        acceptedAt: { seconds: 1763625600, nanoseconds: 0 },
      },
    ],
    aiConsents: [
      {
        consentId: "ai-processing-2026-06-25-v2",
        accepted: false,
        aiProcessingVersion: "2026-06-25-v2",
        locale: "zh-CN",
        decidedAt: { seconds: 1763717400, nanoseconds: 0 },
      },
    ],
    journalEntries: [
      {
        id: "entry-fictional-001",
        occurredAt: { seconds: 1764079200, nanoseconds: 0 },
        localDate: "2026-11-25",
        timeZone: "Asia/Shanghai",
        mood: 7,
        stress: 4,
        energy: 6,
        sleepHours: 7.5,
        sleepQuality: 8,
        eventTags: ["work"],
        note: "虚构测试记录：今天散步后感觉放松了一些。",
        revision: 1,
        createdAt: { seconds: 1764079260, nanoseconds: 0 },
        updatedAt: { seconds: 1764079260, nanoseconds: 0 },
      },
    ],
    feedbackEntries: [],
  };
}

function createFixture(
  principalOverrides: Partial<VerifiedChinaExportPrincipal> = {},
) {
  const security = new ChinaRequestSecurity(
    ORIGIN,
    "cn-test-deployment",
    new Uint8Array(32).fill(9),
    () => NOW_SECONDS,
  );
  const handle = opaque();
  const csrf = security.csrf(handle, "session");

  const repository: ChinaExportRepository = {
    readExportSnapshot: vi.fn(async () => createSnapshot()),
  };
  const service = new ChinaExportService({
    repository,
    now: () => FIXED_NOW,
  });

  const resolvePrincipal = vi.fn(
    async (): Promise<VerifiedChinaExportPrincipal> => ({
      scope: SCOPE,
      authenticatedAtSeconds: NOW_SECONDS - 60,
      ...principalOverrides,
    }),
  );

  const makeRequest = (
    body: unknown = {},
    overrides: {
      method?: string;
      origin?: string;
      secFetchSite?: string | null;
      csrfHeader?: string | null;
      cookieHeader?: string | null;
      contentType?: string;
      rawBody?: string | ReadableStream<Uint8Array>;
    } = {},
  ) => {
    const headers = new Headers();
    if (overrides.origin !== "") {
      headers.set("origin", overrides.origin ?? ORIGIN);
    }
    if (overrides.secFetchSite !== null) {
      headers.set("sec-fetch-site", overrides.secFetchSite ?? "same-origin");
    }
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
    const init: RequestInit & { duplex?: "half" } = {
      method,
      headers,
      body:
        method === "GET"
          ? undefined
          : (overrides.rawBody ?? JSON.stringify(body)),
    };
    if (overrides.rawBody instanceof ReadableStream) {
      init.duplex = "half";
    }
    return new Request(`${ORIGIN}/api/cn/account/export`, init);
  };

  return {
    security,
    handle,
    csrf,
    repository,
    service,
    resolvePrincipal,
    makeRequest,
  };
}

describe("handleChinaAccountExport (offline)", () => {
  it("exports JSON attachment with strict download and privacy headers", async () => {
    const { security, repository, service, resolvePrincipal, makeRequest } =
      createFixture();

    const response = await handleChinaAccountExport(
      makeRequest({ format: "json" }),
      {
        service,
        security,
        resolvePrincipal,
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="mindtrace-cn-export-2026-11-26T06-05-09Z.json"',
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("set-cookie")).toBeNull();

    const rawText = await response.text();
    expect(rawText).not.toContain(SCOPE.appUserId);
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      schemaVersion: CHINA_EXPORT_SCHEMA_VERSION,
      format: CHINA_EXPORT_FORMAT,
      region: CHINA_EXPORT_REGION,
      exportedAt: "2026-11-26T06:05:09.000Z",
    });
    expect(repository.readExportSnapshot).toHaveBeenCalledTimes(1);
    expect(repository.readExportSnapshot).toHaveBeenCalledWith(
      SCOPE,
      expect.any(AbortSignal),
    );
  });

  it("accepts empty JSON object body as default json export format", async () => {
    const { security, service, resolvePrincipal, makeRequest } =
      createFixture();

    const response = await handleChinaAccountExport(makeRequest({}), {
      service,
      security,
      resolvePrincipal,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain(
      'attachment; filename="mindtrace-cn-export-',
    );
  });

  it("enforces POST method, Origin/CSRF, session cookie, strict body schema, size cap, and timeout", async () => {
    const { security, repository, service, resolvePrincipal, makeRequest } =
      createFixture();
    const deps = { service, security, resolvePrincipal, bodyTimeoutMs: 25 };

    const getRes = await handleChinaAccountExport(
      makeRequest({}, { method: "GET" }),
      deps,
    );
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");
    expect(getRes.headers.get("cache-control")).toBe("private, no-store");
    expect(getRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await getRes.json()).toEqual({ error: { code: "INVALID_REQUEST" } });

    const badOrigin = await handleChinaAccountExport(
      makeRequest({}, { origin: "https://evil.example" }),
      deps,
    );
    expect(badOrigin.status).toBe(400);

    const crossSite = await handleChinaAccountExport(
      makeRequest({}, { secFetchSite: "cross-site" }),
      deps,
    );
    expect(crossSite.status).toBe(400);

    const noCookie = await handleChinaAccountExport(
      makeRequest({}, { cookieHeader: null }),
      deps,
    );
    expect(noCookie.status).toBe(401);
    expect(await noCookie.json()).toEqual({
      error: { code: "UNAUTHENTICATED" },
    });

    const badCsrf = await handleChinaAccountExport(
      makeRequest({}, { csrfHeader: "bad-csrf" }),
      deps,
    );
    expect(badCsrf.status).toBe(400);
    expect(resolvePrincipal).not.toHaveBeenCalled();

    const badContentType = await handleChinaAccountExport(
      makeRequest({}, { contentType: "text/plain" }),
      deps,
    );
    expect(badContentType.status).toBe(400);

    const extraField = await handleChinaAccountExport(
      makeRequest({ format: "json", appUserId: "spoofed-owner" }),
      deps,
    );
    expect(extraField.status).toBe(400);

    const wrongFormat = await handleChinaAccountExport(
      makeRequest({ format: "csv" }),
      deps,
    );
    expect(wrongFormat.status).toBe(400);

    const oversized = await handleChinaAccountExport(
      makeRequest({}, { rawBody: JSON.stringify({ pad: "a".repeat(2500) }) }),
      deps,
    );
    expect(oversized.status).toBe(400);

    const hangingStream = new ReadableStream<Uint8Array>({
      start() {
        // Intentionally never closes to trigger bounded body read timeout.
      },
    });
    const timedOut = await handleChinaAccountExport(
      makeRequest({}, { rawBody: hangingStream }),
      deps,
    );
    expect(timedOut.status).toBe(400);
    expect(await timedOut.json()).toEqual({
      error: { code: "INVALID_REQUEST" },
    });

    expect(repository.readExportSnapshot).not.toHaveBeenCalled();
  });

  it("blocks export when recent authentication has expired or is in the future", async () => {
    const expiredFixture = createFixture({
      authenticatedAtSeconds: NOW_SECONDS - 301,
    });
    const expiredRes = await handleChinaAccountExport(
      expiredFixture.makeRequest({}),
      {
        service: expiredFixture.service,
        security: expiredFixture.security,
        resolvePrincipal: expiredFixture.resolvePrincipal,
      },
    );
    expect(expiredRes.status).toBe(403);
    expect(await expiredRes.json()).toEqual({
      error: { code: "RECENT_AUTH_REQUIRED" },
    });
    expect(expiredFixture.repository.readExportSnapshot).not.toHaveBeenCalled();

    const futureFixture = createFixture({
      authenticatedAtSeconds: NOW_SECONDS + 10,
    });
    const futureRes = await handleChinaAccountExport(
      futureFixture.makeRequest({}),
      {
        service: futureFixture.service,
        security: futureFixture.security,
        resolvePrincipal: futureFixture.resolvePrincipal,
      },
    );
    expect(futureRes.status).toBe(403);
    expect(await futureRes.json()).toEqual({
      error: { code: "RECENT_AUTH_REQUIRED" },
    });
    expect(futureFixture.repository.readExportSnapshot).not.toHaveBeenCalled();
  });

  it("maps service, schema, auth, and unexpected errors safely without leaking secrets", async () => {
    const { security, resolvePrincipal, makeRequest } = createFixture();
    const mockService: AccountExportServicePort = {
      exportAccountData: vi.fn(),
    };
    const deps = { service: mockService, security, resolvePrincipal };

    const cases: Array<{
      error: unknown;
      expectedStatus: number;
      expectedCode: string;
    }> = [
      {
        error: new ChinaExportServiceError("ACCOUNT_NOT_ACTIVE"),
        expectedStatus: 403,
        expectedCode: "ACCOUNT_NOT_ACTIVE",
      },
      {
        error: new ChinaExportServiceError("ACCOUNT_NOT_FOUND"),
        expectedStatus: 404,
        expectedCode: "ACCOUNT_NOT_FOUND",
      },
      {
        error: new ChinaExportServiceError("EXPORT_LIMIT_EXCEEDED"),
        expectedStatus: 413,
        expectedCode: "EXPORT_LIMIT_EXCEEDED",
      },
      {
        error: new ChinaExportServiceError("EXPORT_PAYLOAD_TOO_LARGE"),
        expectedStatus: 413,
        expectedCode: "EXPORT_PAYLOAD_TOO_LARGE",
      },
      {
        error: new ChinaExportServiceError("FORBIDDEN_EXPORT_FIELD"),
        expectedStatus: 503,
        expectedCode: "UNAVAILABLE",
      },
      {
        error: new ChinaExportServiceError("INVALID_EXPORT_DATA"),
        expectedStatus: 503,
        expectedCode: "UNAVAILABLE",
      },
      {
        error: new ChinaExportSchemaError("EXPORT_PAYLOAD_TOO_LARGE"),
        expectedStatus: 413,
        expectedCode: "EXPORT_PAYLOAD_TOO_LARGE",
      },
      {
        error: new ChinaExportSchemaError("FORBIDDEN_EXPORT_FIELD"),
        expectedStatus: 503,
        expectedCode: "UNAVAILABLE",
      },
      {
        error: new Error(`secret=SYNTHETIC_SECRET user=${SCOPE.appUserId}`),
        expectedStatus: 503,
        expectedCode: "UNAVAILABLE",
      },
    ];

    for (const item of cases) {
      vi.mocked(mockService.exportAccountData).mockRejectedValueOnce(
        item.error,
      );
      const response = await handleChinaAccountExport(makeRequest({}), deps);
      expect(response.status).toBe(item.expectedStatus);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: { code: item.expectedCode } });
      expect(text).not.toContain("SYNTHETIC_SECRET");
      expect(text).not.toContain(SCOPE.appUserId);
    }

    resolvePrincipal.mockRejectedValueOnce(
      new ChinaExportHttpError("UNAUTHENTICATED"),
    );
    const unauth = await handleChinaAccountExport(makeRequest({}), deps);
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toEqual({
      error: { code: "UNAUTHENTICATED" },
    });

    // Rejects unsafe filename to prevent Content-Disposition header injection.
    vi.mocked(mockService.exportAccountData).mockResolvedValueOnce({
      filename: 'evil"\r\nX-Injected: 1.json',
      contentType: "application/json; charset=utf-8",
      document: {} as never,
      json: "{}",
      byteLength: 2,
    });
    const badFilenameRes = await handleChinaAccountExport(
      makeRequest({}),
      deps,
    );
    expect(badFilenameRes.status).toBe(503);
    expect(await badFilenameRes.json()).toEqual({
      error: { code: "UNAVAILABLE" },
    });
  });

  it("enforces server-only and keeps China export HTTP isolated from global Firebase and worker modules", () => {
    const httpSource = readFileSync(
      "src/server/export/china-export-http.ts",
      "utf8",
    );
    expect(httpSource.startsWith('import "server-only";')).toBe(true);
    expect(httpSource).not.toContain("firebase");
    expect(httpSource).not.toContain("cloudbase-cam-v3");
    expect(httpSource).not.toContain("deletion-worker-service");

    const routeSource = readFileSync(
      "src/app/api/cn/account/export/route.ts",
      "utf8",
    );
    expect(routeSource).not.toContain("firebase");
    expect(routeSource).not.toContain("cloudbase-cam-v3");
    expect(routeSource).not.toContain("deletion-worker-service");
  });
});

describe("Next.js /api/cn/account/export route (offline)", () => {
  const ROUTE_ORIGIN = "https://127.0.0.1:9443";
  let removeRuntime: (() => void) | undefined;

  afterEach(() => {
    removeRuntime?.();
    removeRuntime = undefined;
    vi.unstubAllEnvs();
  });

  function setupRouteRuntime(authenticatedAt = "2026-11-26 06:04:00+00") {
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
      absoluteExpiresAt: "2026-11-27 06:05:09+00",
      idleExpiresAt: "2026-11-26 07:05:09+00",
    });

    const repository: ChinaExportRepository = {
      readExportSnapshot: vi.fn(async () => createSnapshot()),
    };
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    removeRuntime = installChinaLocalRuntime({
      flow,
      origin: ROUTE_ORIGIN,
      recordConsent: vi.fn().mockResolvedValue(undefined),
      export: {
        service,
      },
    });

    const handle = opaque();
    const csrf = flow.security.csrf(handle, "session");
    const callRoute = (body: unknown = {}, origin = ROUTE_ORIGIN) =>
      exportRoutePost(
        new Request(`${origin}/api/cn/account/export`, {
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
      );

    return { repository, sessionReadSpy, callRoute };
  }

  it("returns 404 when China local runtime or export capability is not installed", async () => {
    const response = await exportRoutePost(
      new Request(`${ROUTE_ORIGIN}/api/cn/account/export`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.json()).toEqual({ error: { code: "NOT_FOUND" } });
  });

  it("downloads export JSON through runtime session verification and sets proof header", async () => {
    const { repository, callRoute } = setupRouteRuntime();

    const response = await callRoute({ format: "json" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-mindtrace-test-runtime")).toBeTruthy();
    expect(response.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="mindtrace-cn-export-2026-11-26T06-05-09Z.json"',
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(repository.readExportSnapshot).toHaveBeenCalledTimes(1);

    const parsed = JSON.parse(await response.text()) as {
      journalEntries: Array<{ id: string }>;
    };
    expect(parsed.journalEntries).toHaveLength(1);
    expect(parsed.journalEntries[0].id).toBe("entry-fictional-001");
  });

  it("rejects mismatched URL origin, stale auth, and rejected session reads", async () => {
    const { sessionReadSpy, callRoute } = setupRouteRuntime(
      "2026-11-26 05:55:00+00",
    );

    const badOrigin = await callRoute({}, "https://evil.invalid");
    expect(badOrigin.status).toBe(400);

    const staleAuth = await callRoute({});
    expect(staleAuth.status).toBe(403);
    expect(await staleAuth.json()).toEqual({
      error: { code: "RECENT_AUTH_REQUIRED" },
    });

    sessionReadSpy.mockRejectedValueOnce(new SessionStorageError("REJECTED"));
    const rejected = await callRoute({});
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toEqual({
      error: { code: "UNAUTHENTICATED" },
    });
  });
});
