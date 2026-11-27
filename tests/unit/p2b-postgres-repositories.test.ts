import { describe, expect, it } from "vitest";

import { userScopeSchema } from "@/server/data/contracts/shared";
import { validatePostgresConfig } from "@/server/data/postgres/config";
import {
  PostgresPool,
  type DatabaseResult,
  type DatabaseRow,
  type DriverPool,
} from "@/server/data/postgres/connection";
import { PostgresError } from "@/server/data/postgres/errors";
import { PostgresLongTermInsightsRepository } from "@/server/data/postgres/long-term-insights-repository";
import { PostgresPlansRepository } from "@/server/data/postgres/plans-repository";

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

function makePlanRow(overrides: Partial<DatabaseRow> = {}): DatabaseRow {
  return {
    app_user_id: scopeA.appUserId,
    plan_id: "plan-1",
    title: "改善晚间作息",
    description: "温和调整睡前节奏",
    status: "active",
    source_type: "manual",
    source_suggestion_id: null,
    start_date: "2026-11-26",
    target_date: "2026-12-10",
    check_in_frequency: "weekly",
    linked_tags: ["sleep", "work"],
    schema_version: 1,
    created_at: "2026-11-26T10:00:00.000000Z",
    updated_at: "2026-11-26T10:00:00.000000Z",
    ...overrides,
  };
}

function makeActionRow(overrides: Partial<DatabaseRow> = {}): DatabaseRow {
  return {
    app_user_id: scopeA.appUserId,
    plan_id: "plan-1",
    action_id: "action-1",
    title: "睡前放下手机 20 分钟",
    description: "可选小步尝试",
    status: "todo",
    due_date: "2026-11-29",
    completed_at: null,
    schema_version: 1,
    created_at: "2026-11-26T10:05:00.000000Z",
    updated_at: "2026-11-26T10:05:00.000000Z",
    ...overrides,
  };
}

function makeSuggestionRow(overrides: Partial<DatabaseRow> = {}): DatabaseRow {
  return {
    app_user_id: scopeA.appUserId,
    suggestion_id: "sug-1",
    summary_window: 14,
    start_date: "2026-11-13",
    end_date: "2026-11-26",
    status: "draft",
    safety_label: "low_risk",
    title: "温和恢复晚间睡眠节奏",
    description: "基于近 14 天摘要的参考草稿，需用户确认后保存。",
    rationale: "近期睡眠与工作标签出现较多。",
    linked_tags: ["sleep", "work"],
    suggested_actions: [
      {
        title: "睡前 15 分钟写下明日待办",
        description: "降低临睡思绪负担",
        linkedTags: ["sleep"],
        suggestedDueInDays: 3,
      },
    ],
    accepted_plan_id: null,
    metadata: {
      sourceType: "qwen",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-26-v1",
      safetyPolicyVersion: "2026-11-26-v2",
    },
    schema_version: 1,
    generated_at: "2026-11-26T12:00:00.000000Z",
    updated_at: "2026-11-26T12:00:00.000000Z",
    ...overrides,
  };
}

function makeInsightRow(overrides: Partial<DatabaseRow> = {}): DatabaseRow {
  return {
    app_user_id: scopeA.appUserId,
    insight_id: "ins-1",
    summary_window: 14,
    start_date: "2026-11-13",
    end_date: "2026-11-26",
    status: "draft",
    safety_label: "low_risk",
    title: "近 14 天情绪与作息观察",
    overview: "这是基于聚合指标的反思参考，不构成医疗诊断。",
    patterns: [
      {
        title: "工作日压力略高",
        description: "工作日记录的压力值略高于均值，仅供参考。",
        confidence: "low",
        relatedTags: ["work"],
      },
    ],
    strengths: ["保持了持续记录的习惯"],
    watch_points: ["存在少量缺失日期"],
    gentle_suggestions: [
      {
        title: "安排 5 分钟放松呼吸",
        description: "在工作间隙做一次短暂停顿。",
        riskLevel: "low",
        suggestedActionType: "rest",
      },
    ],
    plan_suggestion_refs: ["sug-1"],
    source_summary_snapshot: {
      summaryWindow: 14,
      startDate: "2026-11-13",
      endDate: "2026-11-26",
      entryCount: 6,
      moodAverage: 6.5,
      stressAverage: 5.2,
      energyAverage: 6.0,
      sleepAverage: 7.1,
      sleepQualityAverage: 6.4,
      mostCommonTags: [{ tag: "work", count: 4 }],
      notablePatterns: [
        "当前摘要没有显示明显集中趋势，可以把它作为低风险回顾参考。",
      ],
      missingDays: ["2026-11-15"],
    },
    metadata: {
      sourceType: "qwen",
      modelVersion: "qwen-plus",
      promptVersion: "2026-11-26-v1",
      safetyPolicyVersion: "2026-11-26-v2",
    },
    schema_version: 1,
    generated_at: "2026-11-26T12:00:00.000000Z",
    updated_at: "2026-11-26T12:00:00.000000Z",
    ...overrides,
  };
}

describe("PostgresPlansRepository (offline)", () => {
  it("lists user-scoped plans with grouped actions and never leaks app_user_id", async () => {
    const { pool, executed } = createMockApplicationPool((sql) => {
      if (sql.includes("FROM mindtrace.action_plans")) {
        return { rows: [makePlanRow()], rowCount: 1 };
      }
      if (sql.includes("FROM mindtrace.plan_actions")) {
        return { rows: [makeActionRow()], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const repo = new PostgresPlansRepository(pool);
    const plans = await repo.listPlans(scopeA);

    expect(plans).toHaveLength(1);
    expect(plans[0].id).toBe("plan-1");
    expect(plans[0].actions).toHaveLength(1);
    expect(plans[0].actions[0].id).toBe("action-1");
    expect("appUserId" in plans[0]).toBe(false);
    expect("app_user_id" in plans[0]).toBe(false);

    expect(
      executed.some(
        (q) =>
          q.sql.includes("SELECT mindtrace.set_local_user($1)") &&
          q.params[0] === scopeA.appUserId,
      ),
    ).toBe(true);
  });

  it("rejects mismatched row ownership defensively", async () => {
    const { pool } = createMockApplicationPool((sql) => {
      if (sql.includes("FROM mindtrace.action_plans")) {
        return {
          rows: [makePlanRow({ app_user_id: scopeB.appUserId })],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const repo = new PostgresPlansRepository(pool);
    await expect(repo.getPlan(scopeA, "plan-1")).rejects.toMatchObject({
      category: "permission",
    });
  });

  it("creates manual plan in active transaction and rejects client owner fields", async () => {
    const { pool, executed } = createMockApplicationPool((sql, params) => {
      if (sql.startsWith("INSERT INTO mindtrace.action_plans")) {
        return {
          rows: [
            makePlanRow({
              plan_id: String(params[1]),
              title: String(params[2]),
              start_date: String(params[4]),
            }),
          ],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const repo = new PostgresPlansRepository(pool);
    await expect(
      repo.createManualPlan(scopeA, {
        title: "非法尝试",
        startDate: "2026-11-26",
        appUserId: scopeB.appUserId,
      }),
    ).rejects.toBeInstanceOf(PostgresError);

    const created = await repo.createManualPlan(scopeA, {
      title: "每天散步 10 分钟",
      startDate: "2026-11-26",
      linkedTags: ["health_routine"],
    });
    expect(created.sourceType).toBe("manual");
    expect(created.sourceSuggestionId).toBeNull();
    expect(
      executed.some((q) =>
        q.sql.includes(
          "FROM mindtrace.accounts WHERE app_user_id=$1 AND status='active' FOR UPDATE",
        ),
      ),
    ).toBe(true);
  });

  it("atomically accepts a draft suggestion into an ai_suggested plan + actions and rejects double accept", async () => {
    let acceptedPlanId: string | null = null;
    let suggestionStatus: "draft" | "accepted" = "draft";

    const { pool } = createMockApplicationPool((sql, params) => {
      if (
        sql.includes("FROM mindtrace.plan_suggestions") &&
        sql.includes("FOR UPDATE")
      ) {
        return {
          rows: [
            makeSuggestionRow({
              status: suggestionStatus,
              accepted_plan_id: acceptedPlanId,
            }),
          ],
          rowCount: 1,
        };
      }
      if (sql.startsWith("INSERT INTO mindtrace.action_plans")) {
        acceptedPlanId = String(params[1]);
        return {
          rows: [
            makePlanRow({
              plan_id: acceptedPlanId,
              source_type: "ai_suggested",
              source_suggestion_id: String(params[4]),
              title: String(params[2]),
              description: String(params[3]),
              start_date: String(params[5]),
              target_date: params[6],
              check_in_frequency: "none",
              linked_tags: params[7],
            }),
          ],
          rowCount: 1,
        };
      }
      if (sql.startsWith("INSERT INTO mindtrace.plan_actions")) {
        return {
          rows: [
            makeActionRow({
              plan_id: String(params[1]),
              action_id: String(params[2]),
              title: String(params[3]),
              description: String(params[4]),
              due_date: String(params[5]),
            }),
          ],
          rowCount: 1,
        };
      }
      if (sql.startsWith("UPDATE mindtrace.plan_suggestions")) {
        suggestionStatus = "accepted";
        return {
          rows: [
            makeSuggestionRow({
              status: "accepted",
              accepted_plan_id: String(params[2]),
            }),
          ],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const repo = new PostgresPlansRepository(pool);
    const accepted = await repo.acceptSuggestion(scopeA, "sug-1", {
      startDate: "2026-11-26",
    });

    expect(accepted).not.toBeNull();
    expect(accepted?.plan.sourceType).toBe("ai_suggested");
    expect(accepted?.plan.sourceSuggestionId).toBe("sug-1");
    expect(accepted?.plan.targetDate).toBe("2026-11-29");
    expect(accepted?.plan.actions).toHaveLength(1);
    expect(accepted?.plan.actions[0].dueDate).toBe("2026-11-29");
    expect(accepted?.suggestion.status).toBe("accepted");
    expect(accepted?.suggestion.acceptedPlanId).toBe(accepted?.plan.id);

    // Second accept on already-accepted suggestion must fail with conflict.
    await expect(
      repo.acceptSuggestion(scopeA, "sug-1", { startDate: "2026-11-26" }),
    ).rejects.toMatchObject({ category: "conflict" });
  });
});

describe("PostgresLongTermInsightsRepository (offline)", () => {
  it("creates draft, transitions draft -> saved, and rejects invalid second transition", async () => {
    let currentStatus: "draft" | "saved" = "draft";

    const { pool } = createMockApplicationPool((sql, params) => {
      if (sql.startsWith("INSERT INTO mindtrace.long_term_insights")) {
        return {
          rows: [makeInsightRow({ insight_id: String(params[1]) })],
          rowCount: 1,
        };
      }
      if (
        sql.includes("FROM mindtrace.long_term_insights") &&
        sql.includes("FOR UPDATE")
      ) {
        return {
          rows: [makeInsightRow({ status: currentStatus })],
          rowCount: 1,
        };
      }
      if (sql.startsWith("UPDATE mindtrace.long_term_insights")) {
        currentStatus = params[2] as "saved";
        return {
          rows: [makeInsightRow({ status: currentStatus })],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const repo = new PostgresLongTermInsightsRepository(pool);
    const draft = await repo.createInsightDraft(scopeA, {
      summaryWindow: 14,
      startDate: "2026-11-13",
      endDate: "2026-11-26",
      safetyLabel: "low_risk",
      title: "近 14 天情绪与作息观察",
      overview: "这是基于聚合指标的反思参考，不构成医疗诊断。",
      patterns: [
        {
          title: "工作日压力略高",
          description: "工作日记录的压力值略高于均值，仅供参考。",
          confidence: "low",
          relatedTags: ["work"],
        },
      ],
      strengths: ["保持了持续记录的习惯"],
      watchPoints: ["存在少量缺失日期"],
      gentleSuggestions: [
        {
          title: "安排 5 分钟放松呼吸",
          description: "在工作间隙做一次短暂停顿。",
          riskLevel: "low",
          suggestedActionType: "rest",
        },
      ],
      planSuggestionRefs: ["sug-1"],
      sourceSummarySnapshot: {
        summaryWindow: 14,
        startDate: "2026-11-13",
        endDate: "2026-11-26",
        entryCount: 6,
        moodAverage: 6.5,
        stressAverage: 5.2,
        energyAverage: 6.0,
        sleepAverage: 7.1,
        sleepQualityAverage: 6.4,
        mostCommonTags: [{ tag: "work", count: 4 }],
        notablePatterns: [
          "当前摘要没有显示明显集中趋势，可以把它作为低风险回顾参考。",
        ],
        missingDays: ["2026-11-15"],
      },
      metadata: {
        sourceType: "qwen",
        modelVersion: "qwen-plus",
        promptVersion: "2026-11-26-v1",
        safetyPolicyVersion: "2026-11-26-v2",
      },
    });
    expect(draft.status).toBe("draft");

    const saved = await repo.transitionInsightStatus(scopeA, "ins-1", "saved");
    expect(saved?.status).toBe("saved");

    await expect(
      repo.transitionInsightStatus(scopeA, "ins-1", "dismissed"),
    ).rejects.toMatchObject({ category: "conflict" });
  });
});
