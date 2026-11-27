import { describe, expect, it, vi } from "vitest";

import * as reportAppRoute from "@/app/api/cn/reports/30-day/route";
import {
  CHINA_REPORT_MIN_ENTRY_DAYS,
  CHINA_REPORT_PROMPT_VERSION,
  CHINA_REPORT_SAFETY_POLICY_VERSION,
  type ChinaMonthlyReportRecord,
} from "@/lib/validation/china-reports-billing";
import {
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
import { userScopeSchema } from "@/server/data/contracts/shared";
import {
  handleChinaMonthlyReport,
  type ChinaMonthlyReportHttpDependencies,
  type ChinaMonthlyReportServicePort,
} from "@/server/reports/china-monthly-report-http";
import {
  buildSafeFallbackMonthlyReportContent,
  ChinaMonthlyReportError,
  type ChinaMonthlyReportGenerationResult,
  type ChinaMonthlyReportOverviewResult,
} from "@/server/reports/china-monthly-report-service";

const ORIGIN = "https://cn.mindtrace.example";
const SECRET_KEY = new Uint8Array(32).fill(9);
const FIXED_NOW_SECONDS = 1_795_680_000;
const scope = userScopeSchema.parse({ appUserId: "fictional-p2c-http-user" });
const trusted = { scope, timeZone: "Asia/Shanghai" };

function createSecurity(): ChinaRequestSecurity {
  return new ChinaRequestSecurity(
    ORIGIN,
    "cn-test",
    SECRET_KEY,
    () => FIXED_NOW_SECONDS,
  );
}

function makeSignedRequest(options: {
  readonly method?: string;
  readonly query?: string;
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly contentType?: string | null;
  readonly origin?: string | null;
  readonly fetchSite?: string | null;
  readonly includeCookie?: boolean;
  readonly includeCsrf?: boolean;
  readonly csrfOverride?: string;
  readonly security: ChinaRequestSecurity;
  readonly handle?: string;
}): Request {
  const method = options.method ?? "POST";
  const handle = options.handle ?? opaque();
  const headers = new Headers();

  if (method !== "GET" && options.contentType !== null) {
    headers.set("content-type", options.contentType ?? "application/json");
  }
  if (options.origin !== null) {
    headers.set("origin", options.origin ?? ORIGIN);
  }
  if (options.fetchSite !== null) {
    headers.set("sec-fetch-site", options.fetchSite ?? "same-origin");
  }
  if (options.includeCookie !== false) {
    headers.set("cookie", `${sessionCookie}=${handle}`);
  }
  if (method !== "GET" && options.includeCsrf !== false) {
    headers.set(
      "x-mindtrace-csrf",
      options.csrfOverride ?? options.security.csrf(handle, "session"),
    );
  }

  const queryString = options.query ? `?${options.query}` : "";
  const body =
    method === "GET"
      ? undefined
      : (options.rawBody ?? JSON.stringify(options.body ?? {}));

  return new Request(`${ORIGIN}/api/cn/reports/30-day${queryString}`, {
    method,
    headers,
    body,
  });
}

function sampleReportRecord(): ChinaMonthlyReportRecord {
  const statistics = {
    windowDays: 30 as const,
    periodStart: "2026-10-29",
    periodEnd: "2026-11-27",
    timeZone: "Asia/Shanghai",
    entryDayCount: 16,
    entryCount: 18,
    missingDayCount: 14,
    averages: {
      mood: 6.5,
      stress: 5.4,
      energy: 6.2,
      sleepHours: 7.2,
      sleepQuality: 6.6,
    },
    topStressTags: [{ tag: "work" as const, count: 6, avgStress: 6.8 }],
    correlations: [],
    methodOutcomes: [],
  };
  return {
    id: "rep-http-1",
    periodStart: "2026-10-29",
    periodEnd: "2026-11-27",
    timeZone: "Asia/Shanghai",
    status: "ready",
    entryDayCount: 16,
    entryCount: 18,
    statistics,
    content: buildSafeFallbackMonthlyReportContent(statistics, "zh-CN"),
    sourceType: "rules_fallback",
    safetyLabel: "safe_fallback",
    metadata: {
      sourceType: "rules_fallback",
      modelVersion: "unconfigured",
      promptVersion: CHINA_REPORT_PROMPT_VERSION,
      safetyPolicyVersion: CHINA_REPORT_SAFETY_POLICY_VERSION,
    },
    schemaVersion: 1,
    generatedAt: "2026-11-27T08:00:00.000Z",
    createdAt: "2026-11-27T08:00:00.000Z",
    updatedAt: "2026-11-27T08:00:00.000Z",
  };
}

function createDeps(
  overrides?: Partial<ChinaMonthlyReportServicePort>,
): ChinaMonthlyReportHttpDependencies {
  const report = sampleReportRecord();
  const overview: ChinaMonthlyReportOverviewResult = {
    featureEnabled: true,
    entitled: true,
    hasAiAccess: true,
    reports: [report],
  };
  const generation: ChinaMonthlyReportGenerationResult = {
    status: "ready",
    created: true,
    idempotentHit: false,
    reasonCodes: ["NORMAL_REPORT_GENERATED"],
    report,
    statistics: report.statistics,
    requiredDays: CHINA_REPORT_MIN_ENTRY_DAYS,
    remainingDaysNeeded: 0,
  };

  return {
    security: createSecurity(),
    access: vi.fn(async () => trusted),
    service: {
      getReportOverview: vi.fn(async () => overview),
      generateMonthlyReport: vi.fn(async () => generation),
      ...overrides,
    },
  };
}

describe("China 30-day monthly report HTTP adapter & route (offline)", () => {
  it("handles GET overview, query params, security headers, and rejects invalid GET requests", async () => {
    const deps = createDeps();

    // Valid GET without Origin header (standard browser GET behavior)
    const okRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "GET",
        origin: null,
        query: "limit=5&reportId=rep-http-1",
        security: deps.security,
      }),
      deps,
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    expect(okRes.headers.get("vary")).toBe("Cookie");
    expect(okRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(deps.service.getReportOverview).toHaveBeenCalledWith(trusted, {
      limit: 5,
      reportId: "rep-http-1",
    });

    // Missing session cookie -> 401
    const unauthRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "GET",
        origin: null,
        includeCookie: false,
        security: deps.security,
      }),
      deps,
    );
    expect(unauthRes.status).toBe(401);
    expect(await unauthRes.json()).toEqual({
      error: { code: "UNAUTHENTICATED" },
    });

    // Cross-site sec-fetch-site -> 400
    const crossSiteRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "GET",
        origin: null,
        fetchSite: "cross-site",
        security: deps.security,
      }),
      deps,
    );
    expect(crossSiteRes.status).toBe(400);

    // Unknown query parameter -> 400
    const badQueryRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "GET",
        origin: null,
        query: "userId=other-user",
        security: deps.security,
      }),
      deps,
    );
    expect(badQueryRes.status).toBe(400);
    expect(await badQueryRes.json()).toEqual({
      error: { code: "INVALID_REQUEST" },
    });
  });

  it("handles POST generation (201 created vs 200 idempotent/insufficient) and enforces Origin/CSRF/body validation", async () => {
    const deps = createDeps();

    const createdRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "POST",
        body: { periodEnd: "2026-11-27", locale: "zh-CN" },
        security: deps.security,
      }),
      deps,
    );
    expect(createdRes.status).toBe(201);
    expect(deps.service.generateMonthlyReport).toHaveBeenCalledWith(
      trusted,
      { periodEnd: "2026-11-27" },
      { locale: "zh-CN" },
    );

    // Idempotent hit returns 200
    const report = sampleReportRecord();
    const idempotentDeps = createDeps({
      generateMonthlyReport: vi.fn(async () => ({
        status: "ready" as const,
        created: false,
        idempotentHit: true,
        reasonCodes: ["IDEMPOTENT_EXISTING_REPORT"] as const,
        report,
        statistics: report.statistics,
        requiredDays: CHINA_REPORT_MIN_ENTRY_DAYS,
        remainingDaysNeeded: 0,
      })),
    });
    const hitRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "POST",
        body: {},
        security: idempotentDeps.security,
      }),
      idempotentDeps,
    );
    expect(hitRes.status).toBe(200);

    // Missing CSRF -> 400
    const noCsrfRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "POST",
        body: {},
        includeCsrf: false,
        security: deps.security,
      }),
      deps,
    );
    expect(noCsrfRes.status).toBe(400);

    // Wrong Origin -> 400
    const badOriginRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "POST",
        body: {},
        origin: "https://evil.example",
        security: deps.security,
      }),
      deps,
    );
    expect(badOriginRes.status).toBe(400);

    // Client-supplied userId in JSON body rejected by strict schema -> 400
    const unknownFieldRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "POST",
        body: { appUserId: "victim-user" },
        security: deps.security,
      }),
      deps,
    );
    expect(unknownFieldRes.status).toBe(400);

    // Unsupported HTTP method -> 405
    const methodRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "DELETE",
        security: deps.security,
      }),
      deps,
    );
    expect(methodRes.status).toBe(405);
    expect(methodRes.headers.get("allow")).toBe("GET, POST");
  });

  it("maps service errors to safe HTTP status codes without leaking internal messages", async () => {
    const cases: ReadonlyArray<
      readonly [ChinaMonthlyReportError["code"], number, string]
    > = [
      ["PRODUCT_ACCESS_REQUIRED", 403, "CONSENT_REQUIRED"],
      ["AI_CONSENT_REQUIRED", 403, "AI_CONSENT_REQUIRED"],
      ["FEATURE_DISABLED", 403, "FEATURE_DISABLED"],
      ["ENTITLEMENT_REQUIRED", 403, "ENTITLEMENT_REQUIRED"],
      ["NOT_FOUND", 404, "NOT_FOUND"],
      ["CONFLICT", 409, "CONFLICT"],
    ];

    for (const [serviceCode, expectedStatus, expectedHttpCode] of cases) {
      const deps = createDeps({
        generateMonthlyReport: vi.fn(async () => {
          throw new ChinaMonthlyReportError(serviceCode);
        }),
      });
      const res = await handleChinaMonthlyReport(
        makeSignedRequest({
          method: "POST",
          body: {},
          security: deps.security,
        }),
        deps,
      );
      expect(res.status).toBe(expectedStatus);
      expect(await res.json()).toEqual({
        error: { code: expectedHttpCode },
      });
    }

    // Unexpected internal error never echoes sensitive message
    const leakDeps = createDeps({
      generateMonthlyReport: vi.fn(async () => {
        throw new Error("SECRET_DB_PASSWORD_OR_JOURNAL_NOTE");
      }),
    });
    const leakRes = await handleChinaMonthlyReport(
      makeSignedRequest({
        method: "POST",
        body: {},
        security: leakDeps.security,
      }),
      leakDeps,
    );
    expect(leakRes.status).toBe(503);
    const bodyText = await leakRes.text();
    expect(bodyText).toBe('{"error":{"code":"UNAVAILABLE"}}');
    expect(bodyText).not.toContain("SECRET_DB_PASSWORD_OR_JOURNAL_NOTE");
  });

  it("fails closed with 404 on Next.js App Router GET/POST when China runtime is not enabled", async () => {
    const getRes = await reportAppRoute.GET(
      new Request(`${ORIGIN}/api/cn/reports/30-day`, { method: "GET" }),
    );
    expect(getRes.status).toBe(404);
    expect(await getRes.json()).toEqual({ error: { code: "NOT_FOUND" } });

    const postRes = await reportAppRoute.POST(
      new Request(`${ORIGIN}/api/cn/reports/30-day`, { method: "POST" }),
    );
    expect(postRes.status).toBe(404);
    expect(await postRes.json()).toEqual({ error: { code: "NOT_FOUND" } });
  });
});
