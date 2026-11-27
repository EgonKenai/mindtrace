import { describe, expect, it } from "vitest";

import {
  CHINA_REPORT_FEATURE_FLAG_KEY,
  CHINA_REPORT_PROMPT_VERSION,
  CHINA_REPORT_SAFETY_POLICY_VERSION,
  type ChinaMonthlyReportContent,
  type ChinaMonthlyReportStatistics,
} from "@/lib/validation/china-reports-billing";
import { createTestBillingProvider } from "@/server/billing/test-billing-provider";
import { userScopeSchema } from "@/server/data/contracts/shared";
import { validatePostgresConfig } from "@/server/data/postgres/config";
import {
  PostgresPool,
  type DatabaseResult,
  type DatabaseRow,
  type DriverPool,
} from "@/server/data/postgres/connection";
import { PostgresError } from "@/server/data/postgres/errors";
import { PostgresReportsBillingRepository } from "@/server/data/postgres/reports-billing-repository";

const scopeA = userScopeSchema.parse({ appUserId: "fictional-user-a" });
const scopeB = userScopeSchema.parse({ appUserId: "fictional-user-b" });

type QueryHandler = (sql: string, params: readonly unknown[]) => DatabaseResult;

function createMockApplicationPool(handler: QueryHandler) {
  const executed: Array<{ sql: string; params: readonly unknown[] }> = [];

  const driverPool: DriverPool = {
    async connect() {
      return {
        async query(sql: string, params: readonly unknown[] = []) {
          executed.push({ sql, params });
          const trimmed = sql.trim();
          if (
            trimmed === "BEGIN" ||
            trimmed === "COMMIT" ||
            trimmed === "ROLLBACK"
          ) {
            return { rows: [], rowCount: 0 };
          }
          if (trimmed.startsWith("SELECT current_user = session_user")) {
            return { rows: [{ allowed: true }], rowCount: 1 };
          }
          if (trimmed.startsWith("SELECT mindtrace.set_local_user")) {
            return { rows: [], rowCount: 0 };
          }
          if (
            trimmed.startsWith(
              "SELECT app_user_id FROM mindtrace.accounts WHERE app_user_id=$1 AND status='active' FOR UPDATE",
            )
          ) {
            return { rows: [{ app_user_id: params[0] }], rowCount: 1 };
          }
          return handler(trimmed, params);
        },
        release() {},
      };
    },
    async end() {},
  };

  const config = validatePostgresConfig({
    role: "application",
    host: "127.0.0.1",
    port: 55432,
    database: "mindtrace_schema_test",
    user: "mindtrace_local_app_test",
    password: "test-password",
    tls: false,
  });

  return {
    pool: new PostgresPool(config, driverPool, () => {}),
    executed,
  };
}

const sampleStatistics: ChinaMonthlyReportStatistics = {
  windowDays: 30,
  periodStart: "2026-10-29",
  periodEnd: "2026-11-27",
  timeZone: "Asia/Shanghai",
  entryDayCount: 16,
  entryCount: 18,
  missingDayCount: 14,
  averages: {
    mood: 6.5,
    stress: 5.5,
    energy: 6.2,
    sleepHours: 7.1,
    sleepQuality: 6.6,
  },
  topStressTags: [{ tag: "work", count: 8, avgStress: 7.0 }],
  correlations: [
    {
      pairKey: "sleep_hours_vs_mood",
      sampleCount: 16,
      direction: "positive",
      strength: "moderate",
      nonCausalNote: "样本数为 16 天，相关性不代表因果关系。",
    },
  ],
  methodOutcomes: [
    {
      suggestionKey: "short_walk",
      triedCount: 3,
      skippedCount: 0,
      avgHelpfulness: 4.33,
      evidenceLevel: "helpful",
    },
  ],
};

const sampleContent: ChinaMonthlyReportContent = {
  overview: "最近 30 天共记录 16 天，整体波动温和。",
  recurringStressors: [
    {
      label: "工作节奏偏紧",
      observation: "带工作标签的记录压力评分偏高，仅供参考。",
      relatedTags: ["work"],
    },
  ],
  possibleAssociations: [
    {
      title: "睡眠时长与心情可能一起变化",
      description: "16 天记录呈现正向共变趋势，仅供参考。",
      sampleCount: 16,
      nonCausalDisclaimer: "相关性不代表因果关系。",
    },
  ],
  triedMethodsSummary: {
    triedMethods: ["短时间散步（3 次）"],
    potentiallyHelpful: ["短时间散步（平均 4.33 分）"],
    unhelpfulOrInsufficient: [],
  },
  nextMonthGoals: [
    {
      title: "每日短散步",
      action: "安排 10 分钟温和散步，可随时暂停。",
      riskLevel: "low",
      pausable: true,
    },
    {
      title: "睡前缓冲",
      action: "睡前 15 分钟减少屏幕使用，不追求打卡。",
      riskLevel: "low",
      pausable: true,
    },
    {
      title: "每周复盘",
      action: "每周记录一件可控小事，可随时跳过。",
      riskLevel: "low",
      pausable: true,
    },
  ],
  personalCopingCard: {
    helpfulMethods: ["短时间散步"],
    trustedSupportReminders: ["感到负荷偏高时联系可信任的朋友"],
    groundingSteps: ["缓慢深呼吸 3 次"],
    nonCrisisDisclaimer: "仅用于日常自我照护整理，不替代危机计划或医疗服务。",
    isCrisisPlan: false,
  },
  nonMedicalDisclaimer: "本报告仅供个人反思参考，不构成医疗诊断或治疗建议。",
};

function makeReportRow(overrides: Partial<DatabaseRow> = {}): DatabaseRow {
  return {
    app_user_id: scopeA.appUserId,
    report_id: "rep-1",
    period_start: "2026-10-29",
    period_end: "2026-11-27",
    time_zone: "Asia/Shanghai",
    status: "pending",
    entry_day_count: 16,
    entry_count: 18,
    statistics: sampleStatistics,
    content: null,
    source_type: "pending",
    safety_label: "pending",
    metadata: {},
    schema_version: 1,
    generated_at: null,
    created_at: "2026-11-27T01:00:00.000000Z",
    updated_at: "2026-11-27T01:00:00.000000Z",
    ...overrides,
  };
}

describe("PostgresReportsBillingRepository & TestBillingProvider (offline)", () => {
  it("reads feature flags fail-closed and enforces owner isolation on entitlements", async () => {
    let flagRows: DatabaseRow[] = [
      {
        flag_key: CHINA_REPORT_FEATURE_FLAG_KEY,
        enabled: true,
        rollout_percent: 100,
        description: "30-day report gate",
        schema_version: 1,
        created_at: "2026-11-27T00:00:00.000000Z",
        updated_at: "2026-11-27T00:00:00.000000Z",
      },
    ];
    let entitlementRows: DatabaseRow[] = [
      {
        app_user_id: scopeA.appUserId,
        provider: "test",
        features: { report30Day: true },
        valid_until: "2026-12-31T00:00:00.000000Z",
        reason: "controlled test fixture",
        schema_version: 1,
        created_at: "2026-11-27T00:00:00.000000Z",
        updated_at: "2026-11-27T00:00:00.000000Z",
      },
    ];

    const { pool } = createMockApplicationPool((sql) => {
      if (sql.includes("FROM mindtrace.feature_flags")) {
        return { rows: flagRows, rowCount: flagRows.length };
      }
      if (sql.includes("FROM mindtrace.entitlements")) {
        return { rows: entitlementRows, rowCount: entitlementRows.length };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const repo = new PostgresReportsBillingRepository(pool);
    const billingProvider = createTestBillingProvider(repo);

    const flag = await repo.getFeatureFlag(
      scopeA,
      CHINA_REPORT_FEATURE_FLAG_KEY,
    );
    expect(flag?.enabled).toBe(true);

    flagRows = [];
    expect(
      await repo.getFeatureFlag(scopeA, CHINA_REPORT_FEATURE_FLAG_KEY),
    ).toBeNull();

    const entitlement = await billingProvider.getEntitlements(scopeA);
    expect(entitlement?.provider).toBe("test");
    expect(entitlement?.features.report30Day).toBe(true);

    // Cross-user row returned by misconfigured DB must be rejected with permission error.
    await expect(billingProvider.getEntitlements(scopeB)).rejects.toMatchObject(
      {
        category: "permission",
      },
    );

    entitlementRows = [];
    expect(await billingProvider.getEntitlements(scopeA)).toBeNull();
  });

  it("handles idempotent createOrGetMonthlyReport on conflict and validates status transitions", async () => {
    const existingRow = makeReportRow({
      report_id: "rep-existing",
      status: "ready",
      content: sampleContent,
      source_type: "ai_generated",
      safety_label: "low_risk",
      metadata: {
        sourceType: "qwen",
        modelVersion: "qwen-plus",
        promptVersion: CHINA_REPORT_PROMPT_VERSION,
        safetyPolicyVersion: CHINA_REPORT_SAFETY_POLICY_VERSION,
      },
      generated_at: "2026-11-27T01:05:00.000000Z",
    });

    let insertConflict = false;
    let lockedRow: DatabaseRow | null = makeReportRow();

    const { pool } = createMockApplicationPool((sql) => {
      if (sql.startsWith("INSERT INTO mindtrace.monthly_reports")) {
        if (insertConflict) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [makeReportRow()], rowCount: 1 };
      }
      if (
        sql.includes("FROM mindtrace.monthly_reports") &&
        sql.includes("FOR UPDATE")
      ) {
        return {
          rows: lockedRow ? [lockedRow] : [],
          rowCount: lockedRow ? 1 : 0,
        };
      }
      if (sql.includes("FROM mindtrace.monthly_reports")) {
        return { rows: [existingRow], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE mindtrace.monthly_reports")) {
        return { rows: [existingRow], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const repo = new PostgresReportsBillingRepository(pool);

    // First insert creates a new report.
    const first = await repo.createOrGetMonthlyReport(scopeA, {
      periodStart: "2026-10-29",
      periodEnd: "2026-11-27",
      timeZone: "Asia/Shanghai",
      status: "pending",
      entryDayCount: 16,
      entryCount: 18,
      statistics: sampleStatistics,
      content: null,
      sourceType: "pending",
      safetyLabel: "pending",
    });
    expect(first.created).toBe(true);
    expect(first.report.status).toBe("pending");

    // Duplicate period request returns existing report idempotently.
    insertConflict = true;
    const second = await repo.createOrGetMonthlyReport(scopeA, {
      periodStart: "2026-10-29",
      periodEnd: "2026-11-27",
      timeZone: "Asia/Shanghai",
      status: "pending",
      entryDayCount: 16,
      entryCount: 18,
      statistics: sampleStatistics,
      content: null,
      sourceType: "pending",
      safetyLabel: "pending",
    });
    expect(second.created).toBe(false);
    expect(second.report.id).toBe("rep-existing");
    expect(second.report.status).toBe("ready");

    // Valid transition: pending -> ready.
    const completed = await repo.completeMonthlyReport(scopeA, "rep-1", {
      status: "ready",
      entryDayCount: 16,
      entryCount: 18,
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
    });
    expect(completed?.status).toBe("ready");

    // Terminal state cannot transition again.
    lockedRow = existingRow;
    await expect(
      repo.completeMonthlyReport(scopeA, "rep-existing", {
        status: "failed",
        entryDayCount: 16,
        entryCount: 18,
        statistics: sampleStatistics,
        content: null,
        sourceType: "rules_fallback",
        safetyLabel: "safe_fallback",
      }),
    ).rejects.toBeInstanceOf(PostgresError);

    // Missing row returns null.
    lockedRow = null;
    expect(
      await repo.completeMonthlyReport(scopeA, "missing-id", {
        status: "failed",
        entryDayCount: 16,
        entryCount: 18,
        statistics: sampleStatistics,
        content: null,
        sourceType: "rules_fallback",
        safetyLabel: "safe_fallback",
      }),
    ).toBeNull();
  });
});
