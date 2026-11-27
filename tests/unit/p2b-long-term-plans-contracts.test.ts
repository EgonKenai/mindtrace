import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  canTransitionLongTermInsightStatus,
  canTransitionPlanSuggestionStatus,
  CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION,
  CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
  CHINA_P2B_TABLES,
  CHINA_PLAN_SUGGESTION_PROMPT_VERSION,
  chinaActionPlanRecordSchema,
  chinaExportActionPlanSchema,
  chinaExportLongTermInsightSchema,
  chinaExportPlanSuggestionSchema,
  chinaLongTermAiProviderInputSchema,
  chinaLongTermInsightRecordSchema,
  chinaPlanActionRecordSchema,
  chinaPlanSuggestionRecordSchema,
} from "@/lib/validation/china-long-term-plans";
import { assertNoForbiddenExportKeys } from "@/server/export/china-export-schema";

const readMigration = (name: string) =>
  readFileSync(`db/postgres/migrations/${name}`, "utf8");

const up = readMigration("0008_long_term_insights_and_plans.up.sql");
const down = readMigration("0008_long_term_insights_and_plans.down.sql");
const compact = (value: string) =>
  value.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");

const sampleSummarySnapshot = {
  summaryWindow: 14 as const,
  startDate: "2026-11-13",
  endDate: "2026-11-26",
  entryCount: 6,
  moodAverage: 6.5,
  stressAverage: 5.2,
  energyAverage: 6.0,
  sleepAverage: 7.1,
  sleepQualityAverage: 6.4,
  mostCommonTags: [{ tag: "work" as const, count: 4 }],
  notablePatterns: ["记录显示工作日压力略高，仅供参考。"],
  missingDays: ["2026-11-15", "2026-11-20"],
};

describe("P2-B domain contracts and schemas", () => {
  it("validates action plans and actions with strict invariants", () => {
    const validAction = chinaPlanActionRecordSchema.safeParse({
      id: "action-1",
      planId: "plan-1",
      title: "晚间十点前放下手机",
      description: "尝试睡前留出 20 分钟放松时间",
      status: "done",
      dueDate: "2026-11-30",
      completedAt: "2026-11-26T12:00:00.000000Z",
      schemaVersion: 1,
      createdAt: "2026-11-26T10:00:00.000000Z",
      updatedAt: "2026-11-26T12:00:00.000000Z",
    });
    expect(validAction.success).toBe(true);

    // status='done' requires completedAt, and non-done forbids completedAt.
    expect(
      chinaPlanActionRecordSchema.safeParse({
        id: "action-2",
        planId: "plan-1",
        title: "散步十分钟",
        description: "",
        status: "done",
        dueDate: null,
        completedAt: null,
        schemaVersion: 1,
        createdAt: "2026-11-26T10:00:00.000000Z",
        updatedAt: "2026-11-26T10:00:00.000000Z",
      }).success,
    ).toBe(false);

    expect(
      chinaPlanActionRecordSchema.safeParse({
        id: "action-3",
        planId: "plan-1",
        title: "散步十分钟",
        description: "",
        status: "todo",
        dueDate: null,
        completedAt: "2026-11-26T12:00:00.000000Z",
        schemaVersion: 1,
        createdAt: "2026-11-26T10:00:00.000000Z",
        updatedAt: "2026-11-26T10:00:00.000000Z",
      }).success,
    ).toBe(false);

    const validPlan = chinaActionPlanRecordSchema.safeParse({
      id: "plan-1",
      title: "改善作息节奏",
      description: "保持温和可控的晚间安排",
      status: "active",
      sourceType: "manual",
      sourceSuggestionId: null,
      startDate: "2026-11-26",
      targetDate: "2026-12-10",
      checkInFrequency: "weekly",
      linkedTags: ["sleep", "work"],
      actions: validAction.success ? [validAction.data] : [],
      schemaVersion: 1,
      createdAt: "2026-11-26T10:00:00.000000Z",
      updatedAt: "2026-11-26T12:00:00.000000Z",
    });
    expect(validPlan.success).toBe(true);

    // Manual plans cannot link a sourceSuggestionId, and unknown/PII fields are rejected.
    expect(
      chinaActionPlanRecordSchema.safeParse({
        ...(validPlan.success ? validPlan.data : {}),
        sourceSuggestionId: "sug-1",
      }).success,
    ).toBe(false);

    expect(
      chinaActionPlanRecordSchema.safeParse({
        ...(validPlan.success ? validPlan.data : {}),
        appUserId: "user-1",
      }).success,
    ).toBe(false);
  });

  it("enforces zero-PII provider input and strict state transitions for suggestions and insights", () => {
    expect(
      chinaLongTermAiProviderInputSchema.safeParse({
        locale: "zh-CN",
        summary: sampleSummarySnapshot,
        system: {
          contractVersion: "1",
          task: "long_term_insight_draft",
          nonMedicalBoundary: true,
          aggregatedSummaryOnly: true,
        },
      }).success,
    ).toBe(true);

    // Must reject raw journal note or uid in provider input.
    expect(
      chinaLongTermAiProviderInputSchema.safeParse({
        locale: "zh-CN",
        summary: sampleSummarySnapshot,
        note: "不应传递原始日记正文",
        system: {
          contractVersion: "1",
          task: "plan_suggestion_draft",
          nonMedicalBoundary: true,
          aggregatedSummaryOnly: true,
        },
      }).success,
    ).toBe(false);

    const validSuggestion = chinaPlanSuggestionRecordSchema.parse({
      id: "sug-1",
      summaryWindow: 14,
      startDate: "2026-11-13",
      endDate: "2026-11-26",
      status: "draft",
      safetyLabel: "low_risk",
      title: "温和调整晚间放松节奏",
      description:
        "基于近 14 天汇总记录的可选建议草稿，需你确认后才会保存为计划。",
      rationale: "近期睡眠与工作标签同时出现较多，可尝试一个小步调整。",
      linkedTags: ["sleep", "work"],
      suggestedActions: [
        {
          title: "记录睡前 10 分钟感受",
          description: "仅作为低负担尝试，可随时跳过",
          linkedTags: ["sleep"],
          suggestedDueInDays: 3,
        },
      ],
      acceptedPlanId: null,
      metadata: {
        sourceType: "qwen",
        modelVersion: "qwen-plus",
        promptVersion: CHINA_PLAN_SUGGESTION_PROMPT_VERSION,
        safetyPolicyVersion: CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
      },
      schemaVersion: 1,
      generatedAt: "2026-11-26T12:00:00.000000Z",
      updatedAt: "2026-11-26T12:00:00.000000Z",
    });
    expect(validSuggestion.status).toBe("draft");

    // Draft suggestion cannot carry acceptedPlanId.
    expect(
      chinaPlanSuggestionRecordSchema.safeParse({
        ...validSuggestion,
        acceptedPlanId: "plan-1",
      }).success,
    ).toBe(false);

    const validInsight = chinaLongTermInsightRecordSchema.parse({
      id: "ins-1",
      summaryWindow: 14,
      startDate: "2026-11-13",
      endDate: "2026-11-26",
      status: "draft",
      safetyLabel: "low_risk",
      title: "近 14 天情绪与作息观察草稿",
      overview: "这是基于聚合指标的反思参考，不构成医疗或诊断结论。",
      patterns: [
        {
          title: "工作日压力波动",
          description: "部分工作日记录的压力值略高于平均水平，仅供参考。",
          confidence: "low",
          relatedTags: ["work"],
        },
      ],
      strengths: ["保持了较稳定的记录习惯"],
      watchPoints: ["个别日期存在缺失记录，样本量有限"],
      gentleSuggestions: [
        {
          title: "安排一次短暂休息",
          description: "在忙碌间隙留出 5 分钟舒缓呼吸。",
          riskLevel: "low",
          suggestedActionType: "rest",
        },
      ],
      planSuggestionRefs: ["sug-1"],
      sourceSummarySnapshot: sampleSummarySnapshot,
      metadata: {
        sourceType: "qwen",
        modelVersion: "qwen-plus",
        promptVersion: CHINA_LONG_TERM_INSIGHT_PROMPT_VERSION,
        safetyPolicyVersion: CHINA_LONG_TERM_SAFETY_POLICY_VERSION,
      },
      schemaVersion: 1,
      generatedAt: "2026-11-26T12:00:00.000000Z",
      updatedAt: "2026-11-26T12:00:00.000000Z",
    });
    expect(validInsight.status).toBe("draft");

    // Export schemas must pass forbidden-key scanner with zero forbidden keys.
    expect(() =>
      assertNoForbiddenExportKeys({
        actionPlans: [
          chinaExportActionPlanSchema.parse({
            id: "plan-1",
            title: "温和计划",
            description: "",
            status: "active",
            sourceType: "ai_suggested",
            sourceSuggestionId: "sug-1",
            startDate: "2026-11-26",
            targetDate: null,
            checkInFrequency: "none",
            linkedTags: ["sleep"],
            actions: [],
            schemaVersion: 1,
            createdAt: "2026-11-26T12:00:00.000000Z",
            updatedAt: "2026-11-26T12:00:00.000000Z",
          }),
        ],
        planSuggestions: [
          chinaExportPlanSuggestionSchema.parse(validSuggestion),
        ],
        longTermInsights: [
          chinaExportLongTermInsightSchema.parse(validInsight),
        ],
      }),
    ).not.toThrow();

    expect(canTransitionPlanSuggestionStatus("draft", "accepted")).toBe(true);
    expect(canTransitionPlanSuggestionStatus("draft", "dismissed")).toBe(true);
    expect(canTransitionPlanSuggestionStatus("accepted", "dismissed")).toBe(
      false,
    );
    expect(canTransitionLongTermInsightStatus("draft", "saved")).toBe(true);
    expect(canTransitionLongTermInsightStatus("draft", "dismissed")).toBe(true);
    expect(canTransitionLongTermInsightStatus("saved", "dismissed")).toBe(
      false,
    );
  });
});

describe("0008 P2-B long-term insights and plans migration static guards (offline)", () => {
  it("guards PG 16, UTF8, superuser, advisory lock, exact 0001-0007 checksums, and idempotent table checks", () => {
    expect(up).toContain("SELECT pg_catalog.pg_advisory_xact_lock(682104001);");
    expect(up).toContain("SET LOCAL lock_timeout = '5s';");
    expect(up).toContain("SET LOCAL statement_timeout = '30s';");
    expect(up).toContain("server_version_num')::integer < 160000");
    expect(up).toContain("server_encoding') <> 'UTF8'");
    expect(up).toContain(
      "max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 7::bigint",
    );
    expect(up).toContain("MESSAGE = 'P2B_LONG_TERM_PLANS_MIGRATION_REJECTED'");

    for (const table of CHINA_P2B_TABLES) {
      expect(up).toContain(`to_regclass('${table}') IS NOT NULL`);
    }

    expect(up).toContain(
      "VALUES (8, '0008_long_term_insights_and_plans', :'migration_sha256');",
    );

    const expectedChecksums: ReadonlyArray<readonly [number, string]> = [
      [1, "0001_accounts_identity_journal.up.sql"],
      [2, "0002_auth_storage.up.sql"],
      [3, "0003_session_repository.up.sql"],
      [4, "0004_entry_feedback.up.sql"],
      [5, "0005_account_deletion.up.sql"],
      [6, "0006_account_export_readonly.up.sql"],
      [7, "0007_feedback_outcomes_and_safety_events.up.sql"],
    ];

    for (const [version, filename] of expectedChecksums) {
      const digest = createHash("sha256")
        .update(readFileSync(`db/postgres/migrations/${filename}`))
        .digest("hex");
      expect(up).toContain(`version = ${version}`);
      expect(up).toContain(`checksum = '${digest}'`);
    }
  });

  it("enforces FORCE RLS, ON DELETE CASCADE, least-privilege app grants, and deletion owner coverage", () => {
    const sql = compact(up);

    expect(sql).toContain("SET LOCAL ROLE mindtrace_owner;");

    for (const table of CHINA_P2B_TABLES) {
      expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
      const shortName = table.split(".")[1];
      expect(sql).toContain(
        `CREATE POLICY ${shortName}_owner ON ${table} TO mindtrace_app USING (app_user_id = mindtrace.current_app_user_id()) WITH CHECK (app_user_id = mindtrace.current_app_user_id());`,
      );
      expect(sql).toContain(
        `CREATE POLICY deletion_${shortName}_select ON ${table} FOR SELECT TO mindtrace_deletion_owner USING (true);`,
      );
      expect(sql).toContain(
        `CREATE POLICY deletion_${shortName}_delete ON ${table} FOR DELETE TO mindtrace_deletion_owner USING (true);`,
      );
    }

    // Account-level and plan-level ON DELETE CASCADE.
    expect(
      (
        sql.match(
          /REFERENCES mindtrace\.accounts\(app_user_id\) ON DELETE CASCADE/g,
        ) ?? []
      ).length,
    ).toBe(3);
    expect(sql).toContain(
      "REFERENCES mindtrace.action_plans (app_user_id, plan_id) ON DELETE CASCADE",
    );

    // No direct DELETE grant to mindtrace_app on AI draft tables.
    expect(sql).not.toMatch(
      /DELETE\s+ON\s+mindtrace\.plan_suggestions\s+TO\s+mindtrace_app\b/i,
    );
    expect(sql).not.toMatch(
      /DELETE\s+ON\s+mindtrace\.long_term_insights\s+TO\s+mindtrace_app\b/i,
    );

    // Least-privilege invariants: no SECURITY DEFINER, no BYPASSRLS, no CREATE ROLE, no GRANT ALL.
    expect(sql).not.toMatch(/\bSECURITY\s+DEFINER\b/i);
    expect(sql).not.toMatch(/\bBYPASSRLS\b/i);
    expect(sql).not.toMatch(/\bCREATE\s+ROLE\b/i);
    expect(sql).not.toMatch(/\bGRANT\s+ALL\b/i);
  });

  it("enforces zero-PII columns on AI draft tables and safe rollback guards in down migration", () => {
    for (const table of [
      "mindtrace.plan_suggestions",
      "mindtrace.long_term_insights",
    ]) {
      const escaped = table.replace(".", "\\.");
      const tableMatch = up.match(
        new RegExp(`CREATE TABLE ${escaped}\\s*\\(([\\s\\S]*?)\\);`),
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
    }

    expect(down).toContain("current_database() <> 'mindtrace_schema_test'");
    expect(down).toContain("inet_server_port() <> 55432");
    expect(down).toContain("mindtrace.allow_p2b_long_term_plans_rollback");
    expect(down).toContain("mindtrace.p2b_long_term_plans_rollback_checksum");
    expect(down).toContain("MESSAGE = 'P2B_LONG_TERM_PLANS_ROLLBACK_REJECTED'");
    for (const table of CHINA_P2B_TABLES) {
      expect(down).toContain(`OR EXISTS (SELECT FROM ${table})`);
      expect(down).toContain(`DROP TABLE ${table};`);
    }
    expect(down).toContain(
      "DELETE FROM mindtrace_meta.schema_migrations WHERE version = 8;",
    );
  });
});
