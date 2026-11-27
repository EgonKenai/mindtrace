import { describe, expect, it } from "vitest";

import {
  assertNoForbiddenExportKeys,
  buildChinaExportFilename,
  CHINA_EXPORT_FORBIDDEN_FIELD_NAMES,
  CHINA_EXPORT_FORMAT,
  CHINA_EXPORT_LIMITS,
  CHINA_EXPORT_METADATA_ALLOWED_KEYS,
  CHINA_EXPORT_REGION,
  CHINA_EXPORT_SCHEMA_VERSION,
  chinaAccountExportDocumentSchema,
  chinaExportAccountSchema,
  chinaExportActionPlanSchema,
  chinaExportFeedbackEntrySchema,
  chinaExportFeedbackMetadataSchema,
  chinaExportJournalEntrySchema,
  chinaExportLongTermInsightSchema,
  chinaExportPlanActionSchema,
  chinaExportPlanSuggestionSchema,
  chinaExportRequestSchema,
  chinaExportSuggestionOutcomeSchema,
  ChinaExportSchemaError,
  exportIsoTimestampSchema,
  formatExportInstantIso,
  sanitizeChinaExportFeedbackMetadata,
  serializeChinaExportDocument,
  type ChinaAccountExportDocument,
} from "@/server/export/china-export-schema";

function createValidDocument(): ChinaAccountExportDocument {
  return {
    schemaVersion: CHINA_EXPORT_SCHEMA_VERSION,
    format: CHINA_EXPORT_FORMAT,
    region: CHINA_EXPORT_REGION,
    exportedAt: "2026-11-26T06:00:00.000Z",
    account: {
      status: "active",
      locale: "zh-CN",
      timeZone: "Asia/Shanghai",
      displayName: "测试用户",
      safetyRegion: "CN",
      adultConfirmedAt: "2026-11-20T08:00:00.000Z",
      createdAt: "2026-11-20T07:55:00.000Z",
      updatedAt: "2026-11-25T10:15:30.123456789Z",
    },
    consents: {
      product: [
        {
          consentId: "2026-06-22-v1",
          privacyAccepted: true,
          privacyVersion: "2026-06-22-v1",
          productBoundaryAccepted: true,
          productBoundaryVersion: "2026-06-22-v1",
          locale: "zh-CN",
          acceptedAt: "2026-11-20T08:00:00.000Z",
        },
      ],
      aiProcessing: [
        {
          consentId: "ai-processing-2026-06-25-v2",
          accepted: true,
          aiProcessingVersion: "2026-06-25-v2",
          locale: "zh-CN",
          decidedAt: "2026-11-21T09:30:00.000Z",
        },
      ],
    },
    journalEntries: [
      {
        id: "entry-fictional-001",
        occurredAt: "2026-11-25T14:00:00.000Z",
        localDate: "2026-11-25",
        timeZone: "Asia/Shanghai",
        mood: 7,
        stress: 4,
        energy: 6,
        sleepHours: 7.5,
        sleepQuality: 8,
        eventTags: ["work", "health_routine"],
        note: "今天散步后感觉轻松了一些。",
        revision: 2,
        createdAt: "2026-11-25T14:01:00.000Z",
        updatedAt: "2026-11-25T14:05:00.000000123Z",
      },
    ],
    entryFeedback: [
      {
        entryId: "entry-fictional-001",
        revision: 2,
        result: {
          schemaVersion: "1",
          status: "generated",
          reflection: "你注意到散步之后状态有所缓和，这是一个值得留意的线索。",
          suggestions: ["下次感到紧绷时，可以尝试短时间到户外走动几分钟。"],
          disclaimer:
            "以上内容仅供自我反思参考，不构成医疗诊断、心理治疗或用药建议。",
          policyDecision: "allow_generation",
          reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
        },
        metadata: {
          sourceType: "ai_generated",
          modelVersion: "qwen-plus",
          promptVersion: "feedback-v1",
          safetyPolicyVersion: "safety-v1",
        },
        generatedAt: "2026-11-25T14:06:00.000Z",
      },
    ],
    suggestionOutcomes: [
      {
        entryId: "entry-fictional-001",
        revision: 2,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 4,
        createdAt: "2026-11-25T14:10:00.000Z",
        updatedAt: "2026-11-25T14:12:00.000Z",
      },
    ],
    actionPlans: [
      {
        id: "plan-fictional-001",
        title: "温和睡眠节奏",
        description: "睡前留出 10 分钟安静缓冲。",
        status: "active",
        sourceType: "manual",
        sourceSuggestionId: null,
        startDate: "2026-11-25",
        targetDate: "2026-12-02",
        checkInFrequency: "weekly",
        linkedTags: ["sleep"],
        actions: [
          {
            id: "action-fictional-001",
            planId: "plan-fictional-001",
            title: "睡前放下屏幕",
            description: "睡前 10 分钟远离电子设备。",
            status: "done",
            dueDate: "2026-11-26",
            completedAt: "2026-11-25T22:30:00.000Z",
            schemaVersion: 1,
            createdAt: "2026-11-25T14:20:00.000Z",
            updatedAt: "2026-11-25T22:30:00.000Z",
          },
        ],
        schemaVersion: 1,
        createdAt: "2026-11-25T14:15:00.000Z",
        updatedAt: "2026-11-25T22:30:00.000Z",
      },
    ],
    planSuggestions: [
      {
        id: "suggestion-fictional-001",
        summaryWindow: 7,
        startDate: "2026-11-19",
        endDate: "2026-11-25",
        status: "draft",
        safetyLabel: "low_risk",
        title: "温和节奏调整草稿",
        description: "结合近期汇总，可以尝试一个低负担的小节奏。",
        rationale: "近期汇总显示睡眠标签出现较多，仅作可选参考。",
        linkedTags: ["sleep"],
        suggestedActions: [
          {
            title: "睡前预留 10 分钟安静缓冲",
            description: "如果你愿意，可以在睡前短暂放松。",
            linkedTags: ["sleep"],
            suggestedDueInDays: 2,
          },
        ],
        acceptedPlanId: null,
        metadata: {
          sourceType: "ai_generated",
          modelVersion: "qwen-plus",
          promptVersion: "2026-11-26-v1",
          safetyPolicyVersion: "2026-11-26-v2",
        },
        schemaVersion: 1,
        generatedAt: "2026-11-25T15:00:00.000Z",
        updatedAt: "2026-11-25T15:00:00.000Z",
      },
    ],
    longTermInsights: [
      {
        id: "insight-fictional-001",
        summaryWindow: 7,
        startDate: "2026-11-19",
        endDate: "2026-11-25",
        status: "saved",
        safetyLabel: "low_risk",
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
        watchPoints: ["空白日期会让均值波动更明显。"],
        gentleSuggestions: [
          {
            title: "保持低负担记录",
            description: "如果你愿意，可以继续简短记录日常状态。",
            riskLevel: "low",
            suggestedActionType: "reflection",
          },
        ],
        planSuggestionRefs: ["suggestion-fictional-001"],
        sourceSummarySnapshot: {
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
        },
        schemaVersion: 1,
        generatedAt: "2026-11-25T15:05:00.000Z",
        updatedAt: "2026-11-25T15:10:00.000Z",
      },
    ],
    monthlyReports: [
      {
        id: "report-fictional-001",
        periodStart: "2026-10-27",
        periodEnd: "2026-11-25",
        timeZone: "Asia/Shanghai",
        status: "ready",
        entryDayCount: 16,
        entryCount: 18,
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
          correlations: [
            {
              pairKey: "sleep_hours_vs_mood",
              sampleCount: 16,
              direction: "positive",
              strength: "moderate",
              nonCausalNote: "样本数为 16 天，相关性不代表因果关系。",
            },
          ],
          methodOutcomes: [],
        },
        content: {
          overview: "近 30 天记录了 16 天，整体波动温和，仅供参考。",
          recurringStressors: [
            {
              label: "工作节奏",
              observation: "工作标签出现较多，仅供参考。",
              relatedTags: ["work"],
            },
          ],
          possibleAssociations: [
            {
              title: "睡眠时长与情绪可能一起变化",
              description: "16 天记录呈现正向共变趋势，仅供参考。",
              sampleCount: 16,
              nonCausalDisclaimer: "相关性不代表因果关系。",
            },
          ],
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
        sourceType: "ai_generated",
        safetyLabel: "low_risk",
        metadata: {
          sourceType: "ai_generated",
          modelVersion: "qwen-plus",
          promptVersion: "2026-11-27-v1",
          safetyPolicyVersion: "2026-11-27-v2",
        },
        schemaVersion: 1,
        generatedAt: "2026-11-25T16:00:00.000Z",
        createdAt: "2026-11-25T15:59:50.000Z",
        updatedAt: "2026-11-25T16:00:00.000Z",
      },
    ],
  };
}

describe("china-export-schema", () => {
  it("accepts a complete valid export document and preserves millisecond/nanosecond timestamps", () => {
    const document = createValidDocument();
    const serialized = serializeChinaExportDocument(document);

    expect(serialized.document).toEqual(document);
    expect(serialized.byteLength).toBe(
      Buffer.byteLength(serialized.json, "utf8"),
    );
    expect(serialized.byteLength).toBeGreaterThan(0);
    expect(JSON.parse(serialized.json)).toEqual(document);
  });

  it("formats PreciseInstant with millisecond alignment or 9-digit nanosecond precision", () => {
    expect(
      formatExportInstantIso({ seconds: 1764136800, nanoseconds: 250_000_000 }),
    ).toBe("2025-11-26T06:00:00.250Z");
    expect(
      formatExportInstantIso({ seconds: 1764136800, nanoseconds: 123 }),
    ).toBe("2025-11-26T06:00:00.000000123Z");
  });

  it("rejects invalid calendar timestamps and non-UTC offsets", () => {
    expect(
      exportIsoTimestampSchema.safeParse("2026-02-30T10:00:00.000Z").success,
    ).toBe(false);
    expect(
      exportIsoTimestampSchema.safeParse("2026-11-26T14:00:00.000+08:00")
        .success,
    ).toBe(false);
    expect(
      exportIsoTimestampSchema.safeParse("2026-11-26T14:00:00Z").success,
    ).toBe(false);
  });

  it("validates strict request body and rejects owner/unknown fields", () => {
    expect(chinaExportRequestSchema.parse({})).toEqual({ format: "json" });
    expect(chinaExportRequestSchema.parse({ format: "json" })).toEqual({
      format: "json",
    });
    expect(chinaExportRequestSchema.safeParse({ format: "csv" }).success).toBe(
      false,
    );
    expect(
      chinaExportRequestSchema.safeParse({
        format: "json",
        appUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
    expect(
      chinaExportRequestSchema.safeParse({ uid: "other-user" }).success,
    ).toBe(false);
  });

  it("rejects any forbidden or unexpected fields across account, journal, feedback, and root schemas", () => {
    const valid = createValidDocument();

    expect(
      chinaExportAccountSchema.safeParse({
        ...valid.account,
        appUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);

    expect(
      chinaExportAccountSchema.safeParse({
        ...valid.account,
        email: "fictional@example.invalid",
      }).success,
    ).toBe(false);

    expect(
      chinaExportJournalEntrySchema.safeParse({
        ...valid.journalEntries[0],
        ownerId: "user-2",
      }).success,
    ).toBe(false);

    expect(
      chinaExportFeedbackEntrySchema.safeParse({
        ...valid.entryFeedback[0],
        operationId: "00000000-0000-4000-8000-000000000099",
      }).success,
    ).toBe(false);

    expect(
      chinaExportFeedbackMetadataSchema.safeParse({
        modelVersion: "qwen-plus",
        prompt: "secret system prompt",
      }).success,
    ).toBe(false);

    expect(
      chinaExportSuggestionOutcomeSchema.safeParse({
        ...valid.suggestionOutcomes[0],
        appUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);

    expect(
      chinaExportSuggestionOutcomeSchema.safeParse({
        ...valid.suggestionOutcomes[0],
        attempted: false,
        helpfulnessRating: 4,
      }).success,
    ).toBe(false);

    expect(
      chinaExportSuggestionOutcomeSchema.safeParse({
        ...valid.suggestionOutcomes[0],
        suggestionIndex: 1,
      }).success,
    ).toBe(false);

    expect(
      chinaAccountExportDocumentSchema.safeParse({
        ...valid,
        rawOutput: "leaked",
      }).success,
    ).toBe(false);

    expect(
      chinaAccountExportDocumentSchema.safeParse({
        ...valid,
        safetyEvents: [],
      }).success,
    ).toBe(false);

    expect(
      chinaExportActionPlanSchema.safeParse({
        ...valid.actionPlans[0],
        appUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);

    expect(
      chinaExportPlanActionSchema.safeParse({
        ...valid.actionPlans[0].actions[0],
        appUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);

    expect(
      chinaExportPlanSuggestionSchema.safeParse({
        ...valid.planSuggestions[0],
        metadata: {
          ...valid.planSuggestions[0].metadata,
          prompt: "forbidden prompt",
        },
      }).success,
    ).toBe(false);

    expect(
      chinaExportLongTermInsightSchema.safeParse({
        ...valid.longTermInsights[0],
        metadata: {
          ...valid.longTermInsights[0].metadata,
          rawOutput: "forbidden raw output",
        },
      }).success,
    ).toBe(false);
  });

  it("projects only whitelisted feedback metadata keys and strips secrets/control characters", () => {
    const projected = sanitizeChinaExportFeedbackMetadata({
      sourceType: " ai_generated ",
      modelVersion: "qwen-plus-2026",
      promptVersion: "feedback-v1",
      safetyPolicyVersion: "safety-v1",
      prompt: "NEVER EXPORT THIS",
      rawOutput: "NEVER EXPORT RAW MODEL OUTPUT",
      apiKey: "sk-fake-key",
      operationId: "00000000-0000-4000-8000-000000000001",
      nested: { secret: "x" },
    });

    expect(Object.keys(projected).sort()).toEqual(
      [...CHINA_EXPORT_METADATA_ALLOWED_KEYS].sort(),
    );
    expect(projected).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus-2026",
      promptVersion: "feedback-v1",
      safetyPolicyVersion: "safety-v1",
    });

    expect(
      sanitizeChinaExportFeedbackMetadata({
        modelVersion: "bad\u0000value",
        promptVersion: "   ",
        safetyPolicyVersion: "x".repeat(
          CHINA_EXPORT_LIMITS.maxMetadataValueLength + 1,
        ),
      }),
    ).toEqual({});

    expect(sanitizeChinaExportFeedbackMetadata(null)).toEqual({});
    expect(sanitizeChinaExportFeedbackMetadata(undefined)).toEqual({});
  });

  it("enforces deep recursive forbidden-key guard against all sensitive field names", () => {
    const valid = createValidDocument();
    expect(() => assertNoForbiddenExportKeys(valid)).not.toThrow();

    for (const forbidden of CHINA_EXPORT_FORBIDDEN_FIELD_NAMES) {
      expect(() =>
        assertNoForbiddenExportKeys({
          wrapper: [{ [forbidden]: "value" }],
        }),
      ).toThrowError(ChinaExportSchemaError);
    }
  });

  it("rejects documents exceeding maxPayloadBytes with EXPORT_PAYLOAD_TOO_LARGE", () => {
    const valid = createValidDocument();

    expect(() => serializeChinaExportDocument(valid, 128)).toThrowError(
      new ChinaExportSchemaError("EXPORT_PAYLOAD_TOO_LARGE"),
    );

    expect(() => serializeChinaExportDocument(valid, 0)).toThrowError(
      new ChinaExportSchemaError("INVALID_EXPORT_DATA"),
    );

    expect(() =>
      serializeChinaExportDocument(
        valid,
        CHINA_EXPORT_LIMITS.maxPayloadBytes + 1,
      ),
    ).toThrowError(new ChinaExportSchemaError("INVALID_EXPORT_DATA"));
  });

  it("builds deterministic ASCII-only download filenames without PII", () => {
    const filename = buildChinaExportFilename("2026-11-26T06:05:09.123456789Z");
    expect(filename).toBe("mindtrace-cn-export-2026-11-26T06-05-09Z.json");
    expect(filename.length).toBeLessThanOrEqual(
      CHINA_EXPORT_LIMITS.maxFilenameLength,
    );

    expect(() => buildChinaExportFilename("../evil.json")).toThrowError(
      new ChinaExportSchemaError("INVALID_EXPORT_DATA"),
    );
  });

  it("keeps export limits explicitly bounded and aligned with recent-auth policy", () => {
    expect(CHINA_EXPORT_LIMITS.defaultRecentAuthWindowSeconds).toBe(300);
    expect(CHINA_EXPORT_LIMITS.maxJournalEntries).toBe(20_000);
    expect(CHINA_EXPORT_LIMITS.maxFeedbackEntries).toBe(20_000);
    expect(CHINA_EXPORT_LIMITS.maxSuggestionOutcomes).toBe(20_000);
    expect(CHINA_EXPORT_LIMITS.maxActionPlans).toBe(2_000);
    expect(CHINA_EXPORT_LIMITS.maxPlanActionsPerPlan).toBe(200);
    expect(CHINA_EXPORT_LIMITS.maxPlanSuggestions).toBe(2_000);
    expect(CHINA_EXPORT_LIMITS.maxLongTermInsights).toBe(2_000);
    expect(CHINA_EXPORT_LIMITS.maxMonthlyReports).toBe(240);
    expect(CHINA_EXPORT_LIMITS.maxPayloadBytes).toBe(32 * 1024 * 1024);
  });
});
