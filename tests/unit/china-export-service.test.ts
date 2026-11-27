import { describe, expect, it, vi } from "vitest";

import { userScopeSchema } from "@/server/data/contracts/shared";
import { validatePostgresConfig } from "@/server/data/postgres/config";
import {
  PostgresPool,
  type DatabaseResult,
  type DatabaseRow,
  type DriverPool,
} from "@/server/data/postgres/connection";
import { PostgresError } from "@/server/data/postgres/errors";
import {
  CHINA_EXPORT_FORBIDDEN_FIELD_NAMES,
  CHINA_EXPORT_FORMAT,
  CHINA_EXPORT_REGION,
  CHINA_EXPORT_SCHEMA_VERSION,
  ChinaExportSchemaError,
} from "@/server/export/china-export-schema";
import {
  ChinaExportService,
  ChinaExportServiceError,
} from "@/server/export/china-export-service";
import {
  PostgresExportRepository,
  type ChinaExportRepository,
  type ChinaExportSnapshot,
} from "@/server/export/postgres-export-repository";

const scope = userScopeSchema.parse({ appUserId: "fictional-user-cn-001" });
const otherUserId = "fictional-user-cn-002";

const FIXED_NOW = new Date("2026-11-26T06:05:09.000Z");
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW.getTime() / 1000);

function validFeedbackResult() {
  return {
    schemaVersion: "1" as const,
    status: "generated" as const,
    reflection: "你注意到散步之后状态有所缓和，这是一个值得留意的线索。",
    suggestions: ["下次感到紧绷时，可以尝试短时间到户外走动几分钟。"],
    disclaimer:
      "以上内容仅供自我反思参考，不构成医疗诊断、心理治疗或用药建议。",
    policyDecision: "allow_generation" as const,
    reasonCodes: ["NORMAL_JOURNAL_CONTENT" as const],
  };
}

function accountRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    locale: "zh-CN",
    time_zone: "Asia/Shanghai",
    status: "active",
    display_name: "测试用户",
    safety_region: "CN",
    adult_confirmed_at_seconds: "1763625600",
    adult_confirmed_at_nanoseconds: 0,
    created_at_seconds: "1763625300",
    created_at_nanoseconds: 0,
    updated_at_seconds: "1764065730",
    updated_at_nanoseconds: 123456789,
    ...overrides,
  };
}

function productConsentRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    consent_id: "2026-06-22-v1",
    privacy_accepted: true,
    privacy_version: "2026-06-22-v1",
    product_boundary_accepted: true,
    product_boundary_version: "2026-06-22-v1",
    locale: "zh-CN",
    accepted_at_seconds: "1763625600",
    accepted_at_nanoseconds: 0,
    ...overrides,
  };
}

function aiConsentRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    consent_id: "ai-processing-2026-06-25-v2",
    accepted: true,
    ai_processing_version: "2026-06-25-v2",
    locale: "zh-CN",
    decided_at_seconds: "1763717400",
    decided_at_nanoseconds: 0,
    ...overrides,
  };
}

function journalRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    entry_id: "entry-fictional-001",
    local_date: "2026-11-25",
    mood: "7",
    stress: "4",
    energy: "6",
    sleep_hours: "7.5",
    sleep_quality: "8",
    event_tags: ["work", "health_routine"],
    note: "今天散步后感觉轻松了一些。",
    time_zone: "Asia/Shanghai",
    occurred_at_seconds: "1764079200",
    occurred_at_nanoseconds: 0,
    created_at_seconds: "1764079260",
    created_at_nanoseconds: 0,
    updated_at_seconds: "1764079500",
    updated_at_nanoseconds: 123,
    revision: "2",
    ...overrides,
  };
}

function feedbackRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    entry_id: "entry-fictional-001",
    revision: "2",
    state: "succeeded",
    result: validFeedbackResult(),
    metadata: {
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "feedback-v1",
      safetyPolicyVersion: "safety-v1",
      prompt: "SECRET_SYSTEM_PROMPT_MUST_NOT_EXPORT",
      rawOutput: "RAW_MODEL_OUTPUT_MUST_NOT_EXPORT",
      apiKey: "sk-fictional-key",
      operationId: "00000000-0000-4000-8000-000000000099",
    },
    generated_at: "2026-11-25T14:06:00.250000Z",
    ...overrides,
  };
}

function suggestionOutcomeRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    entry_id: "entry-fictional-001",
    revision: "2",
    suggestion_index: 0,
    attempted: true,
    helpfulness_rating: 4,
    created_at: "2026-11-25T14:10:00.000000Z",
    updated_at: "2026-11-25T14:12:00.500000Z",
    ...overrides,
  };
}

function actionPlanRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    plan_id: "plan-fictional-001",
    title: "温和睡眠节奏",
    description: "睡前留出 10 分钟安静缓冲。",
    status: "active",
    source_type: "manual",
    source_suggestion_id: null,
    start_date: "2026-11-25",
    target_date: "2026-12-02",
    check_in_frequency: "weekly",
    linked_tags: ["sleep"],
    schema_version: 1,
    created_at: "2026-11-25T14:15:00.000000Z",
    updated_at: "2026-11-25T22:30:00.250000Z",
    ...overrides,
  };
}

function planActionRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    plan_id: "plan-fictional-001",
    action_id: "action-fictional-001",
    title: "睡前放下屏幕",
    description: "睡前 10 分钟远离电子设备。",
    status: "done",
    due_date: "2026-11-26",
    completed_at: "2026-11-25T22:30:00.000000Z",
    schema_version: 1,
    created_at: "2026-11-25T14:20:00.000000Z",
    updated_at: "2026-11-25T22:30:00.000000Z",
    ...overrides,
  };
}

function planSuggestionRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    suggestion_id: "suggestion-fictional-001",
    summary_window: 7,
    start_date: "2026-11-19",
    end_date: "2026-11-25",
    status: "draft",
    safety_label: "low_risk",
    title: "温和节奏调整草稿",
    description: "结合近期汇总，可以尝试一个低负担的小节奏。",
    rationale: "近期汇总显示睡眠标签出现较多，仅作可选参考。",
    linked_tags: ["sleep"],
    suggested_actions: [
      {
        title: "睡前预留 10 分钟安静缓冲",
        description: "如果你愿意，可以在睡前短暂放松。",
        linkedTags: ["sleep"],
        suggestedDueInDays: 2,
      },
    ],
    accepted_plan_id: null,
    metadata: {
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-26-v1",
      safetyPolicyVersion: "2026-11-26-v2",
      prompt: "SECRET_SUGGESTION_PROMPT_MUST_NOT_EXPORT",
      rawOutput: "RAW_SUGGESTION_OUTPUT_MUST_NOT_EXPORT",
      apiKey: "sk-fictional-suggestion-key",
    },
    schema_version: 1,
    generated_at: "2026-11-25T15:00:00.000000Z",
    updated_at: "2026-11-25T15:00:00.000000Z",
    ...overrides,
  };
}

function longTermInsightRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    insight_id: "insight-fictional-001",
    summary_window: 7,
    start_date: "2026-11-19",
    end_date: "2026-11-25",
    status: "saved",
    safety_label: "low_risk",
    title: "近 7 天回顾洞察草稿",
    overview: "基于汇总记录的温和阶段性回顾，仅作自我反思参考。",
    patterns: [
      {
        title: "近期记录节奏",
        description: "多日持续记录有助于观察状态变化。",
        confidence: "low",
        relatedTags: ["sleep"],
      },
    ],
    strengths: ["持续保持了多日记录。"],
    watch_points: ["空白日期会让均值波动更明显。"],
    gentle_suggestions: [
      {
        title: "保持低负担记录",
        description: "如果你愿意，可以继续简短记录日常状态。",
        riskLevel: "low",
        suggestedActionType: "reflection",
      },
    ],
    plan_suggestion_refs: ["suggestion-fictional-001"],
    source_summary_snapshot: {
      summaryWindow: 7,
      startDate: "2026-11-19",
      endDate: "2026-11-25",
      entryCount: 3,
      moodAverage: 7,
      stressAverage: 4,
      energyAverage: 6,
      sleepAverage: 7.5,
      sleepQualityAverage: 8,
      mostCommonTags: [{ tag: "sleep", count: 3 }],
      notablePatterns: ["近期情绪均值看起来较为平稳。"],
      missingDays: [],
    },
    metadata: {
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-26-v1",
      safetyPolicyVersion: "2026-11-26-v2",
      prompt: "SECRET_INSIGHT_PROMPT_MUST_NOT_EXPORT",
      rawOutput: "RAW_INSIGHT_OUTPUT_MUST_NOT_EXPORT",
      apiKey: "sk-fictional-insight-key",
    },
    schema_version: 1,
    generated_at: "2026-11-25T15:05:00.000000Z",
    updated_at: "2026-11-25T15:10:00.000000Z",
    ...overrides,
  };
}

function monthlyReportRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    report_id: "report-fictional-001",
    period_start: "2026-10-27",
    period_end: "2026-11-25",
    time_zone: "Asia/Shanghai",
    status: "ready",
    entry_day_count: 16,
    entry_count: 18,
    statistics: {
      windowDays: 30,
      periodStart: "2026-10-27",
      periodEnd: "2026-11-25",
      timeZone: "Asia/Shanghai",
      entryDayCount: 16,
      entryCount: 18,
      missingDayCount: 14,
      averages: {
        mood: 6.5,
        stress: 5.2,
        energy: 6.1,
        sleepHours: 7.2,
        sleepQuality: 6.8,
      },
      topStressTags: [{ tag: "work", count: 7, avgStress: 6.9 }],
      correlations: [],
      methodOutcomes: [],
    },
    content: {
      overview: "近 30 天记录了 16 天，整体波动温和，仅供参考。",
      recurringStressors: [],
      possibleAssociations: [],
      triedMethodsSummary: {
        triedMethods: [],
        potentiallyHelpful: [],
        unhelpfulOrInsufficient: [],
      },
      nextMonthGoals: [
        {
          title: "保持低负担记录",
          action: "忙碌日只记评分，随时可暂停。",
          riskLevel: "low",
          pausable: true,
        },
        {
          title: "睡前缓冲 10 分钟",
          action: "睡前减少信息刺激，按需调整。",
          riskLevel: "low",
          pausable: true,
        },
        {
          title: "每周轻复盘",
          action: "每周记录一件可控小事，可随时跳过。",
          riskLevel: "low",
          pausable: true,
        },
      ],
      personalCopingCard: {
        helpfulMethods: ["短暂离开屏幕 5 分钟"],
        trustedSupportReminders: ["负荷偏高时联系可信任的亲友"],
        groundingSteps: ["缓慢深呼吸 3 次"],
        nonCrisisDisclaimer:
          "仅用于日常自我照护整理，不替代危机计划或医疗服务。",
        isCrisisPlan: false,
      },
      nonMedicalDisclaimer:
        "本报告仅供个人反思参考，不构成医疗诊断或治疗建议。",
    },
    source_type: "ai_generated",
    safety_label: "low_risk",
    metadata: {
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-27-v1",
      safetyPolicyVersion: "2026-11-27-v2",
      prompt: "SECRET_REPORT_PROMPT_MUST_NOT_EXPORT",
      rawOutput: "RAW_REPORT_OUTPUT_MUST_NOT_EXPORT",
      apiKey: "sk-fictional-report-key",
    },
    schema_version: 1,
    generated_at: "2026-11-25T16:00:00.000000Z",
    created_at: "2026-11-25T15:59:50.000000Z",
    updated_at: "2026-11-25T16:00:00.000000Z",
    ...overrides,
  };
}

type QueryStep =
  | DatabaseRow[]
  | { error: unknown }
  | ((sql: string, values: unknown[]) => DatabaseRow[]);

function createOfflinePool(
  plans: QueryStep[][],
  options: {
    role?: "application" | "identity";
    roleAllowed?: boolean;
  } = {},
) {
  const role = options.role ?? "application";
  const roleAllowed = options.roleAllowed ?? true;
  const calls: { client: number; sql: string; values: unknown[] }[] = [];
  const releases = vi.fn();
  const logger = vi.fn();
  let nextClient = 0;

  const driver: DriverPool = {
    async connect() {
      const clientNumber = nextClient++;
      const steps = [...(plans[clientNumber] ?? [])];
      return {
        async query(
          sql: string,
          values: unknown[] = [],
        ): Promise<DatabaseResult> {
          calls.push({ client: clientNumber, sql, values });
          if (sql.includes("AS allowed")) {
            return { rows: [{ allowed: roleAllowed }], rowCount: 1 };
          }
          if (
            sql.startsWith("BEGIN READ ONLY") ||
            sql === "COMMIT" ||
            sql === "ROLLBACK" ||
            sql.includes("set_local_user")
          ) {
            return { rows: [], rowCount: 0 };
          }
          if (steps.length === 0) {
            throw new Error(`UNEXPECTED_OFFLINE_SQL:${sql}`);
          }
          const step = steps.shift()!;
          if ("error" in step) {
            throw step.error;
          }
          const rows = typeof step === "function" ? step(sql, values) : step;
          return { rows, rowCount: rows.length };
        },
        release(destroy) {
          releases(clientNumber, destroy);
        },
      };
    },
    async end() {},
  };

  const pool = new PostgresPool(
    validatePostgresConfig({
      role,
      host: "127.0.0.1",
      port: 55433,
      database: "mindtrace_offline_unit_test",
      user: "mindtrace_offline_app",
      password: "offline-unit-test-only-password",
      tls: false,
    }),
    driver,
    logger,
  );

  return { pool, calls, releases, logger };
}

describe("PostgresExportRepository", () => {
  it("rejects non-application pool role and invalid repository limits", () => {
    const { pool: identityPool } = createOfflinePool([], { role: "identity" });
    expect(() => new PostgresExportRepository(identityPool)).toThrowError(
      new PostgresError("permission"),
    );

    const { pool: appPool } = createOfflinePool([]);
    expect(
      () => new PostgresExportRepository(appPool, { maxJournalEntries: 0 }),
    ).toThrowError(new PostgresError("invalid_data"));
    expect(
      () =>
        new PostgresExportRepository(appPool, { maxJournalEntries: 20_001 }),
    ).toThrowError(new PostgresError("invalid_data"));
  });

  it("reads account, versioned consents, journals, succeeded feedback, suggestion outcomes, and P2-B tables in one BEGIN READ ONLY UserScope transaction", async () => {
    const { pool, calls, releases } = createOfflinePool([
      [
        [accountRow()],
        [
          productConsentRow({ consent_id: "2026-01-01-v0" }),
          productConsentRow({ consent_id: "2026-06-22-v1" }),
        ],
        [
          aiConsentRow({ consent_id: "ai-v1", accepted: false }),
          aiConsentRow({ consent_id: "ai-processing-2026-06-25-v2" }),
        ],
        [journalRow()],
        [feedbackRow()],
        [suggestionOutcomeRow()],
        [actionPlanRow()],
        [planActionRow()],
        [planSuggestionRow()],
        [longTermInsightRow()],
        [monthlyReportRow()],
      ],
    ]);

    const repository = new PostgresExportRepository(pool, {
      maxProductConsents: 10,
      maxAiConsents: 10,
      maxJournalEntries: 25,
      maxFeedbackEntries: 25,
      maxSuggestionOutcomes: 25,
      maxActionPlans: 15,
      maxPlanActionsPerPlan: 10,
      maxPlanSuggestions: 15,
      maxLongTermInsights: 15,
      maxMonthlyReports: 12,
    });

    const snapshot = await repository.readExportSnapshot(scope);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.account.status).toBe("active");
    expect(snapshot!.productConsents).toHaveLength(2);
    expect(snapshot!.aiConsents).toHaveLength(2);
    expect(snapshot!.journalEntries).toHaveLength(1);
    expect(snapshot!.feedbackEntries).toHaveLength(1);
    expect(snapshot!.feedbackEntries[0].metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "feedback-v1",
      safetyPolicyVersion: "safety-v1",
    });
    expect(snapshot!.suggestionOutcomes).toHaveLength(1);
    expect(snapshot!.suggestionOutcomes![0]).toMatchObject({
      entryId: "entry-fictional-001",
      revision: 2,
      suggestionIndex: 0,
      attempted: true,
      helpfulnessRating: 4,
    });
    expect(snapshot!.actionPlans).toHaveLength(1);
    expect(snapshot!.actionPlans![0].actions).toHaveLength(1);
    expect(snapshot!.planSuggestions).toHaveLength(1);
    expect(snapshot!.planSuggestions![0].metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-26-v1",
      safetyPolicyVersion: "2026-11-26-v2",
    });
    expect(snapshot!.longTermInsights).toHaveLength(1);
    expect(snapshot!.longTermInsights![0].metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-26-v1",
      safetyPolicyVersion: "2026-11-26-v2",
    });
    expect(snapshot!.monthlyReports).toHaveLength(1);
    expect(snapshot!.monthlyReports![0].metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-27-v1",
      safetyPolicyVersion: "2026-11-27-v2",
    });

    // All queries ran on a single client inside one BEGIN READ ONLY transaction.
    expect(new Set(calls.map((c) => c.client))).toEqual(new Set([0]));
    expect(calls[0].sql).toContain("BEGIN READ ONLY");
    expect(calls[2].sql).toBe("SELECT mindtrace.set_local_user($1)");
    expect(calls[2].values).toEqual([scope.appUserId]);
    expect(calls[4].values).toEqual([scope.appUserId, 11]);
    expect(calls[5].values).toEqual([scope.appUserId, 11]);
    expect(calls[6].values).toEqual([scope.appUserId, 26]);
    expect(calls[7].sql).toContain("state='succeeded'");
    expect(calls[7].sql).not.toContain("operation_id");
    expect(calls[7].values).toEqual([scope.appUserId, 26]);
    expect(calls[8].sql).toContain(
      "FROM mindtrace_feedback.suggestion_outcomes",
    );
    expect(calls[8].values).toEqual([scope.appUserId, 26]);
    expect(calls[9].sql).toContain("FROM mindtrace.action_plans");
    expect(calls[9].values).toEqual([scope.appUserId, 16]);
    expect(calls[10].sql).toContain("FROM mindtrace.plan_actions");
    expect(calls[10].values).toEqual([
      scope.appUserId,
      ["plan-fictional-001"],
      151,
    ]);
    expect(calls[11].sql).toContain("FROM mindtrace.plan_suggestions");
    expect(calls[11].values).toEqual([scope.appUserId, 16]);
    expect(calls[12].sql).toContain("FROM mindtrace.long_term_insights");
    expect(calls[12].values).toEqual([scope.appUserId, 16]);
    expect(calls[13].sql).toContain("FROM mindtrace.monthly_reports");
    expect(calls[13].values).toEqual([scope.appUserId, 13]);
    expect(calls.some((c) => c.sql.includes("safety_events"))).toBe(false);
    expect(calls[calls.length - 1].sql).toBe("COMMIT");
    expect(releases).toHaveBeenCalledWith(0, false);
  });

  it("returns null without querying child tables when account is absent", async () => {
    const { pool, calls } = createOfflinePool([[[]]]);
    const repository = new PostgresExportRepository(pool);

    const snapshot = await repository.readExportSnapshot(scope);
    expect(snapshot).toBeNull();
    expect(calls.map((c) => c.sql)).toEqual([
      "BEGIN READ ONLY, ISOLATION LEVEL REPEATABLE READ",
      expect.stringContaining("AS allowed"),
      "SELECT mindtrace.set_local_user($1)",
      expect.stringContaining("FROM mindtrace.accounts"),
      "COMMIT",
    ]);
  });

  it("fails closed on cross-user rows in any domain and rolls back transaction", async () => {
    const crossUserPlans: QueryStep[][][] = [
      [[[accountRow({ app_user_id: otherUserId })]]],
      [[[accountRow()], [productConsentRow({ app_user_id: otherUserId })]]],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [actionPlanRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [actionPlanRow()],
          [planActionRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [],
          [planSuggestionRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [],
          [],
          [longTermInsightRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [],
          [],
          [],
          [monthlyReportRow({ app_user_id: otherUserId })],
        ],
      ],
    ];

    for (const plan of crossUserPlans) {
      const { pool, calls } = createOfflinePool(plan);
      const repository = new PostgresExportRepository(pool);
      await expect(repository.readExportSnapshot(scope)).rejects.toThrowError(
        new PostgresError("permission"),
      );
      expect(calls[calls.length - 1].sql).toBe("ROLLBACK");
    }
  });

  it("rejects non-succeeded feedback rows and inconsistent suggestion outcome rows even if returned by the driver", async () => {
    const { pool, calls } = createOfflinePool([
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow()],
        [feedbackRow({ state: "dispatched" })],
      ],
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow()],
        [feedbackRow()],
        [suggestionOutcomeRow({ attempted: false, helpfulness_rating: 4 })],
      ],
    ]);
    const repository = new PostgresExportRepository(pool);

    await expect(repository.readExportSnapshot(scope)).rejects.toThrowError(
      new PostgresError("invalid_data"),
    );
    expect(calls[calls.length - 1].sql).toBe("ROLLBACK");

    await expect(repository.readExportSnapshot(scope)).rejects.toThrowError(
      new PostgresError("invalid_data"),
    );
    expect(calls[calls.length - 1].sql).toBe("ROLLBACK");
  });

  it("enforces limit + 1 fail-closed with EXPORT_LIMIT_EXCEEDED across all bounded collections", async () => {
    const limitExceededPlans: QueryStep[][][] = [
      [
        [
          [accountRow()],
          [
            productConsentRow({ consent_id: "c1" }),
            productConsentRow({ consent_id: "c2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [
            aiConsentRow({ consent_id: "a1" }),
            aiConsentRow({ consent_id: "a2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow({ entry_id: "e1" }), journalRow({ entry_id: "e2" })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [
            feedbackRow({ entry_id: "e1", revision: "1" }),
            feedbackRow({ entry_id: "e1", revision: "2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [
            suggestionOutcomeRow({ entry_id: "e1", revision: "1" }),
            suggestionOutcomeRow({ entry_id: "e1", revision: "2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [actionPlanRow({ plan_id: "p1" }), actionPlanRow({ plan_id: "p2" })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [actionPlanRow()],
          [
            planActionRow({ action_id: "a1" }),
            planActionRow({ action_id: "a2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [],
          [
            planSuggestionRow({ suggestion_id: "s1" }),
            planSuggestionRow({ suggestion_id: "s2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [],
          [],
          [
            longTermInsightRow({ insight_id: "i1" }),
            longTermInsightRow({ insight_id: "i2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow()],
          [],
          [],
          [],
          [
            monthlyReportRow({ report_id: "r1" }),
            monthlyReportRow({ report_id: "r2" }),
          ],
        ],
      ],
    ];

    for (const plan of limitExceededPlans) {
      const { pool, calls } = createOfflinePool(plan);
      const repository = new PostgresExportRepository(pool, {
        maxProductConsents: 1,
        maxAiConsents: 1,
        maxJournalEntries: 1,
        maxFeedbackEntries: 1,
        maxSuggestionOutcomes: 1,
        maxActionPlans: 1,
        maxPlanActionsPerPlan: 1,
        maxPlanSuggestions: 1,
        maxLongTermInsights: 1,
        maxMonthlyReports: 1,
      });

      await expect(repository.readExportSnapshot(scope)).rejects.toThrowError(
        new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED"),
      );
      expect(calls[calls.length - 1].sql).toBe("ROLLBACK");
    }
  });

  it("rejects failed role check and pre-aborted AbortSignal", async () => {
    const { pool: deniedPool, calls } = createOfflinePool([[]], {
      roleAllowed: false,
    });
    const deniedRepo = new PostgresExportRepository(deniedPool);
    await expect(deniedRepo.readExportSnapshot(scope)).rejects.toThrowError(
      new PostgresError("permission"),
    );
    expect(calls[calls.length - 1].sql).toBe("ROLLBACK");

    const { pool: abortedPool } = createOfflinePool([]);
    const abortedRepo = new PostgresExportRepository(abortedPool);
    const controller = new AbortController();
    controller.abort();
    await expect(
      abortedRepo.readExportSnapshot(scope, controller.signal),
    ).rejects.toThrowError(new PostgresError("cancelled"));
  });
});

describe("ChinaExportService", () => {
  it("exports complete account data via PostgresExportRepository with strict schema and zero forbidden fields", async () => {
    const { pool } = createOfflinePool([
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow()],
        [feedbackRow()],
        [suggestionOutcomeRow()],
        [actionPlanRow()],
        [planActionRow()],
        [planSuggestionRow()],
        [longTermInsightRow()],
        [monthlyReportRow()],
      ],
    ]);
    const repository = new PostgresExportRepository(pool);
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    const result = await service.exportAccountData(
      { scope, authenticatedAtSeconds: FIXED_NOW_SECONDS - 60 },
      { format: "json" },
    );

    expect(result.filename).toBe(
      "mindtrace-cn-export-2026-11-26T06-05-09Z.json",
    );
    expect(result.contentType).toBe("application/json; charset=utf-8");
    expect(result.byteLength).toBe(Buffer.byteLength(result.json, "utf8"));
    expect(result.document.schemaVersion).toBe(CHINA_EXPORT_SCHEMA_VERSION);
    expect(result.document.format).toBe(CHINA_EXPORT_FORMAT);
    expect(result.document.region).toBe(CHINA_EXPORT_REGION);
    expect(result.document.exportedAt).toBe("2026-11-26T06:05:09.000Z");
    expect(result.document.account.updatedAt).toBe(
      "2025-11-25T10:15:30.123456789Z",
    );
    expect(result.document.journalEntries[0].updatedAt).toBe(
      "2025-11-25T14:05:00.000000123Z",
    );
    expect(result.document.entryFeedback[0].generatedAt).toBe(
      "2026-11-25T14:06:00.250Z",
    );
    expect(result.document.suggestionOutcomes).toEqual([
      {
        entryId: "entry-fictional-001",
        revision: 2,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 4,
        createdAt: "2026-11-25T14:10:00.000Z",
        updatedAt: "2026-11-25T14:12:00.500Z",
      },
    ]);
    expect(result.document.actionPlans).toHaveLength(1);
    expect(result.document.actionPlans[0].actions).toHaveLength(1);
    expect(result.document.actionPlans[0].updatedAt).toBe(
      "2026-11-25T22:30:00.250Z",
    );
    expect(result.document.planSuggestions).toHaveLength(1);
    expect(result.document.planSuggestions[0].metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-26-v1",
      safetyPolicyVersion: "2026-11-26-v2",
    });
    expect(result.document.longTermInsights).toHaveLength(1);
    expect(result.document.longTermInsights[0].metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-26-v1",
      safetyPolicyVersion: "2026-11-26-v2",
    });
    expect(result.document.monthlyReports).toHaveLength(1);
    expect(result.document.monthlyReports[0].metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-27-v1",
      safetyPolicyVersion: "2026-11-27-v2",
    });

    // Ensure no internal IDs, safety_events audit rows, or forbidden secrets leaked into the serialized JSON.
    expect(result.json).not.toContain(scope.appUserId);
    expect(result.json).not.toContain("SECRET_SYSTEM_PROMPT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain("RAW_MODEL_OUTPUT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain(
      "SECRET_SUGGESTION_PROMPT_MUST_NOT_EXPORT",
    );
    expect(result.json).not.toContain("RAW_SUGGESTION_OUTPUT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain("sk-fictional-suggestion-key");
    expect(result.json).not.toContain("SECRET_INSIGHT_PROMPT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain("RAW_INSIGHT_OUTPUT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain("sk-fictional-insight-key");
    expect(result.json).not.toContain("SECRET_REPORT_PROMPT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain("RAW_REPORT_OUTPUT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain("sk-fictional-report-key");
    expect(result.json).not.toContain("sk-fictional-key");
    for (const forbidden of CHINA_EXPORT_FORBIDDEN_FIELD_NAMES) {
      expect(result.json).not.toContain(`"${forbidden}"`);
    }
  });

  it("allows exporting basic data when AI processing consent is absent or withdrawn", async () => {
    const { pool } = createOfflinePool([
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow({ accepted: false })],
        [journalRow()],
        [],
        [],
        [],
        [],
        [],
        [],
      ],
      [
        [accountRow()],
        [productConsentRow()],
        [],
        [journalRow()],
        [],
        [],
        [],
        [],
        [],
        [],
      ],
    ]);
    const repository = new PostgresExportRepository(pool);
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    const withdrawnResult = await service.exportAccountData({
      scope,
      authenticatedAtSeconds: FIXED_NOW_SECONDS - 300,
    });
    expect(withdrawnResult.document.consents.aiProcessing).toHaveLength(1);
    expect(withdrawnResult.document.consents.aiProcessing[0].accepted).toBe(
      false,
    );
    expect(withdrawnResult.document.journalEntries).toHaveLength(1);
    expect(withdrawnResult.document.entryFeedback).toEqual([]);
    expect(withdrawnResult.document.actionPlans).toEqual([]);
    expect(withdrawnResult.document.planSuggestions).toEqual([]);
    expect(withdrawnResult.document.longTermInsights).toEqual([]);
    expect(withdrawnResult.document.monthlyReports).toEqual([]);

    const absentAiResult = await service.exportAccountData({
      scope,
      authenticatedAtSeconds: FIXED_NOW_SECONDS,
    });
    expect(absentAiResult.document.consents.aiProcessing).toEqual([]);
    expect(absentAiResult.document.journalEntries).toHaveLength(1);
    expect(absentAiResult.document.actionPlans).toEqual([]);
    expect(absentAiResult.document.planSuggestions).toEqual([]);
    expect(absentAiResult.document.longTermInsights).toEqual([]);
    expect(absentAiResult.document.monthlyReports).toEqual([]);
  });

  it("rejects expired or future recent-auth timestamps without querying repository", async () => {
    const readExportSnapshot = vi.fn();
    const repository: ChinaExportRepository = { readExportSnapshot };
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    await expect(
      service.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS - 301,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("RECENT_AUTH_REQUIRED"));

    await expect(
      service.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS + 1,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("RECENT_AUTH_REQUIRED"));

    expect(readExportSnapshot).not.toHaveBeenCalled();
  });

  it("rejects invalid request payload and invalid principal before hitting repository", async () => {
    const readExportSnapshot = vi.fn();
    const repository: ChinaExportRepository = { readExportSnapshot };
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    await expect(
      service.exportAccountData(
        { scope, authenticatedAtSeconds: FIXED_NOW_SECONDS },
        { format: "csv" },
      ),
    ).rejects.toThrowError(new ChinaExportServiceError("INVALID_REQUEST"));

    await expect(
      service.exportAccountData(
        { scope, authenticatedAtSeconds: FIXED_NOW_SECONDS },
        { format: "json", appUserId: otherUserId },
      ),
    ).rejects.toThrowError(new ChinaExportServiceError("INVALID_REQUEST"));

    await expect(
      service.exportAccountData({
        scope: { appUserId: "" } as typeof scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("UNAUTHENTICATED"));

    expect(readExportSnapshot).not.toHaveBeenCalled();
  });

  it("rejects missing or non-active accounts", async () => {
    const { pool } = createOfflinePool([
      [[]],
      [
        [accountRow({ status: "deletion_requested" })],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
      ],
    ]);
    const repository = new PostgresExportRepository(pool);
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    await expect(
      service.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("ACCOUNT_NOT_FOUND"));

    await expect(
      service.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("ACCOUNT_NOT_ACTIVE"));
  });

  it("propagates EXPORT_LIMIT_EXCEEDED and enforces maxPayloadBytes fail-closed", async () => {
    const { pool } = createOfflinePool([
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow({ entry_id: "e1" }), journalRow({ entry_id: "e2" })],
      ],
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow()],
        [feedbackRow()],
        [suggestionOutcomeRow()],
        [],
        [],
        [],
        [],
      ],
    ]);

    const limitedRepo = new PostgresExportRepository(pool, {
      maxJournalEntries: 1,
    });
    const limitedService = new ChinaExportService({
      repository: limitedRepo,
      now: () => FIXED_NOW,
    });

    await expect(
      limitedService.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(
      new ChinaExportServiceError("EXPORT_LIMIT_EXCEEDED"),
    );

    const tinyPayloadService = new ChinaExportService({
      repository: limitedRepo,
      now: () => FIXED_NOW,
      maxPayloadBytes: 128,
    });

    await expect(
      tinyPayloadService.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(
      new ChinaExportServiceError("EXPORT_PAYLOAD_TOO_LARGE"),
    );
  });

  it("sanitizes raw metadata from custom repositories and masks database permission/connection failures as UNAVAILABLE", async () => {
    const customSnapshot: ChinaExportSnapshot = {
      account: {
        status: "active",
        locale: "zh-CN",
        timeZone: "Asia/Shanghai",
        displayName: null,
        safetyRegion: null,
        createdAt: { seconds: 1763625300, nanoseconds: 0 },
        updatedAt: { seconds: 1764065730, nanoseconds: 0 },
      },
      productConsents: [],
      aiConsents: [],
      journalEntries: [],
      feedbackEntries: [
        {
          entryId: "entry-fictional-001",
          revision: 1,
          result: validFeedbackResult(),
          metadata: {
            modelVersion: "qwen-plus",
            prompt: "SHOULD_BE_STRIPPED",
            operationId: "00000000-0000-4000-8000-000000000099",
          },
          generatedAt: { seconds: 1764079560, nanoseconds: 0 },
        },
      ],
    };

    const customService = new ChinaExportService({
      repository: {
        async readExportSnapshot() {
          return customSnapshot;
        },
      },
      now: () => FIXED_NOW,
    });

    const result = await customService.exportAccountData({
      scope,
      authenticatedAtSeconds: FIXED_NOW_SECONDS,
    });
    expect(result.document.entryFeedback[0].metadata).toEqual({
      modelVersion: "qwen-plus",
    });

    const failingService = new ChinaExportService({
      repository: {
        async readExportSnapshot() {
          throw new PostgresError("permission");
        },
      },
      now: () => FIXED_NOW,
    });

    await expect(
      failingService.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("UNAVAILABLE"));
  });
});
