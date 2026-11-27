import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  buildMonthlyReportPeriodKey,
  canTransitionMonthlyReportStatus,
  CHINA_P2C_TABLES,
  CHINA_P2C_USER_OWNED_TABLES,
  CHINA_REPORT_FEATURE_FLAG_KEY,
  CHINA_REPORT_MIN_ENTRY_DAYS,
  CHINA_REPORT_PROMPT_VERSION,
  CHINA_REPORT_SAFETY_POLICY_VERSION,
  chinaExportMonthlyReportSchema,
  chinaFeatureFlagRecordSchema,
  chinaMonthlyReportContentSchema,
  chinaMonthlyReportProviderInputSchema,
  chinaMonthlyReportRecordSchema,
  chinaMonthlyReportStatisticsSchema,
  chinaUserEntitlementsSchema,
  isEntitlementActive,
  type BillingProvider,
} from "@/lib/validation/china-reports-billing";
import { assertNoForbiddenExportKeys } from "@/server/export/china-export-schema";

const readMigration = (name: string) =>
  readFileSync(`db/postgres/migrations/${name}`, "utf8");

const up = readMigration("0009_reports_entitlements_feature_flags.up.sql");
const down = readMigration("0009_reports_entitlements_feature_flags.down.sql");
const compact = (value: string) =>
  value.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");

const sampleStatistics = {
  windowDays: 30 as const,
  periodStart: "2026-10-29",
  periodEnd: "2026-11-27",
  timeZone: "Asia/Shanghai",
  entryDayCount: 18,
  entryCount: 22,
  missingDayCount: 12,
  averages: {
    mood: 6.4,
    stress: 5.8,
    energy: 6.1,
    sleepHours: 7.2,
    sleepQuality: 6.5,
  },
  topStressTags: [{ tag: "work" as const, count: 11, avgStress: 7.1 }],
  correlations: [
    {
      pairKey: "sleep_hours_vs_mood" as const,
      sampleCount: 18,
      direction: "positive" as const,
      strength: "moderate" as const,
      nonCausalNote: "样本数为 18 天，相关性不代表因果关系。",
    },
  ],
  methodOutcomes: [
    {
      suggestionKey: "short_walk",
      triedCount: 4,
      skippedCount: 1,
      avgHelpfulness: 4.25,
      evidenceLevel: "helpful" as const,
    },
  ],
};

const sampleContent = {
  overview: "最近 30 天内共记录 18 天（22 条），整体情绪与精力存在温和波动。",
  recurringStressors: [
    {
      label: "工作日节奏偏紧",
      observation: "带工作标签的记录中平均压力偏高，仅供参考。",
      relatedTags: ["work" as const],
    },
  ],
  possibleAssociations: [
    {
      title: "睡眠时长与次日情绪可能一起变化",
      description: "在 18 个有记录日期中两者呈正向共变趋势，仅供参考。",
      sampleCount: 18,
      nonCausalDisclaimer: "相关性仅反映统计共现，不构成因果结论。",
    },
  ],
  triedMethodsSummary: {
    triedMethods: ["短时间散步（尝试 4 次）"],
    potentiallyHelpful: ["短时间散步（4 次反馈平均 4.25 分）"],
    unhelpfulOrInsufficient: ["睡前放下手机（样本不足，暂无法判断）"],
  },
  nextMonthGoals: [
    {
      title: "保留每日一次短散步",
      action: "在忙碌间隙安排 10 分钟安全散步，可随时暂停。",
      riskLevel: "low" as const,
      pausable: true as const,
    },
    {
      title: "固定睡前缓冲 15 分钟",
      action: "尝试睡前减少屏幕刺激，不追求连续打卡。",
      riskLevel: "low" as const,
      pausable: true as const,
    },
    {
      title: "每周记录一次压力复盘",
      action: "用 3 分钟写下本周一件可控小事，随时可跳过。",
      riskLevel: "low" as const,
      pausable: true as const,
    },
  ],
  personalCopingCard: {
    helpfulMethods: ["10 分钟短散步", "喝一杯温水并离开屏幕 5 分钟"],
    trustedSupportReminders: ["在感到负荷过重时，给可信任的朋友发一条简短消息"],
    groundingSteps: ["放慢呼吸节奏 3 次", "写下一件此刻能做的小事"],
    nonCrisisDisclaimer:
      "本应对卡片仅整理你个人记录的日常自助方式，不替代危机计划或专业医疗帮助。",
    isCrisisPlan: false as const,
  },
  nonMedicalDisclaimer:
    "本报告仅供个人自我观察与反思参考，不构成医疗诊断、治疗或用药建议。",
};

describe("P2-C domain contracts, billing boundary, and 30-day report schemas", () => {
  it("validates feature flags, entitlements, active window, and BillingProvider contract", () => {
    const flag = chinaFeatureFlagRecordSchema.parse({
      flagKey: CHINA_REPORT_FEATURE_FLAG_KEY,
      enabled: false,
      rolloutPercent: 0,
      description: "30-day report gate",
      schemaVersion: 1,
      createdAt: "2026-11-27T01:00:00.000000Z",
      updatedAt: "2026-11-27T01:00:00.000000Z",
    });
    expect(flag.enabled).toBe(false);

    const activeEntitlement = chinaUserEntitlementsSchema.parse({
      provider: "test",
      features: { report30Day: true },
      validUntil: "2026-12-31T00:00:00.000000Z",
      reason: "controlled test fixture",
      schemaVersion: 1,
      createdAt: "2026-11-27T01:00:00.000000Z",
      updatedAt: "2026-11-27T01:00:00.000000Z",
    });
    expect(
      isEntitlementActive(
        activeEntitlement,
        "report30Day",
        new Date("2026-11-27T02:00:00.000Z"),
      ),
    ).toBe(true);
    expect(
      isEntitlementActive(
        activeEntitlement,
        "report30Day",
        new Date("2027-01-01T00:00:00.000Z"),
      ),
    ).toBe(false);
    expect(
      isEntitlementActive(
        null,
        "report30Day",
        new Date("2026-11-27T02:00:00Z"),
      ),
    ).toBe(false);

    // Compile-time + runtime check that BillingProvider stays decoupled from concrete test providers.
    const stubProvider: BillingProvider = {
      providerName: "test",
      async getEntitlements() {
        return activeEntitlement;
      },
    };
    expect(stubProvider.providerName).toBe("test");
  });

  it("enforces 30-day span, 14-day threshold, 3 low-risk goals, non-crisis coping card, and zero-PII provider input", () => {
    expect(
      chinaMonthlyReportStatisticsSchema.safeParse(sampleStatistics).success,
    ).toBe(true);

    // Correlation below min sample threshold (7) cannot claim direction/strength.
    expect(
      chinaMonthlyReportStatisticsSchema.safeParse({
        ...sampleStatistics,
        correlations: [
          {
            pairKey: "stress_vs_mood",
            sampleCount: 5,
            direction: "negative",
            strength: "weak",
            nonCausalNote: "相关性不等于因果。",
          },
        ],
      }).success,
    ).toBe(false);

    // Exactly 3 low-risk goals required; coping card cannot claim to be a crisis plan.
    expect(
      chinaMonthlyReportContentSchema.safeParse(sampleContent).success,
    ).toBe(true);
    expect(
      chinaMonthlyReportContentSchema.safeParse({
        ...sampleContent,
        nextMonthGoals: sampleContent.nextMonthGoals.slice(0, 2),
      }).success,
    ).toBe(false);
    expect(
      chinaMonthlyReportContentSchema.safeParse({
        ...sampleContent,
        personalCopingCard: {
          ...sampleContent.personalCopingCard,
          isCrisisPlan: true,
        },
      }).success,
    ).toBe(false);

    // Zero-PII provider input rejects raw note or uid.
    expect(
      chinaMonthlyReportProviderInputSchema.safeParse({
        locale: "zh-CN",
        statistics: sampleStatistics,
        system: {
          contractVersion: "1",
          task: "monthly_30_day_report",
          nonMedicalBoundary: true,
          aggregatedStatisticsOnly: true,
        },
      }).success,
    ).toBe(true);
    expect(
      chinaMonthlyReportProviderInputSchema.safeParse({
        locale: "zh-CN",
        statistics: sampleStatistics,
        note: "绝不允许传入日记正文",
        system: {
          contractVersion: "1",
          task: "monthly_30_day_report",
          nonMedicalBoundary: true,
          aggregatedStatisticsOnly: true,
        },
      }).success,
    ).toBe(false);

    const readyReport = chinaMonthlyReportRecordSchema.parse({
      id: "rep-2026-11-27",
      periodStart: "2026-10-29",
      periodEnd: "2026-11-27",
      timeZone: "Asia/Shanghai",
      status: "ready",
      entryDayCount: 18,
      entryCount: 22,
      statistics: sampleStatistics,
      content: sampleContent,
      sourceType: "ai_generated",
      safetyLabel: "low_risk",
      metadata: {
        sourceType: "qwen",
        modelVersion: "qwen-plus",
        promptVersion: CHINA_REPORT_PROMPT_VERSION,
        safetyPolicyVersion: CHINA_REPORT_SAFETY_POLICY_VERSION,
      },
      schemaVersion: 1,
      generatedAt: "2026-11-27T02:00:00.000000Z",
      createdAt: "2026-11-27T01:59:55.000000Z",
      updatedAt: "2026-11-27T02:00:00.000000Z",
    });
    expect(readyReport.entryDayCount).toBeGreaterThanOrEqual(
      CHINA_REPORT_MIN_ENTRY_DAYS,
    );

    // Reject ready report with < 14 days.
    expect(
      chinaMonthlyReportRecordSchema.safeParse({
        ...readyReport,
        entryDayCount: 13,
        statistics: {
          ...sampleStatistics,
          entryDayCount: 13,
          missingDayCount: 17,
        },
      }).success,
    ).toBe(false);

    // Valid insufficient_data report with < 14 days and null content.
    expect(
      chinaMonthlyReportRecordSchema.safeParse({
        ...readyReport,
        status: "insufficient_data",
        entryDayCount: 10,
        entryCount: 12,
        statistics: {
          ...sampleStatistics,
          entryDayCount: 10,
          entryCount: 12,
          missingDayCount: 20,
        },
        content: null,
        sourceType: "insufficient_data",
        safetyLabel: "insufficient_data",
      }).success,
    ).toBe(true);

    // Export schema passes forbidden-key scanner with zero forbidden keys.
    expect(() =>
      assertNoForbiddenExportKeys({
        monthlyReports: [chinaExportMonthlyReportSchema.parse(readyReport)],
      }),
    ).not.toThrow();

    expect(buildMonthlyReportPeriodKey("2026-10-29", "2026-11-27")).toBe(
      "2026-10-29_2026-11-27",
    );
    expect(() =>
      buildMonthlyReportPeriodKey("2026-11-01", "2026-11-27"),
    ).toThrow("INVALID_MONTHLY_REPORT_PERIOD");

    expect(canTransitionMonthlyReportStatus("pending", "ready")).toBe(true);
    expect(
      canTransitionMonthlyReportStatus("pending", "insufficient_data"),
    ).toBe(true);
    expect(canTransitionMonthlyReportStatus("pending", "failed")).toBe(true);
    expect(canTransitionMonthlyReportStatus("ready", "failed")).toBe(false);
    expect(canTransitionMonthlyReportStatus("insufficient_data", "ready")).toBe(
      false,
    );
  });
});

describe("0009 P2-C reports, entitlements, and feature_flags migration static guards (offline)", () => {
  it("guards PG 16, UTF8, superuser, advisory lock, exact 0001-0008 checksums, and idempotent table checks", () => {
    expect(up).toContain("SELECT pg_catalog.pg_advisory_xact_lock(682104001);");
    expect(up).toContain("SET LOCAL lock_timeout = '5s';");
    expect(up).toContain("SET LOCAL statement_timeout = '30s';");
    expect(up).toContain("server_version_num')::integer < 160000");
    expect(up).toContain("server_encoding') <> 'UTF8'");
    expect(up).toContain(
      "max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 8::bigint",
    );
    expect(up).toContain("MESSAGE = 'P2C_REPORTS_BILLING_MIGRATION_REJECTED'");

    for (const table of CHINA_P2C_TABLES) {
      expect(up).toContain(`to_regclass('${table}') IS NOT NULL`);
    }

    expect(up).toContain(
      "VALUES (9, '0009_reports_entitlements_feature_flags', :'migration_sha256');",
    );

    const expectedChecksums: ReadonlyArray<readonly [number, string]> = [
      [1, "0001_accounts_identity_journal.up.sql"],
      [2, "0002_auth_storage.up.sql"],
      [3, "0003_session_repository.up.sql"],
      [4, "0004_entry_feedback.up.sql"],
      [5, "0005_account_deletion.up.sql"],
      [6, "0006_account_export_readonly.up.sql"],
      [7, "0007_feedback_outcomes_and_safety_events.up.sql"],
      [8, "0008_long_term_insights_and_plans.up.sql"],
    ];

    for (const [version, filename] of expectedChecksums) {
      const digest = createHash("sha256")
        .update(readFileSync(`db/postgres/migrations/${filename}`))
        .digest("hex");
      expect(up).toContain(`version = ${version}`);
      expect(up).toContain(`checksum = '${digest}'`);
    }
  });

  it("enforces FORCE RLS, 14-day threshold, idempotent period key, least-privilege app grants, and deletion coverage", () => {
    const sql = compact(up);

    expect(sql).toContain("SET LOCAL ROLE mindtrace_owner;");

    for (const table of CHINA_P2C_TABLES) {
      expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
    }

    // User-owned tables must cascade on account deletion and grant deletion_owner policies.
    for (const table of CHINA_P2C_USER_OWNED_TABLES) {
      const shortName = table.split(".")[1];
      expect(sql).toContain(
        `CREATE POLICY deletion_${shortName}_select ON ${table} FOR SELECT TO mindtrace_deletion_owner USING (true);`,
      );
      expect(sql).toContain(
        `CREATE POLICY deletion_${shortName}_delete ON ${table} FOR DELETE TO mindtrace_deletion_owner USING (true);`,
      );
    }
    expect(
      (
        sql.match(
          /REFERENCES mindtrace\.accounts\(app_user_id\) ON DELETE CASCADE/g,
        ) ?? []
      ).length,
    ).toBe(2);

    // 30-day idempotency & 14-day threshold enforced at DB level.
    expect(sql).toContain("UNIQUE (app_user_id, period_start, period_end)");
    expect(sql).toContain("(period_end - period_start) = 29");
    expect(sql).toContain("status <> 'ready' OR entry_day_count >= 14");
    expect(sql).toContain(
      "status <> 'insufficient_data' OR entry_day_count < 14",
    );

    // mindtrace_app must NOT be able to mutate feature_flags, self-grant entitlements, or DELETE monthly_reports.
    expect(sql).not.toMatch(
      /(INSERT|UPDATE|DELETE)[^;]*ON\s+mindtrace\.feature_flags\s+TO\s+mindtrace_app\b/i,
    );
    expect(sql).not.toMatch(
      /(INSERT|UPDATE|DELETE)[^;]*ON\s+mindtrace\.entitlements\s+TO\s+mindtrace_app\b/i,
    );
    expect(sql).not.toMatch(
      /DELETE\s+ON\s+mindtrace\.monthly_reports\s+TO\s+mindtrace_app\b/i,
    );

    // Least-privilege invariants: no SECURITY DEFINER, no BYPASSRLS, no CREATE ROLE, no GRANT ALL.
    expect(sql).not.toMatch(/\bSECURITY\s+DEFINER\b/i);
    expect(sql).not.toMatch(/\bBYPASSRLS\b/i);
    expect(sql).not.toMatch(/\bCREATE\s+ROLE\b/i);
    expect(sql).not.toMatch(/\bGRANT\s+ALL\b/i);
  });

  it("enforces zero-PII columns on monthly_reports and safe rollback guards in down migration", () => {
    const tableMatch = up.match(
      /CREATE TABLE mindtrace\.monthly_reports\s*\(([\s\S]*?)\);/,
    );
    expect(tableMatch).not.toBeNull();
    const body = tableMatch?.[1] ?? "";
    for (const forbiddenColumn of [
      "note",
      "prompt",
      "raw_output",
      "raw_response",
      "email",
      "password",
      "token",
      "cookie",
    ]) {
      expect(body).not.toContain(forbiddenColumn);
    }

    expect(down).toContain("current_database() <> 'mindtrace_schema_test'");
    expect(down).toContain("inet_server_port() <> 55432");
    expect(down).toContain("mindtrace.allow_p2c_reports_billing_rollback");
    expect(down).toContain("mindtrace.p2c_reports_billing_rollback_checksum");
    expect(down).toContain("MESSAGE = 'P2C_REPORTS_BILLING_ROLLBACK_REJECTED'");
    for (const table of CHINA_P2C_TABLES) {
      expect(down).toContain(`OR EXISTS (SELECT FROM ${table})`);
      expect(down).toContain(`DROP TABLE ${table};`);
    }
    expect(down).toContain(
      "DELETE FROM mindtrace_meta.schema_migrations WHERE version = 9;",
    );
  });
});
