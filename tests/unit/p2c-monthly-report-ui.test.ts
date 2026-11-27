import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  ChinaMonthlyReportClientError,
  ChinaMonthlyReportView,
  loadChinaMonthlyReportOverview,
  mapMonthlyReportErrorMessage,
  requestChinaMonthlyReportGeneration,
  type ChinaMonthlyReportOverviewPayload,
} from "@/features/china-journal/monthly-report-panel";
import { cnMonthlyReport as t } from "@/i18n/messages/cn-monthly-report";
import {
  CHINA_REPORT_MIN_ENTRY_DAYS,
  CHINA_REPORT_PROMPT_VERSION,
  CHINA_REPORT_SAFETY_POLICY_VERSION,
  type ChinaMonthlyReportRecord,
} from "@/lib/validation/china-reports-billing";
import { buildSafeFallbackMonthlyReportContent } from "@/server/reports/china-monthly-report-service";

function makeSampleReport(): ChinaMonthlyReportRecord {
  const statistics = {
    windowDays: 30 as const,
    periodStart: "2026-10-29",
    periodEnd: "2026-11-27",
    timeZone: "Asia/Shanghai",
    entryDayCount: 16,
    entryCount: 19,
    missingDayCount: 14,
    averages: {
      mood: 6.4,
      stress: 5.1,
      energy: 6.2,
      sleepHours: 7.3,
      sleepQuality: null,
    },
    topStressTags: [{ tag: "work" as const, count: 6, avgStress: 6.7 }],
    correlations: [
      {
        pairKey: "sleep_hours_vs_mood" as const,
        sampleCount: 16,
        direction: "positive" as const,
        strength: "moderate" as const,
        nonCausalNote: "统计关联仅反映记录共变，相关性不代表因果关系。",
      },
    ],
    methodOutcomes: [
      {
        suggestionKey: "brief_walk",
        triedCount: 3,
        skippedCount: 0,
        avgHelpfulness: 4.3,
        evidenceLevel: "helpful" as const,
      },
    ],
  };

  return {
    id: "rep-ui-1",
    periodStart: "2026-10-29",
    periodEnd: "2026-11-27",
    timeZone: "Asia/Shanghai",
    status: "ready",
    entryDayCount: 16,
    entryCount: 19,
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

const noop = () => {};

describe("P2-C China 30-day monthly report UI & client helpers (offline)", () => {
  it("maps API error codes to localized Chinese copy and executes CSRF-protected POST generation", async () => {
    expect(mapMonthlyReportErrorMessage("FEATURE_DISABLED")).toBe(
      t.errors.FEATURE_DISABLED,
    );
    expect(mapMonthlyReportErrorMessage("ENTITLEMENT_REQUIRED")).toBe(
      t.errors.ENTITLEMENT_REQUIRED,
    );
    expect(mapMonthlyReportErrorMessage("AI_CONSENT_REQUIRED")).toBe(
      t.errors.AI_CONSENT_REQUIRED,
    );
    expect(mapMonthlyReportErrorMessage("UNKNOWN_CODE")).toBe(
      t.errors.UNAVAILABLE,
    );

    const overviewData: ChinaMonthlyReportOverviewPayload = {
      featureEnabled: true,
      entitled: true,
      hasAiAccess: true,
      reports: [],
    };
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === "/api/cn/reports/30-day" && init?.method === "GET") {
        return Response.json({ data: overviewData }, { status: 200 });
      }
      if (url === "/api/cn/auth/session" && init?.method === "POST") {
        return Response.json(
          { csrf: "fictional-csrf-token", hasProductAccess: true },
          { status: 200 },
        );
      }
      if (url === "/api/cn/reports/30-day" && init?.method === "POST") {
        const headers = new Headers(init.headers);
        expect(headers.get("x-mindtrace-csrf")).toBe("fictional-csrf-token");
        return Response.json(
          { error: { code: "ENTITLEMENT_REQUIRED" } },
          { status: 403 },
        );
      }
      throw new Error(`UNEXPECTED_FETCH:${url}`);
    });

    const loaded = await loadChinaMonthlyReportOverview(fetchMock);
    expect(loaded).toEqual(overviewData);

    await expect(
      requestChinaMonthlyReportGeneration({ locale: "zh-CN" }, fetchMock),
    ).rejects.toMatchObject({
      name: "ChinaMonthlyReportClientError",
      code: "ENTITLEMENT_REQUIRED",
    } satisfies Partial<ChinaMonthlyReportClientError>);
  });

  it("renders feature-disabled, entitlement-required, and ai-consent-required gates while keeping safety resources visible", () => {
    const disabledHtml = renderToStaticMarkup(
      React.createElement(ChinaMonthlyReportView, {
        loading: false,
        generating: false,
        errorCode: null,
        overview: {
          featureEnabled: false,
          entitled: false,
          hasAiAccess: false,
          reports: [],
        },
        generationResult: null,
        selectedReportId: null,
        onRetry: noop,
        onGenerate: noop,
        onSelectReport: noop,
      }),
    );
    expect(disabledHtml).toContain(t.statusBanners.featureDisabled);
    expect(disabledHtml).toContain("/cn/safety");
    expect(disabledHtml).not.toContain("/zh-CN/safety");
    expect(disabledHtml).not.toContain(t.generateButton);

    const noEntitlementHtml = renderToStaticMarkup(
      React.createElement(ChinaMonthlyReportView, {
        loading: false,
        generating: false,
        errorCode: null,
        overview: {
          featureEnabled: true,
          entitled: false,
          hasAiAccess: true,
          reports: [],
        },
        generationResult: null,
        selectedReportId: null,
        onRetry: noop,
        onGenerate: noop,
        onSelectReport: noop,
      }),
    );
    expect(noEntitlementHtml).toContain(t.statusBanners.entitlementRequired);
    expect(noEntitlementHtml).toContain("/cn/safety");
    expect(noEntitlementHtml).not.toContain("/zh-CN/safety");
    expect(noEntitlementHtml).not.toContain(t.generateButton);

    const noAiConsentHtml = renderToStaticMarkup(
      React.createElement(ChinaMonthlyReportView, {
        loading: false,
        generating: false,
        errorCode: null,
        overview: {
          featureEnabled: true,
          entitled: true,
          hasAiAccess: false,
          reports: [],
        },
        generationResult: null,
        selectedReportId: null,
        onRetry: noop,
        onGenerate: noop,
        onSelectReport: noop,
      }),
    );
    expect(noAiConsentHtml).toContain(t.statusBanners.aiConsentRequired);
    expect(noAiConsentHtml).not.toContain(t.generateButton);
  });

  it("renders insufficient_data state (< 14 days) with remaining days needed and link to today", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChinaMonthlyReportView, {
        loading: false,
        generating: false,
        errorCode: null,
        overview: {
          featureEnabled: true,
          entitled: true,
          hasAiAccess: true,
          reports: [],
        },
        generationResult: {
          status: "insufficient_data",
          created: false,
          idempotentHit: false,
          reasonCodes: ["INSUFFICIENT_DATA"],
          report: null,
          statistics: {
            windowDays: 30,
            periodStart: "2026-10-29",
            periodEnd: "2026-11-27",
            timeZone: "Asia/Shanghai",
            entryDayCount: 5,
            entryCount: 6,
            missingDayCount: 25,
            averages: {
              mood: 6.0,
              stress: 5.0,
              energy: 6.0,
              sleepHours: 7.0,
              sleepQuality: 6.0,
            },
            topStressTags: [],
            correlations: [],
            methodOutcomes: [],
          },
          requiredDays: CHINA_REPORT_MIN_ENTRY_DAYS,
          remainingDaysNeeded: 9,
        },
        selectedReportId: null,
        onRetry: noop,
        onGenerate: noop,
        onSelectReport: noop,
      }),
    );

    expect(html).toContain(t.insufficientData.title);
    expect(html).toContain("14");
    expect(html).toContain("还差 9 天");
    expect(html).toContain("/cn/auth/today");
  });

  it("renders full 30-day report sections, non-causal & non-crisis disclaimers, and keeps China UI isolated from Firebase", () => {
    const report = makeSampleReport();
    const html = renderToStaticMarkup(
      React.createElement(ChinaMonthlyReportView, {
        loading: false,
        generating: false,
        errorCode: null,
        overview: {
          featureEnabled: true,
          entitled: true,
          hasAiAccess: true,
          reports: [report],
        },
        generationResult: null,
        selectedReportId: report.id,
        onRetry: noop,
        onGenerate: noop,
        onSelectReport: noop,
      }),
    );

    expect(html).toContain("2026-10-29 ~ 2026-11-27");
    expect(html).toContain(t.sections.safeFallbackBadge);
    expect(html).toContain("—");
    expect(html).toContain("样本数：16 个有效记录日");
    expect(html).toContain("相关性不代表因果关系");
    expect(html).toContain(t.sections.nextMonthGoalsTitle);
    expect(html).toContain(t.sections.copingCardTitle);
    expect(html).toContain("不替代危机干预计划");
    expect(html).toContain("不构成任何医疗诊断");

    // Static isolation guard: no Firebase/Firestore or dangerouslySetInnerHTML, and CN links stay within /cn/*.
    for (const relPath of [
      "src/app/cn/auth/reports/30-day/page.tsx",
      "src/features/china-journal/monthly-report-panel.tsx",
      "src/i18n/messages/cn-monthly-report.ts",
    ]) {
      const source = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
      expect(source).not.toMatch(/firebase|firestore|dangerouslySetInnerHTML/i);
      expect(source).not.toContain("/zh-CN/");
    }

    const cnLayoutSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/cn/auth/layout.tsx"),
      "utf8",
    );
    expect(cnLayoutSource).toContain('href="/cn/safety"');
    expect(cnLayoutSource).toContain('href="/cn/privacy"');
  });
});
